export function rsi(values: number[], period = 14): number | null {
  if (values.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  let ag = gain / period;
  let al = loss / period;
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    ag = (ag * (period - 1) + Math.max(d, 0)) / period;
    al = (al * (period - 1) + Math.max(-d, 0)) / period;
  }
  if (al === 0) return 100;
  return Math.round((100 - 100 / (1 + ag / al)) * 10) / 10;
}

export function atr(highs: number[], lows: number[], closes: number[], period = 14): number | null {
  const n = Math.min(highs.length, lows.length, closes.length);
  if (n < period + 1) return null;
  let sum = 0;
  for (let i = n - period; i < n; i++) {
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    sum += tr;
  }
  return sum / period;
}

/** POC تقریبی از پروفایلِ حجمِ کندل‌ها — نمودارِ ستونیِ ~۱٪ با برچسبِ وسطِ سبد */
export function pocOf(ks: Array<{ high: number; low: number; volume: number }>): number | null {
  if (ks.length < 10) return null;
  const lows = Math.min(...ks.map((k) => k.low));
  const highs = Math.max(...ks.map((k) => k.high));
  if (!(highs > lows) || !Number.isFinite(lows)) return null;
  const buckets = 24;
  const w = (highs - lows) / buckets;
  const bins = new Array(buckets).fill(0);
  for (const k of ks) {
    const lo = Math.max(0, Math.floor((k.low - lows) / w));
    const hi = Math.min(buckets - 1, Math.floor((k.high - lows) / w));
    const span = hi - lo + 1;
    for (let b = lo; b <= hi; b++) bins[b] += k.volume / span;
  }
  let best = 0;
  for (let b = 1; b < buckets; b++) if (bins[b] > bins[best]) best = b;
  return sig6(lows + (best + 0.5) * w);
}

/** قله/دره‌های چرخشیِ اخیر — ساختارِ قابلِ اشاره برای استاپ و هدف */
export function swings(ks: Array<{ high: number; low: number }>, strength = 2): { highs: number[]; lows: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = strength; i < ks.length - strength; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - strength; j <= i + strength; j++) {
      if (j === i) continue;
      if (ks[j].high >= ks[i].high) isHigh = false;
      if (ks[j].low <= ks[i].low) isLow = false;
    }
    if (isHigh) highs.push(ks[i].high);
    if (isLow) lows.push(ks[i].low);
  }
  return { highs: highs.slice(-4), lows: lows.slice(-4) };
}

export function sig6(v: number): number {
  return +v.toPrecision(6);
}
