import { Api } from "grammy";
import { makeSender, type Sender } from "../alerts/dispatch.ts";
import { activeScoutPairs, claimIdea, liveIdeasAll, updateIdeaStatus, type TradeIdea } from "../db.ts";
import type { Env } from "../types.ts";
import { analyze } from "./analyst.ts";
import { claim, due, finish, history, memory, planResult, prune, type Memory } from "./journal.ts";
import { FIVE, MINUTE, QUARTER, higherFrames, loadMarket, quote, refreshLastFlow, snapshot, type Market, type Regime } from "./market.ts";
import { cardMessage, followMessage } from "./messages.ts";
import { confirm, executable, IDEA_TTL, nextStatus, PLAN_TTL, review, type Signal } from "./rules.ts";

const ENTRY_WINDOW = 2 * MINUTE;

export async function runScoutTick(env: Env, scheduledTime: number, sender?: Sender): Promise<void> {
  const at = Math.floor(scheduledTime / FIVE) * FIVE;
  if (Date.now() < at || Date.now() >= at + FIVE) return;
  const [pairs, ideas] = await Promise.all([activeScoutPairs(env), liveIdeasAll(env)]);
  const symbols = new Set([...pairs.map(p => p.symbol), ...ideas.map(i => i.symbol)]);
  if (!symbols.size) return;
  if (scheduledTime % 86_400_000 < MINUTE) await prune(env, at);
  const send = sender ?? makeSender(new Api(env.BOT_TOKEN), env);
  await Promise.all([...symbols].map(async symbol => {
    try {
      const ids = pairs.filter(p => p.symbol === symbol && p.since < at).map(p => p.tg_id);
      await scan(env, send, symbol, at, ids, ideas.filter(i => i.symbol === symbol));
    } catch (e) {
      console.error(`scout ${symbol} failed`, e instanceof Error ? e.message : String(e));
    }
  }));
}

async function scan(env: Env, send: Sender, symbol: string, at: number, ids: number[], ideas: TradeIdea[]) {
  const rows = await history(env, symbol, at);
  const prev = memory(rows, at);
  const check = rows.find(r => r.kind === "check" && r.bar_at === at);
  const current = rows.find(r => r.kind === "review" && r.bar_at === at);
  const reviewDue = ids.length > 0 && at % QUARTER === 0 && due(current, Date.now());
  const watching = ids.length > 0 && prev?.analysis.scenarios.length && at <= prev.reviewedAt + PLAN_TTL &&
    !planResult(rows, prev.reviewedAt);
  const checkDue = (watching || ideas.length > 0) && due(check, Date.now());
  if (!checkDue && !reviewDue) return;
  if (!checkDue && check?.outcome === "running") return;

  let market: Promise<Market> | undefined;
  let higher: ReturnType<typeof higherFrames> | undefined;
  const eligible = ids.filter(id => !ideas.some(i => i.tg_id === id));
  const canEnter = checkDue && watching && eligible.length && prev && prev.savedAt < at &&
    at < prev.reviewedAt + PLAN_TTL && prev.analysis.scenarios.some(s => at % (s.minutes * MINUTE) === 0);
  const getMarket = () => market ??= loadMarket(symbol, at, reviewDue, env, canEnter ? at + ENTRY_WINDOW : undefined);
  const getHigher = () => higher ??= higherFrames(symbol, at, env);
  let outcome = check?.outcome;
  let checkDetail = check?.detail ?? "";

  // At a quarter-hour boundary the closing candle belongs to the previously saved plan.
  if (checkDue) {
    const lease = await claim(env, symbol, at, "check", check);
    if (lease === null) return;
    try {
      const data = await getMarket();
      const events: string[] = [];
      for (const idea of ideas) {
        events.push(...await follow(env, send, idea, data, at));
      }
      outcome = "tracking";
      if (watching && prev) {
        const same4h = Math.floor(prev.reviewedAt / (16 * QUARTER)) === Math.floor(at / (16 * QUARTER));
        const regime = same4h ? prev.analysis.regime : (await getHigher()).regime;
        outcome = await monitor(env, send, symbol, eligible, prev, data, regime, at);
      }
      if (events.includes("delivery_error")) {
        events.push(outcome);
        outcome = "delivery_error";
      }
      checkDetail = [...new Set(events)].join(",");
      if (outcome === "missing_flow" && data.flowError) checkDetail = data.flowError;
    } catch (e) {
      outcome = "data_error";
      checkDetail = e instanceof Error ? e.message : "market unavailable";
    }
    await finish(env, symbol, at, "check", lease, outcome, checkDetail);
    if (outcome === "data_error" && Date.now() - at < ENTRY_WINDOW) return;
  }
  if (!reviewDue) return;
  const lease = await claim(env, symbol, at, "review", current);
  if (lease === null) return;
  let stage = "data_error";
  try {
    const data = await getMarket();
    if (data.flowError) {
      await finish(env, symbol, at, "review", lease, "missing_flow", data.flowError);
      return;
    }
    const frames = await getHigher();
    const checks = rows.filter(r => r.kind === "check" && r.bar_at < at && r.bar_at > (prev?.reviewedAt ?? 0)).reverse();
    const monitor = checks.map(r => r.outcome);
    if (outcome) monitor.push(outcome);
    const followUps = [...checks.map(r => r.detail), checkDetail].flatMap(detail => detail.split(","))
      .filter(s => ["entered", "t1_hit", "completed", "t2_hit", "breakeven", "stopped", "invalidated", "expired"].includes(s));
    const context = {
      market: await snapshot(symbol, at, data, frames, env),
      previous_review: prev ? { closed_utc: new Date(prev.reviewedAt).toISOString(), ...prev.analysis } : null,
      monitor, follow_ups: [...new Set(followUps)],
    };
    stage = "model_error";
    const { analysis, provider, model, failures, failover } = await analyze(env, context, raw => review(raw, data, frames.regime), lease);
    const result = analysis.scenarios.length ? "armed" : analysis.rejected.length ? "rejected" : "no_setup";
    const detail = JSON.stringify({
      provider, model, failover, failures: failures.slice(-12).map(f => f.slice(0, 180)), feed: data.feed, flow: context.market.cvd_change_90m !== null,
      previous_at: prev?.reviewedAt ?? null, monitor, follow_ups: context.follow_ups,
    });
    await finish(env, symbol, at, "review", lease, result, detail, analysis);
  } catch (e) {
    await finish(env, symbol, at, "review", lease, stage, e instanceof Error ? e.message : "unavailable");
  }
}

async function monitor(env: Env, send: Sender, symbol: string, ids: number[], prev: Memory,
  data: Market, regime: Regime, at: number): Promise<string> {
  if (!ids.length) return "tracking";
  if (prev.savedAt >= at) return "late";
  let outcome = "waiting";
  for (const plan of prev.analysis.scenarios) {
    let signal = confirm(plan, prev.reviewedAt, at, data, regime);
    if (signal === "missing_flow" && await refreshLastFlow(env, symbol, data, at + ENTRY_WINDOW)) {
      signal = confirm(plan, prev.reviewedAt, at, data, regime);
    }
    if (typeof signal === "string") {
      outcome = signal;
      continue;
    }
    if (Date.now() - at >= ENTRY_WINDOW) return "late";
    const entry = await quote(symbol, plan.direction, at, env);
    const rr = executable(signal, entry);
    if (typeof rr === "string") return rr;
    return deliver(env, send, symbol, ids, signal, entry, rr, at);
  }
  return outcome;
}

async function deliver(env: Env, send: Sender, symbol: string, ids: number[], signal: Signal,
  entry: number, rr: number, at: number): Promise<string> {
  const { direction, stop, t1, t2, setup, reason } = signal.plan;
  const deadline = at + ENTRY_WINDOW;
  const expires = at + IDEA_TTL;
  const message = cardMessage(symbol, signal, entry, rr, at, expires);
  let sent = 0;
  let failed = false;
  for (const tg_id of ids) {
    if (Date.now() >= deadline) return "late";
    const id = await claimIdea(env, {
      symbol, tg_id, direction, entry, stop, t1, t2, rr, setup, reason, expires_at: expires,
    }, at);
    if (!id) continue;
    if (Date.now() >= deadline) {
      await updateIdeaStatus(env, id, "entered", "delivery_failed", Date.now());
      return "late";
    }
    try {
      await send(tg_id, message, deadline);
      sent++;
    } catch {
      await updateIdeaStatus(env, id, "entered", "delivery_failed", Date.now());
      if (Date.now() >= deadline) return "late";
      failed = true;
    }
  }
  return failed ? "delivery_error" : sent ? "sent" : "suppressed";
}

async function follow(env: Env, send: Sender, idea: TradeIdea, market: Market, at: number): Promise<string[]> {
  const events: string[] = [];
  for (const k of market.five) {
    const next = nextStatus(idea, k);
    if (!next) continue;
    const end = k.closeTime + 1;
    if (!await updateIdeaStatus(env, idea.id, idea.status, next, end)) return events;
    try {
      await send(idea.tg_id, followMessage(idea, next, k.close, end));
    } catch {
      if (at < idea.expires_at) {
        await updateIdeaStatus(env, idea.id, next, idea.status, idea.updated_at);
      } else if (next === "entered" || next === "t1_hit") {
        await updateIdeaStatus(env, idea.id, next, "expired", at);
      }
      return [...events, "delivery_error"];
    }
    events.push(next);
    if (next !== "entered" && next !== "t1_hit") return events;
    idea = { ...idea, status: next, updated_at: end };
  }
  if (at >= idea.expires_at && await updateIdeaStatus(env, idea.id, idea.status, "expired", at)) {
    events.push("expired");
  }
  return events;
}
