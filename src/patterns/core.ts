/**
 * هستهٔ الگوهای کندل — تشخیصِ الگو + امتیازِ زمینه (رویکردِ ترکیبی).
 *
 * 🕯 قانونِ کل: خودِ الگو به‌تنهایی سیگنال نیست — اعلان فقط وقتی صادر می‌شود که
 * دست‌کم یک تأییدِ مستقل (حجم، زمینهٔ روند، ناحیهٔ S/R) کنارِ الگو باشد
 * و امتیاز به آستانه برسد. هیچ برچسبی ادعای پیش‌بینی ندارد.
 *
 *  • همه‌چیز از کندلِ بسته‌شده — قانونِ کتابِ کلِ پروژه.
 *  • تشخیصِ ATR-مقیاس: آستانه‌ها بر حسب ATR خودِ نماد، نه عددِ ثابت.
 *  • برای هر کندل حداکثر یک الگو (اولویتِ انگلفینگ ← سایه‌ای) — ضدِ نویز.
 *
 * توابعِ این فایل خالص‌اند و شبکه و دیتابیس نمی‌شناسند — تست: scripts/test-patterns.ts
 */
import type { Kline } from "../market/kucoin.ts";
import { wilderAtr } from "../sr/core.ts";

// ---------- پارامترها ----------

export const PT_TFS = ["1h", "4h", "1d"] as const;
export type PtTf = (typeof PT_TFS)[number];

export interface PtParams {
  atrPeriod: number;
  /** حداقلِ بدنهٔ معنادار (×ATR) — کندل‌های سوزنیِ بی‌بدنه الگو نیستند */
  minBodyAtr: number;
  /** حداقلِ دامنهٔ کندل برای الگوهای سایه‌ای (×ATR) */
  minRangeAtr: number;
  /** سایهٔ الگو دست‌کم چند برابرِ بدنه */
  wickBody: number;
  /** سرِ مخالفِ الگو (سایهٔ دیگر) حداکثر چند برابرِ بدنه */
  headBody: number;
  /** پنجرهٔ میانگینِ حجم برای سنجشِ کندلِ الگو */
  volWindow: number;
  /** حجمِ کندلِ الگو دست‌کم چند برابرِ میانگین */
  volMult: number;
  /** پنجرهٔ رانِ پیش از الگو (تعداد کندل) */
  legWindow: number;
  /** حداقلِ رانِ مخالف پیش از الگو (×ATR) — الگوی برگشتی بی‌روندِ قبلی بی‌زمینه است */
  legAtr: number;
  /** حداقلِ امتیاز برای اعلان — الگو (۱) + تأییدهای مستقل */
  fireScore: number;
}

export const PT_PARAMS: PtParams = {
  atrPeriod: 14,
  minBodyAtr: 0.3,
  minRangeAtr: 1.0,
  wickBody: 2.0,
  headBody: 1.0,
  volWindow: 20,
  volMult: 1.5,
  legWindow: 10,
  legAtr: 1.5,
  fireScore: 2,
};

// ---------- انواع ----------

export type PtEventType = "BULL_ENGULF" | "BEAR_ENGULF" | "HAMMER" | "SHOOT_STAR";

export interface PtState {
  /** آخرین کندلِ بسته‌ای که پردازش شده — ضدِ بازپخشِ تاریخ */
  last_processed_candle: number;
}

export interface PtEvent {
  type: PtEventType;
  /** زمانِ کندلِ الگو — بخشی از کلیدِ ضدِ تکرار */
  candleTime: number;
  /** قیمتِ بسته‌شدنِ کندلِ الگو */
  price: number;
  low: number;
  high: number;
  /** حجمِ کندلِ الگو / میانگینِ پنجره */
  volRatio: number;
  /** رانِ خالصِ پیش از الگو بر حسب ATR — مثبت = رشد، منفی = ریزش */
  legRatio: number;
  volOk: boolean;
  legOk: boolean;
  /** برخورد با ناحیهٔ S/R — موتور پر می‌کند؛ هسته نمی‌شناسد */
  zoneRole: "support" | "resistance" | null;
  zoneLow: number | null;
  zoneHigh: number | null;
  /** ۱ (خودِ الگو) + تأییدهای مستقل */
  score: number;
}

export function freshPtState(): PtState {
  return { last_processed_candle: 0 };
}

// ---------- تشخیصِ یک کندل ----------

interface Candle {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function isBullish(c: Candle): boolean {
  return c.close > c.open;
}

function bodyOf(c: Candle): number {
  return Math.abs(c.close - c.open);
}

/** انگلفینگ: بدنهٔ کندلِ نو، کل بدنهٔ قبلی را می‌پوشاند */
function isEngulfing(cur: Candle, prev: Candle, dir: "bull" | "bear"): boolean {
  const curBodyTop = Math.max(cur.open, cur.close);
  const curBodyBottom = Math.min(cur.open, cur.close);
  const prevBodyTop = Math.max(prev.open, prev.close);
  const prevBodyBottom = Math.min(prev.open, prev.close);
  const covers = curBodyTop >= prevBodyTop && curBodyBottom <= prevBodyBottom;
  if (dir === "bull") return !isBullish(prev) && isBullish(cur) && covers;
  return isBullish(prev) && !isBullish(cur) && covers;
}

/** چکش: سایهٔ پایینی بلند، بدنهٔ کوچک در بالای دامنه — آستانه‌ها ATR-مقیاس */
function isHammer(c: Candle, p: PtParams, atr: number): boolean {
  const body = bodyOf(c);
  const range = c.high - c.low;
  const lowerWick = Math.min(c.open, c.close) - c.low;
  const upperWick = c.high - Math.max(c.open, c.close);
  return (
    range >= p.minRangeAtr * atr && body >= p.minBodyAtr * atr &&
    lowerWick >= p.wickBody * body && upperWick <= p.headBody * body
  );
}

/** شوتینگ استار: آینهٔ چکش — سایهٔ بالایی بلند */
function isShootingStar(c: Candle, p: PtParams, atr: number): boolean {
  const body = bodyOf(c);
  const range = c.high - c.low;
  const lowerWick = Math.min(c.open, c.close) - c.low;
  const upperWick = c.high - Math.max(c.open, c.close);
  return (
    range >= p.minRangeAtr * atr && body >= p.minBodyAtr * atr &&
    upperWick >= p.wickBody * body && lowerWick <= p.headBody * body
  );
}

/** تشخیصِ فقط روی کندلِ آخر — با اولویت؛ حداکثر یک الگو برای هر کندل */
function detectLastCandle(cks: Kline[], atr: number, p: PtParams): { type: PtEventType } | null {
  const L = cks.length;
  if (L < 3) return null;
  const cur = cks[L - 1]!;
  const prev = cks[L - 2]!;
  if (bodyOf(cur) < p.minBodyAtr * atr) return null;
  if (isEngulfing(cur, prev, "bull")) return { type: "BULL_ENGULF" };
  if (isEngulfing(cur, prev, "bear")) return { type: "BEAR_ENGULF" };
  // الگوهای سایه‌ای: دامنهٔ کامل و آستانه‌ها همه ATR-مقیاس
  if (isHammer(cur, p, atr)) return { type: "HAMMER" };
  if (isShootingStar(cur, p, atr)) return { type: "SHOOT_STAR" };
  return null;
}

// ---------- ماشینِ وضعیت — یک کندل، یک تصمیم ----------

/**
 * پیشرویِ وضعیت روی کندل‌های بسته‌شده. کندلِ آخر فقط یک‌بار سنجیده می‌شود؛
 * اگر امتیاز به آستانه برسد، رویداد صادر و نشانگر جلو می‌رود —
 * حتی بدونِ اعلان، نشانگر جلو می‌رود تا همان کندل دوباره سنجیده نشود.
 */
export function advancePt(
  st: PtState,
  cks: Kline[],
  atr: number,
  p: PtParams = PT_PARAMS,
  zone?: { role: "support" | "resistance"; low: number; high: number } | null,
): { st: PtState; event: PtEvent | null } {
  const L = cks.length;
  if (L < p.volWindow + 3 || !Number.isFinite(atr) || atr <= 0) return { st, event: null };
  const last = cks[L - 1]!;
  if (last.openTime <= st.last_processed_candle) return { st, event: null };

  const nextSt: PtState = { last_processed_candle: last.openTime };
  const hit = detectLastCandle(cks, atr, p);
  if (!hit) return { st: nextSt, event: null };

  // حجمِ کندلِ الگو در برابرِ میانگینِ پنجرهٔ قبل از آن
  let volAvg = 0;
  for (let i = L - 1 - p.volWindow; i < L - 1; i++) volAvg += cks[i]!.volume || 0;
  volAvg /= p.volWindow;
  const volRatio = volAvg > 0 ? (last.volume || 0) / volAvg : 0;

  // رانِ پیش از الگو — خالصِ بسته‌شدن‌ها بر حسب ATR
  const legStart = Math.max(0, L - 2 - p.legWindow);
  const legRatio = (cks[L - 2]!.close - cks[legStart]!.close) / atr;

  const dir: "bull" | "bear" = hit.type === "BULL_ENGULF" || hit.type === "HAMMER" ? "bull" : "bear";
  const volOk = volRatio >= p.volMult;
  const legOk = dir === "bull" ? legRatio <= -p.legAtr : legRatio >= p.legAtr;
  const zoneOk = zone != null;
  const score = 1 + (volOk ? 1 : 0) + (legOk ? 1 : 0) + (zoneOk ? 1 : 0);

  if (score < p.fireScore) return { st: nextSt, event: null };

  return {
    st: nextSt,
    event: {
      type: hit.type,
      candleTime: last.openTime,
      price: last.close,
      low: last.low,
      high: last.high,
      volRatio: Math.round(volRatio * 10) / 10,
      legRatio: Math.round(legRatio * 100) / 100,
      volOk,
      legOk,
      zoneRole: zone?.role ?? null,
      zoneLow: zone?.low ?? null,
      zoneHigh: zone?.high ?? null,
      score,
    },
  };
}

export { wilderAtr };
