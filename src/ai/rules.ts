import type { IdeaStatus, TradeIdea } from "../db.ts";
import type { Kline } from "../market/kucoin.ts";
import { FIVE, MINUTE, QUARTER, netFlow, volatility, volumeRatio, type Market, type Regime } from "./market.ts";

export const PLAN_TTL = 2 * QUARTER;
export const IDEA_TTL = 8 * QUARTER;
export const MIN_RR = 2;
const MAX_STOP_ATR = 1.5;

export const RULEBOOK_SYSTEM = `Review one OKX perpetual every 15 minutes for an intraday trader. You prepare conditional plans. Only the independent monitor can issue an alert.
Read the last review as historical evidence. Reassess its levels against new candles, flow, monitor outcomes and follow_ups (closed-candle events for prior cards). Briefly explain in Persian what changed or still holds. Return the complete replacement list. Keep a prior plan only if still justified. An empty list cancels old plans. Never claim to have sent an alert or filled a trade.
Candles are closed, oldest first [open,high,low,close,volume]. Consider 1m/5m timing, 15m structure, 1h levels, 4h and daily direction. Start the summary with support and resistance. Missing tape is unknown. Avoid chasing, mid-range entries and adverse CVD divergence.
Plan a FUTURE close above trigger for a long, below for a short. The current price must be between stop and trigger. Require long above dailySma200 with h4Close > h4Ema9, short below with h4Close < h4Ema9. If mixed, explain and return [].
Use breakout_close (long) or breakdown_close (short) at a defended range boundary, preferably after shrinking bounces. For squeeze_reclaim use a sweep back inside followed by a confirmation close. For edge_fade use a range edge rejection. For pullback_structure look for a rejection at EMA9/21, POC or a prior breakout level. Choose 5m for fast shelf breaks or 15m for broader confirmation. Wicks alone never trigger.
Stop beyond structure also cancels the plan on a 5m close before entry. Risk from trigger must be 0.2 to 1.5 times atr15. T1 at a credible opposing level must allow at least 2R with room for slippage. T2 beyond T1 or null. Do not force a trade or invent levels to meet the ratio.
Only strict JSON with summary and scenarios (at most one per direction). Write plain Persian, no markup. Shape:
{"summary":"market view and changes, max 220 characters","scenarios":[{"direction":"long","setup":"breakout_close","minutes":5,"trigger":100,"stop":99,"t1":102.5,"t2":103,"reason":"evidence and condition in Persian, max 140 characters"}]}
The numbers are illustrative. Use the supplied market prices.`;

export const SETUPS = {
  breakout_close: "شکست صعودی",
  breakdown_close: "شکست نزولی",
  squeeze_reclaim: "بازپس‌گیری سطح",
  edge_fade: "برگشت از لبهٔ محدوده",
  pullback_structure: "اصلاح تا سطح کلیدی",
};

export interface Scenario {
  direction: "long" | "short";
  setup: keyof typeof SETUPS;
  minutes: 5 | 15;
  trigger: number;
  stop: number;
  t1: number;
  t2: number | null;
  reason: string;
}

export interface Analysis {
  summary: string;
  scenarios: Scenario[];
  regime: Regime;
  rejected: string[];
}

function plain(value: unknown, max: number): string {
  if (typeof value !== "string") throw new Error("missing text");
  const text = value.replace(/[<>*`~|_\[\]#\u202a-\u202e\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim();
  if (text.length < 4) throw new Error("empty text");
  if (text.length <= max) return text;
  const end = text.lastIndexOf(" ", max - 1);
  if (end < 4) throw new Error("invalid text");
  return text.slice(0, end) + "…";
}

function price(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

function scenario(value: unknown): Scenario {
  if (!value || typeof value !== "object") throw new Error("invalid scenario");
  const { direction, minutes, setup, trigger, stop, t1, t2, reason } = value as Partial<Scenario>;
  if ((direction !== "long" && direction !== "short") || (minutes !== 5 && minutes !== 15) ||
      typeof setup !== "string" || !Object.hasOwn(SETUPS, setup) ||
      !price(trigger) || !price(stop) || !price(t1) || !(t2 === null || price(t2))) throw new Error("invalid fields");
  return { direction, minutes, setup, trigger, stop, t1, t2, reason: plain(reason, 140) };
}

function sign(s: Scenario) {
  return s.direction === "long" ? 1 : -1;
}

function aligned(s: Scenario, p: number, regime: Regime) {
  const d = sign(s);
  return d * (p - regime.dailySma200) > 0 && d * (regime.h4Close - regime.h4Ema9) > 0;
}

export function riskReward(s: Scenario, entry: number, atr: number): number | string {
  const d = sign(s);
  const risk = d * (entry - s.stop);
  if (!price(entry) || !price(atr) || risk < 0.2 * atr || risk > MAX_STOP_ATR * atr) return "stop_distance";
  if (s.t2 !== null && d * (s.t2 - s.t1) <= 0) return "target_order";
  const rr = d * (s.t1 - entry) / risk;
  return Number.isFinite(rr) && rr >= MIN_RR ? rr : "reward_risk";
}

export function review(raw: unknown, market: Market, regime: Regime): Analysis {
  if (!raw || typeof raw !== "object" || !("summary" in raw) || !("scenarios" in raw) ||
      !Array.isArray(raw.scenarios) || raw.scenarios.length > 2) throw new Error("invalid review");
  const summary = plain(raw.summary, 360);
  const p = market.five.at(-1)!.close;
  const atr = volatility(market.fifteen);
  const scenarios: Scenario[] = [];
  const rejected: string[] = [];
  for (const s of raw.scenarios.map(scenario)) {
    const d = sign(s);
    const rr = riskReward(s, s.trigger, atr);
    if (scenarios.some(plan => plan.direction === s.direction)) rejected.push("duplicate");
    else if ((s.setup === "breakout_close" && d < 0) || (s.setup === "breakdown_close" && d > 0)) rejected.push("direction");
    else if (!aligned(s, p, regime)) rejected.push("trend");
    else if (d * (s.trigger - p) <= 0 || d * (p - s.stop) <= 0) rejected.push("already_crossed");
    else if (typeof rr === "string") rejected.push(rr);
    else scenarios.push(s);
  }
  return { summary, scenarios, regime, rejected };
}

export type Signal = { plan: Scenario; close: number; atr: number };

export function confirm(s: Scenario, reviewedAt: number, at: number, market: Market, regime: Regime): Signal | string {
  if (at <= reviewedAt || at >= reviewedAt + PLAN_TTL) return "expired";
  const d = sign(s);
  const interval = s.minutes * MINUTE;
  const bars = s.minutes === 5 ? market.five : market.fifteen;
  const last = bars.at(-1)!;
  // Reconstruct the first crossing from closed bars, even after a missed cron or a restart.
  for (const k of market.five) {
    const end = k.closeTime + 1;
    if (end <= reviewedAt) continue;
    if (d * (k.close - s.stop) <= 0) return "invalidated";
    if (end % interval === 0 && d * (k.close - s.trigger) > 0 && end < at) return "passed";
  }
  if (last.closeTime + 1 !== at || d * (last.close - s.trigger) <= 0) return "waiting";
  if (!aligned(s, last.close, regime)) return "trend";
  const atr = volatility(market.fifteen);
  const ratio = volumeRatio(bars);
  const breakout = s.setup === "breakout_close" || s.setup === "breakdown_close";
  if (ratio < 0.7 || ((breakout || s.setup === "pullback_structure") && ratio <= 1)) return "volume";
  if (breakout) {
    const prior = bars.slice(-7, -1);
    const high = Math.max(...prior.map(k => k.high));
    const low = Math.min(...prior.map(k => k.low));
    if (high - low < 1.5 * volatility(bars) || d * (last.close - (d > 0 ? high : low)) <= 0) return "range";
  }
  const delta = netFlow(market, interval / FIVE);
  const cvd = netFlow(market, 18);
  if (delta === null || cvd === null) return "missing_flow";
  if (d * delta <= 0 || d * cvd < 0) return "flow";
  const rr = riskReward(s, last.close, atr);
  return typeof rr === "string" ? rr : { plan: s, close: last.close, atr };
}

export function executable(signal: Signal, entry: number): number | string {
  const { plan, atr } = signal;
  const distance = sign(plan) * (entry - plan.trigger);
  if (distance <= 0 || distance > 0.5 * atr) return "moved";
  return riskReward(plan, entry, atr);
}

export function nextStatus(idea: TradeIdea, k: Kline): IdeaStatus | null {
  const at = k.closeTime + 1;
  if (at <= idea.updated_at || at <= idea.created_at || at > idea.expires_at) return null;
  const d = idea.direction === "long" ? 1 : -1;
  const stop = idea.status === "t1_hit" ? idea.entry : idea.stop;
  if (d * (k.close - stop) <= 0) {
    if (idea.status === "active") return "invalidated";
    return idea.status === "t1_hit" ? "breakeven" : "stopped";
  }
  if (idea.status === "active") return d * (k.close - idea.entry) >= 0 ? "entered" : null;
  if (idea.t2 !== null && d * (k.close - idea.t2) >= 0) return "t2_hit";
  if (idea.status === "entered" && d * (k.close - idea.t1) >= 0) return idea.t2 === null ? "completed" : "t1_hit";
  return null;
}
