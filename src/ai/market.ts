import { cacheCooldown, cacheGet, cachePut } from "../db.ts";
import { ema, sma } from "../indicators/ma.ts";
import type { Kline } from "../market/kucoin.ts";
import type { Env } from "../types.ts";
import { atr, pocOf, rsi, sig6, swings } from "./data.ts";

export const MINUTE = 60_000;
export const FIVE = 5 * MINUTE;
export const QUARTER = 3 * FIVE;
const HOUR = 4 * QUARTER;
const DAY = 24 * HOUR;
const MAX_INLINE_WAIT = 10_000;
const FLOW_REFRESH_DELAY = 5_000;
const TAPE_PATH = "rubik/stat/taker-volume-contract";

class RateLimit extends Error {
  readonly delay: number;

  constructor(message: string, retryAfter: string | null) {
    const value = retryAfter?.trim() ?? "";
    const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
    const delay = Number.isSafeInteger(ms) && ms > 0 ? ms : 4_000 + Math.floor(Math.random() * 2_000);
    super(`${message}, retry in ${delay}ms`);
    this.delay = delay;
  }
}

async function request<T>(host: string, symbol: string, path: string, query: string) {
  const url = `https://${host}/api/v5/${path}?instId=${encodeURIComponent(symbol)}-USDT-SWAP${query}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(7_000) });
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 429) throw new RateLimit(`${host}/${path} HTTP 429`, res.headers.get("Retry-After"));
    throw new Error(`${host}/${path} HTTP ${res.status}`);
  }
  const { code, data } = await res.json() as { code: string; data: T[] };
  if (code === "50011") throw new RateLimit(`${host}/${path} OKX ${code}`, res.headers.get("Retry-After"));
  if (code !== "0" || !Array.isArray(data) || !data.length) throw new Error(`${host}/${path} OKX ${code}`);
  return { host, data, wait: 0 };
}

async function okx<T>(env: Env | undefined, symbol: string, path: string, query = "", fallback = { path, query }, retryUntil = 0) {
  const key = `okx:retry:${path}`;
  const primary = { host: "openapi.okx.com", path, query };
  const secondary = { host: "www.okx.com", ...fallback };
  let wait = 0;
  const failures: string[] = [];
  for (const attempt of [primary, secondary, primary]) {
    const until = env && await cacheGet<number>(env, key);
    if (until && until > Date.now()) throw new Error(`${path} rate limited until ${until}`);
    if (failures.length === 2 && Date.now() >= retryUntil) break;
    try {
      const result = await request<T>(attempt.host, symbol, attempt.path, attempt.query);
      return { ...result, wait };
    } catch (e) {
      failures.push(String(e));
      if (!(e instanceof RateLimit)) {
        if (failures.length === 1) continue;
        break;
      }
      // After two rate limits the next cron may be too late for a prepared entry.
      const extra = failures.length === 2 && wait > 0 && Date.now() + e.delay < retryUntil;
      if (e.delay > MAX_INLINE_WAIT || (failures.length > 1 && !extra)) {
        if (env) await cacheCooldown(env, key, Date.now() + e.delay);
        break;
      }
      await new Promise(resolve => setTimeout(resolve, e.delay));
      wait += e.delay;
    }
  }
  throw new Error(failures.join(", "));
}

const PERIODS = { "1m": MINUTE, "5m": FIVE, "1H": HOUR, "1Dutc": DAY };

// `at` is the exclusive end of the last expected bar. A previous snapshot is never a substitute.
async function bars(env: Env | undefined, symbol: string, interval: keyof typeof PERIODS, count: number, at: number, retryUntil?: number) {
  const step = PERIODS[interval];
  const end = Math.floor(at / step) * step;
  const extra = Math.max(0, Math.floor((Date.now() - at) / step));
  const response = await okx<string[]>(env, symbol, "market/candles",
    `&bar=${interval}&limit=${Math.min(300, count + 1 + extra)}`,
    { path: "market/history-candles", query: `&bar=${interval}&after=${end}&limit=${count}` }, retryUntil
  ).catch(e => { throw new Error(`${interval} ${e.message}`); });
  const closed = response.data.filter(row => row[8] === "1" && +row[0] + step <= end).slice(0, count).reverse();
  if (closed.length !== count) throw new Error(`insufficient ${interval} history`);
  const series = closed.map(([ts, o, h, l, c, v], i) => {
    const openTime = +ts;
    if (openTime !== end - (count - i) * step) throw new Error(`missing ${interval} close`);
    const [open, high, low, close, volume] = [o, h, l, c, v].map(Number);
    if (![open, high, low, close, volume].every(Number.isFinite) || low <= 0 || volume < 0 ||
        low > Math.min(open, close) || high < Math.max(open, close)) throw new Error(`bad ${interval} bar`);
    return { openTime, open, high, low, close, volume, closeTime: openTime + step - 1 };
  });
  return { host: response.host, series, wait: response.wait };
}

// Group contiguous confirmed candles so 5m/15m and 1h/4h always describe the same feed.
function aggregate(series: Kline[], size: number, period: number): Kline[] {
  const result: Kline[] = [];
  for (let i = 0; i + size <= series.length; i++) {
    const first = series[i];
    if (first.openTime % period) continue;
    const group = series.slice(i, i + size);
    const last = group[size - 1];
    result.push({
      ...first, high: Math.max(...group.map(k => k.high)), low: Math.min(...group.map(k => k.low)),
      close: last.close, closeTime: last.closeTime, volume: group.reduce((sum, k) => sum + k.volume, 0),
    });
  }
  return result;
}

export interface Market {
  five: Kline[];
  fifteen: Kline[];
  flow: Map<number, number>;
  feed: { candles: string; tape: string | null; candles_cached?: boolean; candle_wait_ms?: number; tape_wait_ms?: number };
  flowError?: string;
}

async function fiveMinuteBars(env: Env | undefined, symbol: string, at: number, count: number, retryUntil?: number) {
  const key = `okx:swap:${symbol}:5m`;
  const saved = env && await cacheGet<Awaited<ReturnType<typeof bars>>>(env, key);
  if (saved?.series?.length === count && saved.series.every((k, i) =>
    k.openTime === at - (count - i) * FIVE && k.closeTime === k.openTime + FIVE - 1)) {
    return { ...saved, cached: true };
  }
  const fresh = await bars(env, symbol, "5m", count, at, retryUntil);
  if (env) await cachePut(env, key, fresh, FIVE / 1000);
  return { ...fresh, cached: false };
}

function takerDelta(bar: Kline, sells: number, buys: number) {
  // OKX can still be publishing the final trades for the just-closed interval.
  if (!bar.volume || !(sells >= 0 && buys >= 0) || Math.abs(sells + buys - bar.volume) > bar.volume * 0.01) return;
  return buys - sells;
}

export async function loadMarket(symbol: string, at: number, review: boolean, env?: Env, retryUntil?: number): Promise<Market> {
  let flowError: string | undefined;
  const [{ series: five, host: candles, wait, cached }, tape] = await Promise.all([
    fiveMinuteBars(env, symbol, at, review ? 288 : 72, retryUntil),
    okx<string[]>(env, symbol, TAPE_PATH, "&period=5m&limit=24", undefined, retryUntil).catch(e => {
      flowError = e instanceof Error ? e.message : "taker volume unavailable";
      return null;
    }),
  ]);
  const flow = new Map<number, number>();
  for (const [time, sells, buys] of tape?.data ?? []) {
    const bar = five.find(k => k.openTime === +time);
    const delta = bar && takerDelta(bar, +sells, +buys);
    if (delta !== undefined) flow.set(+time, delta);
  }
  const missing = five.slice(-18).filter(k => !flow.has(k.openTime));
  if (missing.length && !flowError) {
    flowError = `incomplete taker volume for ${missing.length} of 18 bars, first at ${new Date(missing[0].openTime).toISOString()}`;
  }
  const feed: Market["feed"] = { candles, tape: tape?.host ?? null };
  if (cached) feed.candles_cached = true;
  else if (wait) feed.candle_wait_ms = wait;
  if (tape?.wait) feed.tape_wait_ms = tape.wait;
  return { five, fifteen: aggregate(five, 3, QUARTER), flow, flowError, feed };
}

export async function refreshLastFlow(env: Env, symbol: string, market: Market, deadline: number): Promise<boolean> {
  const { five, flow, feed } = market;
  const last = five.at(-1)!;
  if (!feed.tape || flow.has(last.openTime) || five.slice(-18, -1).some(k => !flow.has(k.openTime)) ||
      Date.now() + FLOW_REFRESH_DELAY >= deadline) return false;
  await new Promise(resolve => setTimeout(resolve, FLOW_REFRESH_DELAY));
  if (Date.now() >= deadline) return false;
  try {
    const tape = await okx<string[]>(env, symbol, TAPE_PATH, "&period=5m&limit=2");
    const row = tape.data.find(([ts]) => +ts === last.openTime);
    const delta = row && takerDelta(last, +row[1], +row[2]);
    if (delta === undefined) return false;
    flow.set(last.openTime, delta);
    feed.tape = tape.host;
    feed.tape_wait_ms = (feed.tape_wait_ms ?? 0) + FLOW_REFRESH_DELAY + tape.wait;
    delete market.flowError;
    return true;
  } catch (e) {
    market.flowError = e instanceof Error ? e.message : "taker volume unavailable";
    return false;
  }
}

export function netFlow(m: Market, count: number): number | null {
  let sum = 0;
  for (const k of m.five.slice(-count)) {
    const delta = m.flow.get(k.openTime);
    if (delta === undefined) return null;
    sum += delta;
  }
  return sum;
}

export function volumeRatio(bars: Kline[]): number {
  const before = bars.slice(-21, -1);
  const sum = before.reduce((acc, k) => acc + k.volume, 0);
  return before.length === 20 && sum > 0 ? bars.at(-1)!.volume * 20 / sum : 0;
}

export function volatility(bars: Kline[]): number {
  return atr(bars.map(k => k.high), bars.map(k => k.low), bars.map(k => k.close)) ?? 0;
}

export interface Regime {
  dailySma200: number;
  h4Ema9: number;
  h4Close: number;
}

async function higherBars(env: Env | undefined, symbol: string, interval: "1H" | "1Dutc", count: number, at: number) {
  const step = PERIODS[interval];
  const end = Math.floor(at / step) * step;
  const key = `okx:swap:${symbol}:${interval}`;
  const cached = env && await cacheGet<Kline[]>(env, key);
  if (cached?.length === count && cached[count - 1].closeTime === end - 1) return cached;
  const { series: fresh } = await bars(env, symbol, interval, count, at);
  if (env) await cachePut(env, key, fresh, step / 1000);
  return fresh;
}

export async function higherFrames(symbol: string, at: number, env?: Env) {
  const [hourly, daily] = await Promise.all([
    higherBars(env, symbol, "1H", 244, at), higherBars(env, symbol, "1Dutc", 200, at),
  ]);
  const four = aggregate(hourly, 4, HOUR * 4);
  const regime: Regime = {
    dailySma200: sma(daily.map(k => k.close), 200).at(-1)!,
    h4Ema9: ema(four.map(k => k.close), 9).at(-1)!,
    h4Close: four.at(-1)!.close,
  };
  return { hourly, four, regime };
}

function summary(ks: Kline[], n: number) {
  const closes = ks.map(k => k.close);
  return {
    ema9: sig6(ema(closes, 9).at(-1)!), ema21: sig6(ema(closes, 21).at(-1)!),
    rsi14: rsi(closes), swings: swings(ks), volume_ratio: sig6(volumeRatio(ks)),
    ohlcv: ks.slice(-n).map(k => [k.open, k.high, k.low, k.close, sig6(k.volume)]),
  };
}

export async function snapshot(symbol: string, at: number, market: Market, higher: Awaited<ReturnType<typeof higherFrames>>, env?: Env) {
  const minutes = await bars(env, symbol, "1m", 8, at).then(r => r.series).catch(() => []);
  const { five, fifteen } = market;
  const delta = netFlow(market, 3);
  const vol = fifteen.at(-1)!.volume;
  return {
    instrument: `${symbol}-USDT-SWAP`, closed_utc: new Date(at).toISOString(),
    ...higher.regime, atr15: sig6(volatility(fifteen)), poc24h_estimate: pocOf(fifteen),
    range24h: [Math.min(...fifteen.map(k => k.low)), Math.max(...fifteen.map(k => k.high))],
    m1_closes: minutes.map(k => k.close), m5: summary(five, 6), m15: summary(fifteen, 12),
    h1: summary(higher.hourly, 4), h4: summary(higher.four, 3),
    taker_buy_ratio15: delta !== null && vol > 0 ? sig6((vol + delta) / (2 * vol)) : null,
    cvd_change_90m: netFlow(market, 18), delta_5m: five.slice(-6).map(k => market.flow.get(k.openTime) ?? null),
  };
}

export async function quote(symbol: string, direction: "long" | "short", at: number, env?: Env): Promise<number> {
  const { data: [row] } = await okx<{ ts: string; askPx: string; bidPx: string }>(env, symbol, "market/ticker");
  const bid = +row.bidPx, ask = +row.askPx;
  if (!(+row.ts >= at && Math.abs(Date.now() - +row.ts) <= 30_000)) {
    throw new Error("stale quote");
  }
  if (!(bid > 0 && bid <= ask && Number.isFinite(ask))) throw new Error("invalid bid/ask");
  return direction === "long" ? ask : bid;
}
