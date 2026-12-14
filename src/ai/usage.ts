import type { Env } from "../types.ts";
import { DAY, WORKERS_AI, type Provider } from "./providers.ts";

export interface ProviderState {
  provider: string;
  retry_at: number;
  blocked_key: string | null;
  remaining: number | null;
  remaining_reset: number | null;
  last_success: number | null;
  last_model: string | null;
  last_error: string | null;
  last_error_at: number | null;
}

export interface ModelState {
  provider: string;
  model: string;
  retry_at: number;
  mode: string | null;
}

export function periods(now: number) {
  const date = new Date(now);
  const year = date.getUTCFullYear(), month = date.getUTCMonth();
  return { day: Math.floor(now / DAY), month: Date.UTC(year, month, 1) / DAY, nextMonth: Date.UTC(year, month + 1, 1) };
}

export function micros(usd: number) {
  return Math.round(usd * 1_000_000);
}

// The check and debit are a single SQLite write, including the first call after UTC midnight.
export async function reserve(env: Env, p: Provider, version: string) {
  const now = Date.now();
  const { day, month } = periods(now);
  const result = await env.DB.prepare(`
    INSERT INTO ai_provider_usage (provider,utc_day,calls,reserved_micros)
    SELECT ?1, ?2, 1, ?3 FROM (
      SELECT COALESCE(SUM(calls),0) AS monthly, COALESCE(SUM(reserved_micros),0) AS spend,
        COALESCE(SUM(calls) FILTER (WHERE utc_day=?2),0) AS daily,
        COALESCE(SUM(reserved_micros) FILTER (WHERE utc_day=?2),0) AS today
      FROM ai_provider_usage WHERE provider=?1 AND utc_day BETWEEN ?4 AND ?2
    ) WHERE (?5 < 0 OR daily < ?5) AND (?6 < 0 OR monthly < ?6)
      AND (?7 < 0 OR today+?3 <= ?7) AND (?8 < 0 OR spend+?3 <= ?8)
      AND NOT EXISTS (SELECT 1 FROM ai_provider_state WHERE provider=?1 AND (retry_at>?9 OR blocked_key=?10))
    ON CONFLICT(provider,utc_day) DO UPDATE SET calls=calls+1, reserved_micros=reserved_micros+?3
  `).bind(p.name, day, micros(p.costPerRequestUsd), month, p.dailyLimit, p.monthlyLimit,
    micros(p.dailyBudgetUsd), micros(p.monthlyBudgetUsd), now, version).run();
  return result.meta.changes === 1;
}

export async function reserveFallback(env: Env, limit: number) {
  const result = await env.DB.prepare(
    `INSERT INTO scout_ai_usage (utc_day, calls) SELECT ?1, 1 WHERE ?2>0 AND NOT EXISTS
       (SELECT 1 FROM ai_provider_state WHERE provider=?3 AND retry_at>?4)
     ON CONFLICT(utc_day) DO UPDATE SET calls = calls + 1 WHERE calls < ?2`
  ).bind(Math.floor(Date.now() / DAY), limit, WORKERS_AI, Date.now()).run();
  return result.meta.changes === 1;
}

function resetTime(raw: string | null, now: number): number {
  if (!raw) return 0;
  const text = raw.trim();
  let at = 0;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const n = Number(text);
    at = n >= 1e12 ? n : n >= 1e9 ? n * 1000 : now + n * 1000;
  } else if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/.test(text)) {
    at = now;
    const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: DAY };
    for (const [, n, u] of text.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)) at += Number(n) * units[u];
  } else {
    at = Date.parse(text);
  }
  return at > now && at <= 8.64e15 ? Math.ceil(at) : 0;
}

export function quotaHeaders(headers: Headers, now: number) {
  const left = headers.get("x-ratelimit-remaining-requests") ?? headers.get("x-ratelimit-remaining") ?? headers.get("ratelimit-remaining");
  const remaining = left && /^\d+$/.test(left) && Number.isSafeInteger(+left) ? +left : null;
  const reset = resetTime(headers.get("x-ratelimit-reset-requests") ?? headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset"), now);
  const retry = resetTime(headers.get("retry-after"), now);
  const tokenReset = resetTime(headers.get("x-ratelimit-reset-tokens"), now);
  const tokensEmpty = headers.get("x-ratelimit-remaining-tokens") === "0";
  const explicit = Math.max(retry, remaining === 0 ? reset : 0, tokensEmpty ? tokenReset : 0);
  const until = explicit || (remaining === 0 || tokensEmpty ? now + 60_000 : 0);
  return { remaining, reset, until, rateLimitReset: explicit || reset || tokenReset };
}

export interface Report {
  model: string;
  mode?: string;
  modelRetryAt?: number;
  error?: string;
  retryAt?: number;
  blockedKey?: string;
  quota?: ReturnType<typeof quotaHeaders>;
}

export async function record(env: Env, name: string, report: Report) {
  const { error, model, quota } = report;
  const now = Date.now();
  // One symbol's successful in-flight request cannot cancel a longer cooldown set by another.
  const state = env.DB.prepare(`
    INSERT INTO ai_provider_state(provider,retry_at,blocked_key,remaining,remaining_reset,last_success,last_model,last_error,last_error_at)
    VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)
    ON CONFLICT(provider) DO UPDATE SET
      retry_at=MAX(retry_at,excluded.retry_at), blocked_key=COALESCE(excluded.blocked_key,blocked_key),
      remaining=COALESCE(excluded.remaining,remaining),
      remaining_reset=CASE WHEN excluded.remaining IS NULL THEN remaining_reset ELSE excluded.remaining_reset END,
      last_success=COALESCE(excluded.last_success,last_success), last_model=COALESCE(excluded.last_model,last_model),
      last_error=COALESCE(excluded.last_error,last_error), last_error_at=COALESCE(excluded.last_error_at,last_error_at)
  `).bind(name, Math.max(report.retryAt ?? 0, quota?.until ?? 0), report.blockedKey ?? null, quota?.remaining ?? null,
    quota?.reset || null, error ? null : now, error ? null : model, error ?? null, error ? now : null);
  if (!report.mode && !report.modelRetryAt) {
    await state.run();
    return;
  }
  const modelState = env.DB.prepare(`
    INSERT INTO ai_model_state(provider,model,retry_at,mode) VALUES (?1,?2,?3,?4)
    ON CONFLICT(provider,model) DO UPDATE SET retry_at=MAX(retry_at,excluded.retry_at), mode=COALESCE(excluded.mode,mode)
  `).bind(name, model, report.modelRetryAt ?? 0, report.mode ?? null);
  await env.DB.batch([state, modelState]);
}
