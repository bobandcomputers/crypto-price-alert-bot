/** بایاسِ روندِ بلندمدت — اصلِ «تایم‌فریم بالاتر حاکم است» (کتاب‌ها): قیمت نسبت به SMA200 روزانه */
import type { Env } from "../types.ts";
import { klines } from "./kucoin.ts";
import { ma } from "../indicators/ma.ts";

export async function dailySma200Bias(env: Env, symbol: string, price: number): Promise<"up" | "down" | null> {
  try {
    const ks = await klines(env, symbol, "1d", 210);
    const series = ma("sma", ks.map((k) => k.close), 200);
    const v = series[series.length - 1];
    if (!v) return null;
    return price > v ? "up" : "down";
  } catch {
    return null; // بدونِ بایاس هم کاررسانی نباید متوقف شود
  }
}
