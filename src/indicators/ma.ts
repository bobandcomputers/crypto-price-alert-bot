/** میانگین متحرک: SMA و EMA — آرایه‌ی هم‌طولِ ورودی با null در دوره‌ی گرم‌شدن */

export type MaSeries = (number | null)[];

export function sma(values: number[], period: number): MaSeries {
  const out: MaSeries = new Array(values.length).fill(null);
  if (period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values: number[], period: number): MaSeries {
  const out: MaSeries = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const k = 2 / (period + 1);
  let prev = 0;
  for (let i = 0; i < period; i++) prev += values[i];
  prev /= period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function ma(type: "ema" | "sma", values: number[], period: number): MaSeries {
  return type === "ema" ? ema(values, period) : sma(values, period);
}
