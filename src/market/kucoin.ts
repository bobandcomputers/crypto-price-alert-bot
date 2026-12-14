/**
 * منبع داده: KuCoin — قیمت/کندل‌ها/آمار ۲۴س (عمومی، بدون کلید، بدون محدودیت جغرافیایی)
 * نماد در پایگاه داده به شکل پایه ذخیره می‌شود (BTC) و جفت‌گیر USDT خودکار ساخته می‌شود (BTC-USDT).
 */
import { KV, type Env } from "../types.ts";
import { DEFAULTS, tfHours } from "../defaults.ts";
import { cacheGet, cachePut } from "../db.ts";

const BASE = "https://api.kucoin.com";

const fetcher = (globalThis as { fetch: typeof fetch }).fetch;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** fetch با retry برای 429/خطاهای گذرای سرور (egress مشترکِ Workers گاهی داغ می‌شود) */
async function jfetch<T>(url: string, timeoutMs = 12_000): Promise<T> {
  let lastErr: unknown;
  const delays = [0, 600, 1800]; // سه تلاش با فاصله‌ی بیشتر — زیر 429، تلاشِ پشت‌سرهم فقط فشار را بیشتر می‌کند
  for (const delay of delays) {
    await sleep(delay);
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetcher(url, { signal: controller.signal });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const err = new Error(`KuCoin HTTP ${res.status}: ${body.slice(0, 200)}`);
        if (res.status === 429 || res.status >= 500) {
          lastErr = err;
          continue; // خطای گذرا — دوباره تلاش
        }
        throw err;
      }
      const json = (await res.json()) as { code: string; data: unknown };
      if (json.code !== "200000") {
        const err = new Error(`KuCoin code ${json.code}`);
        if (json.code === "429000") {
          lastErr = err;
          continue; // گذرا
        }
        throw err;
      }
      return json.data as T;
    } catch (err) {
      if (err instanceof Error && (err.message.startsWith("KuCoin HTTP 4") || err.message.startsWith("KuCoin code"))) throw err;
      lastErr = err; // timeout/دیسکانکت — گذرا
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

// ---------- نمادها ----------

/** «BTC» یا «BTCUSDT» یا «btc/usdt» → پایه‌ی «BTC» */
export function normalizeBase(input: string): string {
  let s = input.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.startsWith("$")) s = s.slice(1);
  if (s.startsWith("#")) s = s.slice(1);
  if (s.endsWith("USDT")) s = s.slice(0, -4);
  if (s.endsWith("USD")) s = s.slice(0, -3);
  return s;
}

export function pairOf(base: string): string {
  return `${base}-USDT`;
}

/** اعتبارسنجی نماد — خروجی: پایه‌ی معتبر مثل «BTC» (بدون درخواستِ اضافه از نقشه‌ی تیکرها) */
export async function resolveSymbol(env: Env, input: string): Promise<string | null> {
  const base = normalizeBase(input);
  if (base.length < 2 || base.length > 12) return null;
  const ok = await cacheGet<string>(env, KV.symbolOk(base));
  if (ok) return base;
  try {
    const rec = await allTickersMap(env);
    const row = rec[base];
    if (row && Number(row.last) > 0) {
      await cachePut(env, KV.symbolOk(base), "1", DEFAULTS.ttl.symbol);
      return base;
    }
    return null;
  } catch (err) {
    // نقشه در دسترس نبود — افتخار به level1 تک‌نماد
    try {
      const l1 = await jfetch<{ price: string }>(`${BASE}/api/v1/market/orderbook/level1?symbol=${pairOf(base)}`);
      if (l1 && Number(l1.price) > 0) {
        await cachePut(env, KV.symbolOk(base), "1", DEFAULTS.ttl.symbol);
        return base;
      }
      return null;
    } catch (err2) {
      console.error(`resolveSymbol failed for ${base}:`, err2 instanceof Error ? err2.message : err2);
      return null;
    }
  }
}

// ---------- قیمت‌ها ----------

interface KuTicker {
  symbol: string; // "BTC-USDT"
  last: string;
  changeRate?: string; // نسبت؛ 0.0203 = +2.03%
  changePrice?: string;
  high?: string;
  low?: string;
  volValue?: string; // حجم به دلار
}

const ALL_KEY = "mk:allTickers";
const ALL_STALE_KEY = "mk:allTickers:stale"; // نسخه‌ی کهنه — پشتیبانِ طوفانِ 429 (۱۵ دقیقه عمر)

/**
 * همه‌ی تیکرها با «یک» درخواست — زیر فشار 429ِ IP مشترکِ egress،
 * به‌جای N فراخوانی جداگانه هر دقیقه فقط یک fetch در کل بات انجام می‌شود.
 * اگر fetch خورده به 429، از نسخه‌ی کهنه (تا ۱۵ دقیقه) استفاده می‌کنیم
 * تا اسکنِ هشدارها هرگز کلاً نمی‌میرد.
 */
async function allTickersMap(env: Env): Promise<Record<string, KuTicker>> {
  const cached = await cacheGet<Record<string, KuTicker>>(env, ALL_KEY);
  if (cached && Object.keys(cached).length > 0) return cached;

  try {
    const t = await jfetch<{ time: string; ticker: KuTicker[] }>(`${BASE}/api/v1/market/allTickers`);
    const rec: Record<string, KuTicker> = {};
    for (const row of t.ticker ?? []) {
      if (!row.symbol.endsWith("-USDT")) continue;
      const base = row.symbol.slice(0, -5); // "BTC-USDT" → "BTC"
      rec[base] = row;
    }
    if (Object.keys(rec).length === 0) throw new Error("allTickers empty");
    await cachePut(env, ALL_KEY, rec, DEFAULTS.ttl.ticker);
    await cachePut(env, ALL_STALE_KEY, rec, 900);
    return rec;
  } catch (err) {
    const stale = await cacheGet<Record<string, KuTicker>>(env, ALL_STALE_KEY);
    if (stale && Object.keys(stale).length > 0) {
      console.error("allTickers failed — using stale cache (up to 15min):", err instanceof Error ? err.message : err);
      return stale;
    }
    throw err;
  }
}

async function tickerFromMap(env: Env, base: string): Promise<number | null> {
  try {
    const rec = await allTickersMap(env);
    const row = rec[base];
    const p = Number(row?.last);
    return Number.isFinite(p) && p > 0 ? p : null;
  } catch (err) {
    console.error("allTickers failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function tickerPrice(env: Env, base: string): Promise<number> {
  const fromMap = await tickerFromMap(env, base);
  if (fromMap != null) return fromMap;
  // fallback تک‌نماد (level1)
  const l1 = await jfetch<{ price: string }>(`${BASE}/api/v1/market/orderbook/level1?symbol=${pairOf(base)}`);
  const price = Number(l1.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error("bad price");
  return price;
}

export interface Stats24 {
  priceChangePercent: number; // 2.45 = +2.45%
  highPrice: number;
  lowPrice: number;
  quoteVolume: number;
}

export async function stats24h(env: Env, base: string): Promise<Stats24> {
  try {
    const rec = await allTickersMap(env);
    const row = rec[base];
    if (row?.last) {
      return {
        priceChangePercent: Number(row.changeRate ?? 0) * 100,
        highPrice: Number(row.high ?? row.last),
        lowPrice: Number(row.low ?? row.last),
        quoteVolume: Number(row.volValue ?? 0),
      };
    }
  } catch {
    /* fallback زیر */
  }
  const r = await jfetch<{
    changeRate: string;
    high: string;
    low: string;
    volValue: string;
  }>(`${BASE}/api/v1/market/stats?symbol=${pairOf(base)}`);
  return {
    priceChangePercent: Number(r.changeRate) * 100,
    highPrice: Number(r.high),
    lowPrice: Number(r.low),
    quoteVolume: Number(r.volValue),
  };
}

// ---------- کندل‌ها ----------

export interface Kline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  closeTime: number;
  volume: number;
}

/** تایم‌فریم ما → نوع کندل KuCoin */
const KU_TF: Record<string, string> = {
  "5m": "5min",
  "15m": "15min",
  "30m": "30min",
  "1h": "1hour",
  "2h": "2hour",
  "4h": "4hour",
  "6h": "6hour",
  "8h": "8hour",
  "12h": "12hour",
  "1d": "1day",
  "1w": "1week",
};

type RawCandle = [string, string, string, string, string, string, string]; // [time, open, close, high, low, vol, quoteVol]

const KLINES_STALE_SUFFIX = ":stale"; // نسخه‌ی کهنه‌ی کندل‌ها — پشتیبانِ طوفانِ 429 (همان TTL اصلی + ۱۵ دقیقه)

export async function klines(env: Env, base: string, interval: string, limit: number): Promise<Kline[]> {
  const key = KV.klines(base, interval, limit);
  const staleKey = key + KLINES_STALE_SUFFIX;
  const cached = await cacheGet<Kline[]>(env, key);
  if (cached?.length) return cached;

  const type = KU_TF[interval];
  if (!type) throw new Error(`unsupported interval ${interval}`);
  const tfMs = tfHours(interval) * 3_600_000;
  const startAt = Math.floor((Date.now() - limit * tfMs) / 1000);

  // TTL بر اساس تایم‌فریم — کندل‌های بلندتر زود کهنه نمی‌شوند؛
  // کاهشِ شدیدِ فشار بر KuCoin (طوفانِ 429) بدونِ افتِ حساسیتِ 1m/15m
  const TTL_BY_TF: Record<string, number> = {
    "15m": 120, "30m": 150, "1h": 300, "2h": 420, "4h": 600,
    "6h": 900, "8h": 600, "12h": 1200, "1d": 1800, "1w": 3600,
  };
  const ttl = Math.max(DEFAULTS.ttl.klines, TTL_BY_TF[interval] ?? 0);

  let rows: RawCandle[];
  try {
    rows = await jfetch<RawCandle[]>(
      `${BASE}/api/v1/market/candles?type=${type}&symbol=${pairOf(base)}&startAt=${startAt}`
    );
  } catch (err) {
    const stale = await cacheGet<Kline[]>(env, staleKey);
    if (stale?.length) {
      console.error(
        `klines fetch failed for ${base} ${interval} — using stale cache:`,
        err instanceof Error ? err.message : err
      );
      return stale;
    }
    throw err;
  }
  // پاسخ برعکس (بدون قدیمی‌ترین تا جدیدترین از این‌جا) — مرتب‌سازی صعودی می‌کنیم
  const ks = rows
    .slice()
    .reverse()
    .map((r) => {
      const openTime = Number(r[0]) * 1000;
      return {
        openTime,
        open: Number(r[1]),
        close: Number(r[2]),
        high: Number(r[3]),
        low: Number(r[4]),
        closeTime: openTime + tfMs - 1,
        volume: Number(r[5]),
      };
    });
  if (ks.length === 0) throw new Error("empty klines");
  // آخرین فرستاده‌شده ممکن است کندلِ «در حال شکل‌گیری» باشد؛ برای بسته‌شدن، جداگانه فیلتر می‌کنیم.
  await cachePut(env, key, ks, ttl);
  await cachePut(env, staleKey, ks, ttl + 900);
  return ks;
}

/** کندل‌هایی که کاملاً بسته شده‌اند (آخرین کندل زنده‌ی KuCoin حذف می‌شود) */
export function closedCandles(ks: Kline[]): Kline[] {
  return ks.length > 0 && ks[ks.length - 1].closeTime > Date.now() ? ks.slice(0, -1) : ks;
}
