import { Api } from "grammy";
import type { Env } from "./types.ts";
import { activeAlertsAll, claimAlertFire, type AlertRow } from "./db.ts";
import { tickerPrice, klines, closedCandles } from "./market/kucoin.ts";
import { evalPriceAlert } from "./detectors/price.ts";
import { evalMaAlert, evalMaBreakoutVolume, evalMaTouch } from "./detectors/ma.ts";
import { evalConsolidation } from "./detectors/consolidation.ts";
import { dispatchAlert } from "./alerts/dispatch.ts";
import { dailySma200Bias } from "./market/bias.ts";
import { loadNotifyPrefs, typeAllows } from "./notify.ts";
import { DEFAULTS } from "./defaults.ts";

/**
 * موتور کرون — هر ۶۰ ثانیه یک‌بار:
 *  ۱) همه‌ی هشدارهای فعالِ همه‌ی کاربران را می‌خواند.
 *  ۲) برای هر نمادِ یکتا فقط یک‌بار از KuCoin داده می‌گیرد (کش KV هم هست).
 *  ۳) هشدار برخورد کرد: اتمیک status='fired' می‌گیرد و سپس نوتیفیکیشن می‌فرستد
 *     تا با کرون‌های هم‌زمان/تکراری دوباره اعلام نشود.
 */
export async function runScan(env: Env): Promise<ScanSummary> {
  const summary: ScanSummary = { checked: 0, fired: [], errors: [], symbols: [] };
  const alerts = await activeAlertsAll(env);
  if (alerts.length === 0) return summary;
  summary.checked = alerts.length;

  const api = new Api(env.BOT_TOKEN);
  const perSymbol = groupBy(alerts, (a) => `${a.symbol}`);

  // ‼️ perSymbol از نوع Map است — پیمایش با Object.entries همیشه خالی می‌ماند
  for (const [symbol, list] of perSymbol.entries()) {
    try {
      const r = await scanSymbol(env, api, symbol, list);
      summary.symbols.push({ symbol, price: r.price, evaluated: list.length, fired: r.fired.length });
      summary.fired.push(...r.fired);
      summary.errors.push(...r.errors);
    } catch (err) {
      const msg = err instanceof Error ? err.message : err;
      console.error(`scan failed for ${symbol}:`, msg);
      summary.errors.push(`${symbol}: ${msg}`);
    }
  }
  return summary;
}

export interface ScanSummary {
  /** تعداد هشدارهای فعال خوانده‌شده */
  checked: number;
  /** هشدارهای همین دور اعلان‌شده */
  fired: Array<{ id: number; symbol: string; type: string }>;
  /** خطاهای این دور برای عیب‌یابی */
  errors: string[];
  /** خلاصه‌ی هر نماد */
  symbols: Array<{ symbol: string; price: number; evaluated: number; fired: number }>;
}

function groupBy<T>(arr: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const item of arr) {
    const k = key(item);
    const cur = m.get(k);
    if (cur) cur.push(item);
    else m.set(k, [item]);
  }
  return m;
}

async function scanSymbol(
  env: Env,
  api: Api,
  symbol: string,
  alerts: AlertRow[]
): Promise<{ price: number; fired: Array<{ id: number; symbol: string; type: string }>; errors: string[] }> {
  const result = { price: 0, fired: [] as Array<{ id: number; symbol: string; type: string }>, errors: [] as string[] };

  // دروازهٔ «کنترل هشدارها» — نوعِ خاموش برای این کاربر اصلاً فایر نمی‌گیرد و فعال می‌ماند
  const allowed: AlertRow[] = [];
  for (const a of alerts) {
    try {
      if (typeAllows(await loadNotifyPrefs(env, a.tg_id), a.type, a.params.mode)) allowed.push(a);
    } catch (err) {
      console.error(`notify prefs failed for ${a.tg_id}:`, err instanceof Error ? err.message : err);
      allowed.push(a); // خطا نباید هشدار را بی‌صدا کند
    }
  }
  if (allowed.length === 0) return result;

  const needsKlines = allowed.some((a) => a.type !== "price");

  // قیمت لحظه‌ای (برای همه‌ی انواع لازم است)
  try {
    result.price = await tickerPrice(env, symbol);
  } catch (err) {
    // دست‌نخورده از «بی‌صدا»: علتِ نفشیدنِ هشدارها در لاگ باید دیده شود
    const msg = err instanceof Error ? err.message : err;
    console.error(`tickerPrice failed for ${symbol}:`, msg);
    result.errors.push(`ticker ${symbol}: ${msg}`);
    return result;
  }
  const price = result.price;

  if (!needsKlines) {
    for (const a of allowed) {
      const hit = a.type === "price" ? evalPriceAlert(a, price) : null;
      if (hit && (await claimAlertFire(env, a.id))) {
        result.fired.push({ id: a.id, symbol, type: a.type });
        await safeNotify(env, api, a, { price });
      }
    }
    return result;
  }

  // برای هر (نماد، تایم‌فریم، limit یکتا) فقط یک fetch
  const klKeys = new Map<string, Awaited<ReturnType<typeof klines>>>();
  for (const a of allowed.filter((x) => x.type !== "price")) {
    const limit = klinesLimitFor(a);
    const key = `${a.tf}:${limit}`;
    if (!klKeys.has(key)) {
      try {
        klKeys.set(key, await klines(env, symbol, a.tf, limit));
      } catch (err) {
        console.error(`klines failed ${symbol} ${a.tf}:`, err instanceof Error ? err.message : err);
      }
    }
  }

  for (const a of allowed) {
    if (a.type === "ma") {
      const ks = klKeys.get(`${a.tf}:${klinesLimitFor(a)}`);
      if (!ks) continue;
      if (a.params.mode === "cross_volume") {
        const hit = evalMaBreakoutVolume(a, ks);
        if (hit && (await claimAlertFire(env, a.id))) {
          result.fired.push({ id: a.id, symbol, type: a.type });
          const bias = await dailySma200Bias(env, symbol, hit.closePrice).catch(() => null);
          await safeNotify(env, api, a, {
            price,
            closePrice: hit.closePrice,
            maValue: hit.maValue,
            closeTime: hit.closeTime,
            volRatio: hit.volRatio,
            bias,
          });
        }
        continue;
      }
      const isTouch = a.params.mode === "touch";
      const hit = isTouch ? evalMaTouch(a, ks) : evalMaAlert(a, ks);
      if (hit && (await claimAlertFire(env, a.id))) {
        result.fired.push({ id: a.id, symbol, type: a.type });
        await safeNotify(env, api, a, { price, closePrice: hit.closePrice, maValue: hit.maValue, closeTime: hit.closeTime });
      }
    } else if (a.type === "consolidation") {
      const ks = klKeys.get(`${a.tf}:${klinesLimitFor(a)}`);
      if (!ks) continue;
      const recent = ks; // arange closed inside detector
      const hit = evalConsolidation(a, recent, price);
      if (hit && (await claimAlertFire(env, a.id))) {
        result.fired.push({ id: a.id, symbol, type: a.type });
        await safeNotify(env, api, a, {
          price,
          low: hit.low,
          high: hit.high,
          widthPct: hit.widthPct,
        });
      }
    } else {
      const hit = evalPriceAlert(a, price);
      if (hit && (await claimAlertFire(env, a.id))) {
        result.fired.push({ id: a.id, symbol, type: a.type });
        await safeNotify(env, api, a, { price });
      }
    }
  }
  return result;
}

/** حداقل تعداد کندل لازم برای هر نوع هشدار */
export function klinesLimitFor(a: AlertRow): number {
  if (a.type === "ma") {
    return Math.max((a.params.maPeriod ?? 200) + (a.params.confirm ?? 1) + 4, (a.params.volWindow ?? 20) + 5, 210);
  }
  if (a.type === "consolidation") {
    const hours = a.params.minHours ?? DEFAULTS.settings.consolid_hours;
    const per = { "15m": 0.25, "30m": 0.5, "1h": 1, "2h": 2, "3h": 3, "4h": 4, "6h": 6, "8h": 8, "12h": 12, "1d": 24, "1w": 168 } as Record<string, number>;
    const tfH = per[a.tf] ?? 4;
    // حالتِ ATR برای میانگین‌گیریِ ATR14 به کندلِ بیشتری نیاز دارد
    return Math.max(Math.ceil(hours / tfH) + 4, a.params.atrMult != null ? 18 : 2);
  }
  return 2;
}

async function safeNotify(env: Env, api: Api, alert: AlertRow, data: Parameters<typeof dispatchAlert>[3]): Promise<void> {
  try {
    await dispatchAlert(env, api, alert, data);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("403") || msg.includes("403: Forbidden") || msg.includes("chat not found")) {
      // کاربر بات را بلاک کرده؛ هشدار را کنسل کن
      console.warn(`alert ${alert.id}: user blocked, canceling`);
    }
    console.error(`notify failed for alert ${alert.id}:`, msg);
  }
}
