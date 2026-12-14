import type { AlertRow } from "../db.ts";
import type { Kline } from "../market/kucoin.ts";
import { closedCandles } from "../market/kucoin.ts";
import { tfHours } from "../defaults.ts";
import { ma } from "../indicators/ma.ts";

export interface MaHit {
  closePrice: number;
  maValue: number;
  closeTime: number;
}

/**
 * «عبور قیمت از MA و ماندگاری در آن برای کندل(ها)ی کامل»
 * شرط: آخرین `confirm` کندل بسته‌شده بسته‌شدنِ فوق/پایینِ MA، و کندلِ قبل از آن در سمت مقابل.
 * این یعنی کراس حتماً تازه افتاده و با بسته‌شدن کندل تأیید شده (نه فقط تیک لحظه‌ای).
 */
export function evalMaAlert(alert: AlertRow, klines: Kline[]): MaHit | null {
  const closed = closedCandles(klines);
  const period = alert.params.maPeriod ?? 200;
  if (closed.length < period + 2) return null; // هنوز داده کافی نیست

  const closes = closed.map((k) => k.close);
  const series = ma(alert.params.maType ?? "ema", closes, period);
  const confirm = Math.max(1, Math.floor(alert.params.confirm ?? 1));
  const L = closed.length;
  const wantAbove = alert.direction !== "below";

  // کندل‌های آخرِ بسته‌شده: از L-confirm تا L-1 باید بالای/پایین MA باشند
  for (let i = L - confirm; i <= L - 1; i++) {
    const v = series[i];
    if (v == null) return null;
    const above = closes[i] > v;
    if (above !== wantAbove) return null;
  }
  // کندلِ قبل از بازه باید در سمت مقابل بوده باشد (شرطِ کراس)
  const prevIdx = L - confirm - 1;
  const prevMa = series[prevIdx];
  if (prevMa == null) return null;
  const prevAbove = closes[prevIdx] > prevMa;
  if (prevAbove === wantAbove) return null;

  const last = closed[L - 1];
  return {
    closePrice: last.close,
    maValue: series[L - 1]!,
    closeTime: last.closeTime,
  };
}

export interface MaTouchHit {
  closePrice: number;
  maValue: number;
  closeTime: number;
}

/**
 * «تماسِ قیمت با MA» — کندلِ بسته‌شده‌ای که بازه‌ی [کمینه، بیشینه]‌اش خطِ MA را لمس کرده باشد.
 * جلوی اسپم: فقط شروعِ خوشه‌ی تماس خبر می‌دهد — کندلِ قبلش باید لمس نکرده باشد.
 * در روند، MAی صعودی مثلِ حمایتِ متحرک عمل می‌کند؛ این هشدار زنگِ «بررسیِ برگشت از آن» است.
 */
export function evalMaTouch(alert: AlertRow, klines: Kline[]): MaTouchHit | null {
  const closed = closedCandles(klines);
  const period = alert.params.maPeriod ?? 200;
  if (closed.length < period + 2) return null;

  const closes = closed.map((k) => k.close);
  const series = ma(alert.params.maType ?? "ema", closes, period);
  const L = closed.length;

  const touched = (i: number): boolean => {
    const v = series[i];
    if (v == null) return false;
    return closed[i].low <= v && v <= closed[i].high;
  };
  if (!touched(L - 1) || touched(L - 2)) return null;

  const last = closed[L - 1];
  return { closePrice: last.close, maValue: series[L - 1]!, closeTime: last.closeTime };
}

/**
 * «بریک‌اوتِ پرحجم از MA» — کراسِ تازه (هر دو جهت) + حجمِ کندلِ شکست
 * دست‌کم volMult برابرِ میانگینِ حجمِ volWindow کندلِ پیشین.
 * تأییدِ حجم جلوی کراس‌های بی‌جانِ وسطِ رِنج را می‌گیرد.
 */
export function evalMaBreakoutVolume(alert: AlertRow, klines: Kline[]): (MaHit & { volRatio: number }) | null {
  const closed = closedCandles(klines);
  const period = alert.params.maPeriod ?? 200;
  const volWindow = Math.max(5, Math.floor(alert.params.volWindow ?? 20));
  // عددِ کتاب (جایش شاه): شکست معتبر = حجم ≥ ۲ برابر میانگین
  const volMult = alert.params.volMult ?? 2;
  if (closed.length < Math.max(period + 2, volWindow + 2)) return null;

  const closes = closed.map((k) => k.close);
  const series = ma(alert.params.maType ?? "ema", closes, period);
  const L = closed.length;
  const lastMa = series[L - 1];
  const prevMa = series[L - 2];
  if (lastMa == null || prevMa == null) return null;
  // شرطِ کراسِ تازه: کندلِ آخر سمتِ مقابلِ کندلِ قبلش — جهت مهم نیست
  if (closes[L - 1] > lastMa === closes[L - 2] > prevMa) return null;

  const vols = closed.map((k) => k.volume ?? 0);
  const base = vols.slice(L - 1 - volWindow, L - 1);
  const avg = base.reduce((a, b) => a + b, 0) / volWindow;
  if (!(avg > 0)) return null;
  const volRatio = vols[L - 1] / avg;
  if (volRatio < volMult) return null;

  const last = closed[L - 1];
  return { closePrice: last.close, maValue: lastMa, closeTime: last.closeTime, volRatio: Math.round(volRatio * 10) / 10 };
}
