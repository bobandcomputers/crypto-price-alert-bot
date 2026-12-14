import type { Env } from "../types.ts";
import { toFa } from "../format.ts";
import { DAY, keyVersion, providerKey, providers, WORKERS_AI, WORKERS_MODEL } from "./providers.ts";
import { micros, periods, type ModelState, type ProviderState } from "./usage.ts";

interface Usage {
  provider: string;
  daily: number;
  monthly: number;
  today: number;
  spend: number;
}

function time(at: number) {
  return toFa(new Date(at).toISOString().slice(0, 19).replace("T", " "));
}

function amount(used: number, limit: number) {
  return toFa(limit < 0 ? `${used}` : `${used} از ${limit}`);
}

const errors: Record<string, string> = {
  "quota": "سهمیه یا اعتبار تمام شد",
  "rate limit": "تعداد درخواست‌ها از حد مجاز گذشت",
  "invalid key": "کلید نامعتبر است",
  "model unavailable": "مدل در دسترس نیست",
  "redirect": "آدرس نهایی سرویس را وارد کن",
  "timeout": "مهلت پاسخ تمام شد",
  "unavailable": "اتصال به سرویس برقرار نشد",
  "invalid review": "پاسخ مدل ناقص یا نامعتبر بود",
  "unavailable or invalid review": "پاسخ معتبری دریافت نشد",
  "provider error": "سرویس خطا داد",
};

function recent(state?: ProviderState) {
  const lines = [];
  if (state?.last_success) lines.push(`آخرین موفقیت ${time(state.last_success)} با ${state.last_model?.slice(0, 150)}`);
  if (state?.last_error_at && state.last_error) lines.push(`آخرین خطا ${time(state.last_error_at)} · ${errors[state.last_error] ?? state.last_error}`);
  return lines;
}

export async function aiStatus(env: Env): Promise<string[]> {
  const now = Date.now();
  const { day, month, nextMonth } = periods(now);
  const tomorrow = (day + 1) * DAY;
  const { list, issues, fallback, limit } = providers(env);
  const [states, models, usage, workers, reviews] = await Promise.all([
    env.DB.prepare("SELECT * FROM ai_provider_state ORDER BY last_success DESC").all<ProviderState>(),
    env.DB.prepare("SELECT * FROM ai_model_state WHERE retry_at>?1").bind(now).all<ModelState>(),
    env.DB.prepare(`SELECT provider, SUM(calls) AS monthly, SUM(reserved_micros) AS spend,
      SUM(CASE WHEN utc_day=?1 THEN calls ELSE 0 END) AS daily,
      SUM(CASE WHEN utc_day=?1 THEN reserved_micros ELSE 0 END) AS today
      FROM ai_provider_usage WHERE utc_day BETWEEN ?2 AND ?1 GROUP BY provider`)
      .bind(day, month).all<Usage>(),
    env.DB.prepare("SELECT calls FROM scout_ai_usage WHERE utc_day=?1").bind(day).first<{ calls: number }>(),
    env.DB.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE CASE WHEN json_valid(detail)
      THEN json_extract(detail,'$.failover') END = 1) AS switched FROM scout_journal
      WHERE bar_at>=?1 AND kind='review' AND analysis IS NOT NULL`)
      .bind(day * DAY).first<{ total: number; switched: number }>(),
  ]);
  const last = states.results[0];
  const heading = ["وضعیت تحلیل · ساعت‌ها به وقت UTC",
    last?.last_success ? `آخرین تحلیل با ${last.provider} · ${last.last_model?.slice(0, 150)}` : "هنوز تحلیل موفقی ثبت نشده است.",
    toFa(`امروز ${reviews?.total ?? 0} تحلیل موفق، ${reviews?.switched ?? 0} مورد با مدل یا سرویس جایگزین`),
    `شروع روز بعد ${time(tomorrow)}\nشروع ماه بعد ${time(nextMonth)}`];
  if (issues.length) heading.push(`تنظیمات نامعتبر در ${issues.join(", ").slice(0, 500)}`);
  const sections = [heading.join("\n")];
  for (const p of list) {
    const key = providerKey(env, p);
    const state = states.results.find(s => s.provider === p.name);
    const { daily, monthly, today, spend } = usage.results.find(u => u.provider === p.name) ?? { daily: 0, monthly: 0, today: 0, spend: 0 };
    const dayFull = (p.dailyLimit >= 0 && daily >= p.dailyLimit) ||
      (p.dailyBudgetUsd >= 0 && today + micros(p.costPerRequestUsd) > micros(p.dailyBudgetUsd));
    const monthFull = (p.monthlyLimit >= 0 && monthly >= p.monthlyLimit) ||
      (p.monthlyBudgetUsd >= 0 && spend + micros(p.costPerRequestUsd) > micros(p.monthlyBudgetUsd));
    const paused = models.results.filter(m => m.provider === p.name && p.models.includes(m.model));
    const next = p.models.find(m => !paused.some(row => row.model === m));
    const until = Math.max(state?.retry_at ?? 0, dayFull ? tomorrow : 0, monthFull ? nextMonth : 0,
      next ? 0 : Math.min(...paused.map(m => m.retry_at)));
    const status = !p.enabled ? "خاموش" : !key ? `کلید ${p.apiKeySecret} تنظیم نشده` :
      state?.blocked_key && state.blocked_key === await keyVersion(p, key) ? "کلید نامعتبر" :
      until > now ? `توقف تا ${time(until)}` : `آماده با ${next?.slice(0, 150)}`;
    const lines = [`${p.name} · ${status}`, `درخواست امروز ${amount(daily, p.dailyLimit)}، این ماه ${amount(monthly, p.monthlyLimit)}`];
    if (p.costPerRequestUsd) lines.push(`هزینهٔ تخمینی به دلار، امروز ${amount(today / 1e6, p.dailyBudgetUsd)}، این ماه ${amount(spend / 1e6, p.monthlyBudgetUsd)}`);
    if (state?.remaining != null && (!state.remaining_reset || state.remaining_reset > now)) {
      lines.push(`ماندهٔ گزارش‌شده ${toFa(String(state.remaining))}${state.remaining_reset ? ` تا ${time(state.remaining_reset)}` : ""}`);
    }
    for (const row of paused.slice(0, 4)) lines.push(`توقف ${row.model.slice(0, 150)} تا ${time(row.retry_at)}`);
    sections.push([...lines, ...recent(state)].join("\n"));
  }
  const state = states.results.find(s => s.provider === WORKERS_AI);
  const calls = workers?.calls ?? 0;
  const until = Math.max(state?.retry_at ?? 0, calls >= limit ? tomorrow : 0);
  const status = !fallback ? "خاموش" : until > now ? `توقف تا ${time(until)}` : `آماده با ${WORKERS_MODEL}`;
  sections.push([`${WORKERS_AI} · ${status}`, `درخواست امروز ${amount(calls, limit)}`, ...recent(state)].join("\n"));
  return sections;
}
