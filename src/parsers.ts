import { isTf, USER_TIMEFRAMES } from "./defaults.ts";

/** تبدیل ارقام فارسی/عربی به لاتین */
export function lat(s: string): string {
  return s
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

export function splitArgs(text: string | undefined): string[] {
  if (!text) return [];
  return lat(text)
    .split(/\s+/)
    .filter(Boolean);
}

export type Direction = "above" | "below" | "inside" | "outside";

const DIR_ALIASES: Record<string, Direction> = {
  ">": "above",
  "+": "above",
  above: "above",
  آbove: "above",
  بالای: "above",
  بالا: "above",
  "<": "below",
  "-": "below",
  below: "below",
  زیر: "below",
  پایین: "below",
  داخل: "inside",
  within: "inside",
  خارج: "outside",
  خارج_شدن: "outside",
  exit: "outside",
};

export function parseDirection(tok: string | undefined): Direction | null {
  if (!tok) return null;
  const t = tok.toLowerCase();
  return DIR_ALIASES[t] ?? null;
}

export interface ParsedTarget {
  kind: "abs" | "pct" | "range";
  v1: number;
  v2?: number;
}

export function parseTarget(tok: string): ParsedTarget | null {
  const t = tok.trim();

  // بازه: 60000-64000 یا 60k-64k
  if (t.includes("-") && !t.startsWith("<")) {
    const m = t.match(/^([\d.]+)(k|m)?\s*-\s*([\d.]+)(k|m)?$/);
    if (!m) return null;
    const a = applySuffix(m[1], m[2]);
    const b = applySuffix(m[3], m[4]);
    if (a == null || b == null) return null;
    return { kind: "range", v1: Math.min(a, b), v2: Math.max(a, b) };
  }

  // درصد: 5% یا 5.5% یا +2% یا -3%
  if (t.endsWith("%")) {
    const num = Number(t.slice(0, -1));
    if (!Number.isFinite(num) || num <= 0) return null;
    return { kind: "pct", v1: num };
  }

  const m = t.match(/^([\d.]+)(k|m)?$/);
  if (m) {
    const v = applySuffix(m[1], m[2]);
    if (v != null) return { kind: "abs", v1: v };
  }
  return null;
}

function applySuffix(num: string, suffix?: string): number | null {
  const v = Number(num);
  if (!Number.isFinite(v)) return null;
  if (suffix === "k") return v * 1_000;
  if (suffix === "m") return v * 1_000_000;
  return v;
}

export const WATCHLIST_WORDS = ["watchlist", "list", "wl", "letters", "واچ", "واچ‌لیست", "لیست"];

export function isWatchlistToken(tok: string): boolean {
  return WATCHLIST_WORDS.includes(tok.toLowerCase()) || WATCHLIST_WORDS.includes(tok);
}

export { isTf, USER_TIMEFRAMES };

/** پارس‌کردن ما مانند زیر در /ma: ema200 | ema 200 */
export function parseMaTypePeriod(tokens: string[]): { type: "ema" | "sma"; period: number; consumed: number } | null {
  const joined = tokens.join(" ");
  // «ema»، «ema 100»، «ema100»، «EMA(100)»، «sma (100)» — همه مجاز
  const m = joined.match(/^(ema|sma)(?:\s*\(\s*(\d{1,4})\s*\)|\s*(\d{1,4}))?/i);
  if (!m) return null;
  const type = m[1].toLowerCase() as "ema" | "sma";
  const rawPeriod = m[2] ?? m[3];
  let period = rawPeriod ? Number(rawPeriod) : 0;
  let consumed = 1;
  if (!period && tokens.length > 1 && /^\d{1,4}$/.test(lat(tokens[1]))) {
    period = Number(lat(tokens[1]));
    consumed = 2;
  }
  if (!period || period < 2 || period > 400) return null;
  return { type, period, consumed };
}
