/**
 * هستهٔ فازبندیِ حجمی — انباشت/توزیع بر پایهٔ «رفتارِ حجم» (خوانشِ حجم‌محور از منطقِ وایکف).
 *
 * 📊 این موتور صرفاً حجم‌محور است:
 *  • برچسبِ «انباشت» یا «توزیع» فقط با برتریِ حجمِ خرید/فروش داخل جعبه صادر می‌شود —
 *    روندِ پیش از جعبه (رانِ قبلی) فقط «زمینه» است و هرگز به‌تنهایی برچسب نمی‌سازد.
 *  • فیک‌اوت‌ها (اسپرینگ/آپ‌ثراست) و خروج‌های پرحجم (نشانهٔ قدرت/ضعف) همگی با
 *    کلوزِ کندلِ بسته + سنجشِ حجمِ همان کندل تأیید می‌شوند.
 *  • قانونِ کلِ پروژه: کندلِ ناتمام هرگز — همه‌چیز از کندلِ بسته‌شده.
 *
 * توابعِ این فایل خالص‌اند و شبکه و دیتابیس نمی‌شناسند — تست: scripts/test-wy.ts
 */
import type { Kline } from "../market/kucoin.ts";
import { wilderAtr } from "../sr/core.ts";

// ---------- پارامترها ----------

export const WY_TFS = ["1h", "4h", "1d"] as const;
export type WyTf = (typeof WY_TFS)[number];

export interface WyParams {
  atrPeriod: number;
  /** حداقلِ کندل‌های جعبه — جعبهٔ کوتاه‌تر فاز نیست */
  minCandles: number;
  /** بیشینهٔ عرضِ جعبه بر حسب ATR (مقیاسِ خودِ نماد) */
  maxWidthAtr: number;
  /** دروازهٔ حجم: نسبتِ برتری — بالای این = غلبهٔ خرید، زیرِ وارونش = غلبهٔ فروش */
  volDomRatio: number;
  /** خشک‌شدنِ حجم: میانگینِ حجمِ یک‌سومِ پایانیِ جعبه نسبت به میانگینِ کل */
  dryUpRatio: number;
  /** حجمِ کندلِ فیک‌اوت (اسپرینگ/آپ‌ثراست) نسبت به میانگینِ جعبه */
  springVolMult: number;
  /** حجمِ کندلِ خروج (SOS/SOW) نسبت به میانگینِ حجمِ پنجره */
  sosVolMult: number;
  /** پنجرهٔ میانگینِ حجم برای سنجشِ خروج */
  volWindow: number;
  /** لبهٔ نرمِ مرزها — کلوزِ اندکی بیرون، هنوز داخل است */
  softEdge: number;
  /** آستانهٔ رانِ پیش از جعبه (×ATR) — فقط «زمینه»، هرگز برچسب‌ساز نیست */
  preLegAtr: number;
  /** حداقلِ فاصلهٔ دو اعلانِ «احتمالِ فاز» برای یک (نماد، تایم‌فریم) */
  suspectedCooldownMs: number;
}

export const WY_PARAMS: WyParams = {
  atrPeriod: 14,
  minCandles: 15,
  maxWidthAtr: 2.0,
  volDomRatio: 1.2,
  dryUpRatio: 0.8,
  springVolMult: 1.5,
  sosVolMult: 2.0,
  volWindow: 20,
  softEdge: 0.002,
  preLegAtr: 1.5,
  suspectedCooldownMs: 6 * 60 * 60 * 1000,
};

// ---------- جعبه ----------

/** جعبهٔ قیمتی — مرزها در لحظهٔ اکتساب ثابت می‌مانند و سطحِ مرجعِ همهٔ قوانین‌اند */
export interface WyBox {
  low: number;
  high: number;
  /** هویتِ جعبه — اوپن‌تایمِ نخستینِ کندلِ پنجره در لحظهٔ اکتساب */
  openTime: number;
  endIndex: number;
  candles: number;
  widthAtr: number;
}

/**
 * یافتنِ جعبه: از آخرین کندل به عقب می‌رویم تا عرضِ کلِ پنجره از maxWidthAtr×ATR بگذرد.
 * فقط برای «اکتساب» به‌کار می‌رود؛ پس از اکتساب، چرخهٔ عمرِ جعبه با قوانینِ کندل اداره می‌شود.
 */
export function findPhaseBox(cks: Kline[], atr: number, p: WyParams = WY_PARAMS): WyBox | null {
  const L = cks.length;
  if (L < p.minCandles || !Number.isFinite(atr) || atr <= 0) return null;
  let lo = cks[L - 1]!.low;
  let hi = cks[L - 1]!.high;
  let start = L - 1;
  const limit = p.maxWidthAtr * atr;
  for (let i = L - 2; i >= 0; i--) {
    const c = cks[i]!;
    const nlo = Math.min(lo, c.low);
    const nhi = Math.max(hi, c.high);
    if (nhi - nlo <= limit) {
      lo = nlo;
      hi = nhi;
      start = i;
    } else break;
  }
  const candles = L - start;
  if (candles < p.minCandles) return null;
  const mid = (lo + hi) / 2;
  if (mid <= 0) return null;
  return {
    low: lo,
    high: hi,
    openTime: cks[start]!.openTime,
    endIndex: L - 1,
    candles,
    widthAtr: (hi - lo) / atr,
  };
}

// ---------- شواهدِ حجمی ----------

export interface WyEvidence {
  /** نسبتِ حجمِ سبز به قرمز داخل جعبه — دروازهٔ اصلیِ برچسب */
  domRatio: number;
  /** خشک‌شدنِ حجم در یک‌سومِ پایانیِ جعبه */
  dryUp: boolean;
  lateVolRatio: number;
  /** کف‌های بالاتر در یک‌سومِ پایانی (نشانهٔ جذبِ عرضه) */
  higherLows: boolean;
  /** سقف‌های پایین‌تر (نشانهٔ توزیع) */
  lowerHighs: boolean;
  /** زمینه: جعبه پس از ریزش/رشد شکل گرفته؟ — فقط زمینه */
  afterDecline: boolean;
  afterAdvance: boolean;
  preLegAtr: number | null;
}

export function evaluateVolume(box: WyBox, cks: Kline[], atr: number, p: WyParams = WY_PARAMS): WyEvidence {
  const seg = cks.slice(Math.max(0, box.endIndex - box.candles + 1), box.endIndex + 1);
  let upVol = 0;
  let downVol = 0;
  const vols: number[] = [];
  for (const k of seg) {
    const v = k.volume || 0;
    vols.push(v);
    if (k.close >= k.open) upVol += v;
    else downVol += v;
  }
  const domRatio = downVol > 0 ? Math.min(upVol / downVol, 9.9) : upVol > 0 ? 9.9 : 1;

  const third = Math.max(1, Math.floor(seg.length / 3));
  const late = vols.slice(-third);
  const allAvg = vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
  const lateAvg = late.length ? late.reduce((a, b) => a + b, 0) / late.length : 0;
  const lateVolRatio = allAvg > 0 ? lateAvg / allAvg : 1;
  const dryUp = lateVolRatio < p.dryUpRatio;

  const avgOf = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const lowsFirst = avgOf(seg.slice(0, third).map((k) => k.low));
  const lowsLate = avgOf(seg.slice(-third).map((k) => k.low));
  const highsFirst = avgOf(seg.slice(0, third).map((k) => k.high));
  const highsLate = avgOf(seg.slice(-third).map((k) => k.high));
  const higherLows = lowsLate - lowsFirst > 0.25 * atr;
  const lowerHighs = highsFirst - highsLate > 0.25 * atr;

  let preLegAtr: number | null = null;
  const startIdx = Math.max(0, box.endIndex - box.candles + 1);
  if (startIdx > 0) {
    const len = Math.min(startIdx, box.candles);
    if (len >= 3) {
      const a = cks[startIdx - len]!.close;
      const b = cks[startIdx]!.open;
      preLegAtr = (b - a) / atr;
    }
  }
  return {
    domRatio,
    dryUp,
    lateVolRatio: Math.round(lateVolRatio * 100) / 100,
    higherLows,
    lowerHighs,
    afterDecline: preLegAtr != null && preLegAtr <= -p.preLegAtr,
    afterAdvance: preLegAtr != null && preLegAtr >= p.preLegAtr,
    preLegAtr: preLegAtr != null ? Math.round(preLegAtr * 100) / 100 : null,
  };
}

/** میانگینِ حجمِ کندل‌های جعبه — مخرجِ همهٔ نسبت‌های حجمیِ رویدادها */
export function boxAvgVolume(box: WyBox, cks: Kline[]): number {
  const seg = cks.slice(Math.max(0, box.endIndex - box.candles + 1), box.endIndex + 1);
  const vols = seg.map((k) => k.volume || 0).filter((v) => v > 0);
  return vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
}

/** برچسبِ فاز — «دروازهٔ حجم» + دست‌کم یک شاهدِ دیگر؛ بدونِ برتریِ حجم، هیچ برچسبی نمی‌آید */
export type WyPhase = "accumulation" | "distribution";

export function classifyPhase(ev: WyEvidence, p: WyParams = WY_PARAMS): WyPhase | null {
  if (ev.domRatio >= p.volDomRatio) {
    const extra = (ev.dryUp ? 1 : 0) + (ev.higherLows ? 1 : 0) + (ev.afterDecline ? 1 : 0);
    return extra >= 1 ? "accumulation" : null;
  }
  if (ev.domRatio <= 1 / p.volDomRatio) {
    const extra = (ev.dryUp ? 1 : 0) + (ev.lowerHighs ? 1 : 0) + (ev.afterAdvance ? 1 : 0);
    return extra >= 1 ? "distribution" : null;
  }
  return null;
}

// ---------- رویدادها و ماشینِ وضعیت ----------

export type WyEventType =
  | "PHASE_ACCUM_SUSPECTED"
  | "PHASE_DIST_SUSPECTED"
  | "SPRING"
  | "UPTHURST"
  | "ACCUM_SOS"
  | "DIST_SOW";

export interface WyEvent {
  type: WyEventType;
  /** زمانِ کندلِ تأییدکننده — بخشی از کلیدِ ضدِ تکرار */
  candleTime: number;
  price: number;
  /** حجمِ مؤثر / میانگینِ جعبه */
  volRatio: number;
  phase: WyPhase | null;
}

export interface WyState {
  /** جعبهٔ زنده — null یعنی جعبه‌ای در کار نیست */
  box: { low: number; high: number; openTime: number } | null;
  phase: WyPhase | null;
  /** جعبهٔ مُردهٔ اخیر — فقط برای کارت و چارتِ رویدادِ پایانِ فاز */
  done_box: { low: number; high: number; openTime: number } | null;
  /** شواهدِ حجمی — برای کارتِ رویداد */
  ev: WyEvidence | null;
  boxAvgVol: number;
  spring_done: boolean;
  upthrust_done: boolean;
  sos_done: boolean;
  sow_done: boolean;
  /** فیک‌اوتِ در انتظارِ برگشت */
  pending: { dir: "below" | "above"; volRatio: number } | null;
  /** آخرین سمتِ کلوزِ بیرون از جعبه — سنجشِ پایداریِ شکستِ بی‌حجم */
  side: "up" | "down" | null;
  last_processed_candle: number;
  last_phase_event_at: number;
}

export function freshWyState(): WyState {
  return {
    box: null,
    phase: null,
    done_box: null,
    ev: null,
    boxAvgVol: 0,
    spring_done: false,
    upthrust_done: false,
    sos_done: false,
    sow_done: false,
    pending: null,
    side: null,
    last_processed_candle: 0,
    last_phase_event_at: 0,
  };
}

const r1 = (x: number) => Math.round(x * 10) / 10;

/** پایانِ فاز — جعبه به «جعبهٔ مُرده» می‌رود تا کارت/چارتِ رویدادِ پایانی مرزش را داشته باشد */
function completePhase(st: WyState): void {
  if (st.box) st.done_box = { ...st.box };
  st.box = null;
  st.phase = null;
  st.pending = null;
  st.side = null;
}

/**
 * یک تیکِ کاملِ ماشینِ وضعیت — خالص؛ IO در engine.ts پیرامونش است.
 * چرخهٔ عمرِ جعبه از همین‌جا اداره می‌شود:
 *  اکتساب → برچسبِ حجمی (subject به cooldown) → فیک‌اوت/خروج → پایانِ فاز.
 */
export function advanceWy(
  prev: WyState,
  cks: Kline[],
  atr: number,
  opts: { now: number; params?: WyParams }
): { st: WyState; events: WyEvent[] } {
  const p = opts.params ?? WY_PARAMS;
  const st: WyState = JSON.parse(JSON.stringify(prev));
  const events: WyEvent[] = [];
  const L = cks.length;
  if (L < 5 || !Number.isFinite(atr) || atr <= 0) return { st, events };
  const isFresh = prev.last_processed_candle === 0;

  // ---------- اکتسابِ جعبه — فقط وقتی جعبه‌ای در کار نیست ----------
  if (!st.box) {
    const box = findPhaseBox(cks, atr, p);
    if (box) {
      const ev = evaluateVolume(box, cks, atr, p);
      st.box = { low: box.low, high: box.high, openTime: box.openTime };
      st.ev = ev;
      st.boxAvgVol = boxAvgVolume(box, cks);
      st.pending = null;
      st.side = null;
      st.spring_done = false;
      st.upthrust_done = false;
      st.sos_done = false;
      st.sow_done = false;
      const phase = classifyPhase(ev, p);
      if (phase) {
        st.phase = phase;
        if (opts.now - st.last_phase_event_at >= p.suspectedCooldownMs) {
          st.last_phase_event_at = opts.now;
          events.push({
            type: phase === "accumulation" ? "PHASE_ACCUM_SUSPECTED" : "PHASE_DIST_SUSPECTED",
            candleTime: cks[L - 1]!.openTime,
            price: cks[L - 1]!.close,
            volRatio: r1(phase === "accumulation" ? ev.domRatio : Math.min(1 / Math.max(ev.domRatio, 0.1), 9.9)),
            phase,
          });
        }
      }
    }
  }

  // ---------- قوانینِ کندل — فقط با جعبهٔ زنده و فازِ برچسب‌خورده؛ تاریخِ جعبهٔ نو بازپخش نمی‌شود ----------
  if (st.box && st.phase && !isFresh) {
    const tail = cks.filter((c) => c.openTime > prev.last_processed_candle);
    for (const c of tail) {
      if (!st.box || !st.phase) break;
      const hiEdge = st.box.high * (1 + p.softEdge);
      const loEdge = st.box.low * (1 - p.softEdge);
      const vr = st.boxAvgVol > 0 ? (c.volume || 0) / st.boxAvgVol : 0;
      if (st.phase === "accumulation") {
        if (st.pending?.dir === "below") {
          if (c.close > st.box.low) {
            // برگشت به بالای کف — اسپرینگ فقط اگر حجمِ فیک‌اوت رسا بوده باشد
            if (!st.spring_done && st.pending.volRatio >= p.springVolMult) {
              st.spring_done = true;
              events.push({ type: "SPRING", candleTime: c.openTime, price: c.close, volRatio: st.pending.volRatio, phase: st.phase });
            }
            st.pending = null;
            st.side = null;
          } else {
            completePhase(st); // کلوزِ دوم زیر کف — شکستِ واقعی؛ بی‌سروصدا
          }
          continue;
        }
        if (c.close < loEdge) {
          st.pending = { dir: "below", volRatio: r1(vr) };
          continue;
        }
        if (c.close > hiEdge) {
          if (vr >= p.sosVolMult && !st.sos_done) {
            st.sos_done = true;
            events.push({ type: "ACCUM_SOS", candleTime: c.openTime, price: c.close, volRatio: r1(vr), phase: st.phase });
            completePhase(st);
            break;
          }
          if (st.side === "up") {
            completePhase(st); // پایداریِ بی‌حجم بیرونِ سقف — فاز بی‌اعلان تمام شد
            break;
          }
          st.side = "up";
          continue;
        }
        st.side = null;
      } else {
        // توزیع — آینهٔ کاملِ انباشت
        if (st.pending?.dir === "above") {
          if (c.close < st.box.high) {
            if (!st.upthrust_done && st.pending.volRatio >= p.springVolMult) {
              st.upthrust_done = true;
              events.push({ type: "UPTHURST", candleTime: c.openTime, price: c.close, volRatio: st.pending.volRatio, phase: st.phase });
            }
            st.pending = null;
            st.side = null;
          } else {
            completePhase(st); // کلوزِ دوم بالای سقف — شکستِ واقعی
          }
          continue;
        }
        if (c.close > hiEdge) {
          st.pending = { dir: "above", volRatio: r1(vr) };
          continue;
        }
        if (c.close < loEdge) {
          if (vr >= p.sosVolMult && !st.sow_done) {
            st.sow_done = true;
            events.push({ type: "DIST_SOW", candleTime: c.openTime, price: c.close, volRatio: r1(vr), phase: st.phase });
            completePhase(st);
            break;
          }
          if (st.side === "down") {
            completePhase(st);
            break;
          }
          st.side = "down";
          continue;
        }
        st.side = null;
      }
    }
  }

  st.last_processed_candle = cks[L - 1]!.openTime;
  return { st, events };
}

/** ATR وایلدر — از هستهٔ S/R عاریه گرفته می‌شود؛ یک حقیقت برای هر دو موتور */
export { wilderAtr };
