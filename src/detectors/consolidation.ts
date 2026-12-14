import type { AlertRow } from "../db.ts";
import type { Kline } from "../market/kucoin.ts";
import { closedCandles } from "../market/kucoin.ts";
import { tfHours, DEFAULTS } from "../defaults.ts";

export interface ConsolidationHit {
  low: number;
  high: number;
  widthPct: number;
  windowHours: number;
  price: number;
}

/**
 * «قیمت در یک بازه گیر افتاده است برای بیش از X ساعت»
 * روی کندل‌های بسته‌شده‌ی تایم‌فریم کاربر:
 *  • پنجره = ceil(minHours / hoursPerCandle) کندلِ اخیر
 *  • عرض = (سقفِ بیشینه − کفِ کمینه)/وسط بازه ≤ rangePct٪ — یا ≤ atrMult×ATR (مقیاسِ خودِ نماد)
 *  • قیمت لحظه‌ای هم هنوز داخل بازه باشد
 */
export function evalConsolidation(alert: AlertRow, klines: Kline[], livePrice: number): ConsolidationHit | null {
  const tfH = tfHours(alert.tf);
  const minHours = alert.params.minHours ?? DEFAULTS.settings.consolid_hours;
  const rangePct = alert.params.rangePct ?? DEFAULTS.settings.consolid_pct;
  const n = Math.max(2, Math.ceil(minHours / tfH));

  const closed = closedCandles(klines);
  if (closed.length < n) return null;

  const window = closed.slice(-n);
  let low = Infinity;
  let high = -Infinity;
  for (const k of window) {
    if (k.low < low) low = k.low;
    if (k.high > high) high = k.high;
  }
  const mid = (low + high) / 2;
  if (mid <= 0) return null;
  const widthPct = ((high - low) / mid) * 100;

  // سقفِ مجازِ عرض: درصدِ ثابت، یا مضربِ ATR اگر حالتِ ATR خواسته شده (ATR14 — مقیاسِ خودِ نماد)
  let maxPct = rangePct;
  if (alert.params.atrMult != null) {
    const trs: number[] = [];
    for (let i = 1; i < closed.length; i++) {
      const prev = closed[i - 1]!;
      const k = closed[i]!;
      trs.push(Math.max(k.high - k.low, Math.abs(k.high - prev.close), Math.abs(k.low - prev.close)));
    }
    const look = trs.slice(-14);
    const atr = look.length ? look.reduce((a, b) => a + b, 0) / look.length : 0;
    if (atr <= 0) return null; // دادهٔ حجم/دامنهٔ معتبر نیست — جعبه تأیید نمی‌شود
    maxPct = ((alert.params.atrMult * atr) / mid) * 100;
  }

  if (widthPct > maxPct) return null;
  if (livePrice < low * (1 - 0.002) || livePrice > high * (1 + 0.002)) return null; // 0.2% لبه‌ی نرم

  return { low, high, widthPct, windowHours: Math.round(n * tfH * 10) / 10, price: livePrice };
}
