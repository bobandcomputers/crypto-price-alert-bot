import type { Env } from "../types.ts";
import { MINUTE, QUARTER } from "./market.ts";
import type { Analysis } from "./rules.ts";

type Kind = "review" | "check";

export interface Entry {
  kind: Kind;
  bar_at: number;
  recorded_at: number;
  outcome: string;
  detail: string;
  analysis: string | null;
}

export interface Memory {
  reviewedAt: number;
  savedAt: number;
  analysis: Analysis;
}

export async function history(env: Env, symbol: string, at: number): Promise<Entry[]> {
  const { results } = await env.DB.prepare(
    `SELECT kind,bar_at,recorded_at,outcome,detail,analysis FROM scout_journal
     WHERE symbol=?1 AND bar_at BETWEEN ?2 AND ?3 ORDER BY bar_at DESC`
  ).bind(symbol, at - 8 * QUARTER, at).all<Entry>();
  return results;
}

export function memory(rows: Entry[], before = Infinity): Memory | undefined {
  const prev = rows.find(r => r.kind === "review" && r.bar_at < before && r.analysis);
  if (prev) return { reviewedAt: prev.bar_at, savedAt: prev.recorded_at, analysis: JSON.parse(prev.analysis!) };
}

// Only one direction can pass the trend filter. Its first stop or completed crossing ends that review's plan.
const finalChecks = new Set([
  "invalidated", "passed", "expired", "sent", "suppressed", "trend", "volume", "range", "flow",
  "moved", "reward_risk", "stop_distance", "target_order",
]);

export function planResult(rows: Entry[], reviewedAt: number): Entry | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === "check" && row.bar_at > reviewedAt && finalChecks.has(row.outcome)) return row;
  }
}

export function due(entry: Entry | undefined, now: number): boolean {
  if (!entry) return true;
  if (entry.outcome === "running") return now - entry.recorded_at > 2 * MINUTE;
  return ["data_error", "missing_flow", "delivery_error"].includes(entry.outcome) && now - entry.recorded_at > 15_000;
}

// Compare the previous row to claim retries. A slow cron cannot replace a later result.
export async function claim(env: Env, symbol: string, at: number, kind: Kind, prev?: Entry): Promise<number | null> {
  const now = Date.now();
  const result = await env.DB.prepare(
    `INSERT INTO scout_journal (symbol,kind,bar_at,recorded_at,outcome,detail)
     VALUES (?1,?2,?3,?4,'running','') ON CONFLICT(symbol,kind,bar_at) DO UPDATE SET
     recorded_at=excluded.recorded_at,outcome='running'
     WHERE recorded_at=?5 AND outcome=?6`
  ).bind(symbol, kind, at, now, prev?.recorded_at ?? null, prev?.outcome ?? null).run();
  return result.meta.changes ? now : null;
}

export async function finish(env: Env, symbol: string, at: number, kind: Kind, lease: number,
  outcome: string, detail = "", analysis?: Analysis): Promise<void> {
  await env.DB.prepare(
    `UPDATE scout_journal SET recorded_at=?5,outcome=?6,detail=?7,analysis=?8
     WHERE symbol=?1 AND kind=?2 AND bar_at=?3 AND recorded_at=?4 AND outcome='running'`
  ).bind(symbol, kind, at, lease, Date.now(), outcome, analysis ? detail : detail.slice(0, 500), analysis ? JSON.stringify(analysis) : null).run();
}

export async function prune(env: Env, at: number): Promise<void> {
  const day = 86_400_000;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM scout_journal WHERE bar_at < ?1").bind(at - 30 * day),
    env.DB.prepare("DELETE FROM scout_ai_usage WHERE utc_day < ?1").bind(Math.floor(at / day) - 30),
    env.DB.prepare("DELETE FROM ai_provider_usage WHERE utc_day < ?1").bind(Math.floor(at / day) - 62),
  ]);
}
