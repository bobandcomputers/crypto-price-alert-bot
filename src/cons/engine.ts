/**
 * موتورِ کانسولیدیشنِ خودکارِ واچ‌لیست — آینهٔ sr/engine.ts اما بسیار سبک‌تر:
 * هر تیکِ کرن (با دروازهٔ ۱۲۰ ثانیه) دو نمادِ بعدیِ واچ‌لیست به‌نوبت ارزیابی می‌شود؛
 * برای هر کاربرِ مشترکِ آن نماد با تنظیماتِ خودش (تایم‌فریم، عرض، مدت).
 * برخلافِ هشدارِ دستیِ یک‌بارمصرف، اینجا ماشینِ وضعیت داریم:
 *  • ورود به جعبهٔ باریک → یک اعلان
 *  • بریک‌اوت → فقط با کلوزِ کندل بیرونِ جعبه + حجمِ کندلِ شکست ≥ ۲× میانگینِ ۲۰ کندل (اصولِ کتاب‌ها)
 * دو رویدادِ پیاپی با cooldown از هم جدا می‌مانند تا با هر تیک پیام تکرار نشود.
 */
import { Api } from "grammy";
import type { Env } from "../types.ts";
import { allWatchlistSymbols, getSettings } from "../db.ts";
import { watchlistSubscribers } from "../sr/state.ts";
import { tickerPrice, klines, closedCandles, type Kline } from "../market/kucoin.ts";
import { evalConsolidation, type ConsolidationHit } from "../detectors/consolidation.ts";
import { tfHours } from "../defaults.ts";
import { rtlFix } from "../format.ts";
import { plainFromRich } from "../alerts/dispatch.ts";
import { richConsAutoEnter, richConsAutoBreak } from "../alerts/rich.ts";
import { loadNotifyPrefs } from "../notify.ts";
import { dailySma200Bias } from "../market/bias.ts";
import { consGateReady, consNextRound, getConsState, putConsState } from "./state.ts";

const CONS_GATE_SEC = 120;
const CONS_PER_TICK = 2;
/** حداقل فاصلهٔ دو اعلان برای هر (کاربر، نماد، تایم‌فریم) — با تثبیتِ معمولِ ≥۱۲ ساعته، بریک‌اوت همیشه بعد از این بازه می‌رسد */
const CONS_COOLDOWN_MS = 6 * 60 * 60 * 1000;
/** همان لبهٔ نرمِ ۰.۲٪ دیتکتور — فقط خروجِ واقعی از مرزها بریک‌اوت است */
const SOFT_EDGE = 0.002;
/** اصلِ کتاب‌ها (بولکوفسکی/شاه): بریک‌اوت فقط با کلوزِ کندل بیرون جعبه + حجمِ کندلِ شکست ≥ ۲× میانگینِ ۲۰ کندل */
const CONS_VOL_WINDOW = 20;
const CONS_VOL_MULT = 2;

export async function runConsTick(env: Env): Promise<void> {
  const syms = await allWatchlistSymbols(env);
  if (syms.length === 0) return;
  if (!(await consGateReady(env, CONS_GATE_SEC))) return;
  const round = await consNextRound(env, syms.length);
  const picked = [syms[round % syms.length], syms[(round + 1) % syms.length]].filter((s, i, a) => a.indexOf(s) === i);
  const api = new Api(env.BOT_TOKEN);
  for (const sym of picked) {
    try {
      await scanConsSymbol(env, api, sym);
    } catch (err) {
      console.error(`cons tick failed for ${sym}:`, err instanceof Error ? err.message : err);
    }
  }
}

/** ارزیابیِ یک نماد برای همهٔ مشترک‌های واچ‌لیستش که کانسولیدیشنِ خودکارشان روشن است */
async function scanConsSymbol(env: Env, api: Api, symbol: string): Promise<void> {
  const subs = await watchlistSubscribers(env, symbol);
  if (subs.length === 0) return;
  const price = await tickerPrice(env, symbol); // خطا به caller — در لاگِ tick می‌نشیند

  // هر کاربر با تنظیماتِ خودش؛ هر ترکیبِ یکتای (tf, hours) فقط یک fetchِ کندل (کش KV هم هست)
  const jobs: Array<{ tgId: number; tf: string; pct: number; hours: number }> = [];
  for (const tgId of subs) {
    const s = await getSettings(env, tgId);
    if (!s.cons_auto) continue;
    jobs.push({ tgId, tf: s.tf, pct: s.consolid_pct, hours: s.consolid_hours });
  }
  if (jobs.length === 0) return;

  const klCache = new Map<string, Awaited<ReturnType<typeof klines>>>();
  for (const j of jobs) {
    const key = `${j.tf}:${j.hours}`;
    if (klCache.has(key)) continue;
    // برای بریک‌اوت، پنجرهٔ میانگینِ حجم هم باید جا شود (اصلِ کلوز+حجم)
    const limit = Math.max(Math.ceil(j.hours / tfHours(j.tf)) + 4, CONS_VOL_WINDOW + 6);
    try {
      klCache.set(key, await klines(env, symbol, j.tf, limit));
    } catch (err) {
      console.error(`cons klines failed ${symbol} ${j.tf}:`, err instanceof Error ? err.message : err);
    }
  }

  for (const j of jobs) {
    const ks = klCache.get(`${j.tf}:${j.hours}`);
    if (!ks) continue;
    // دیتکتور فقط tf و params را می‌خواند — ردیفِ هشدارِ واقعی لازم نیست
    const hit = evalConsolidation(
      { type: "consolidation", tf: j.tf, params: { minHours: j.hours, rangePct: j.pct } } as never,
      ks,
      price
    );
    await advanceConsState(env, api, j.tgId, symbol, j.tf, hit, ks);
  }
}

/** ماشینِ وضعیتِ جعبه برای یک (کاربر، نماد، تایم‌فریم) — export برای تستِ scripts/test-cons-machine.ts */
export async function advanceConsState(
  env: Env,
  api: Api,
  tgId: number,
  symbol: string,
  tf: string,
  hit: ConsolidationHit | null,
  ks: Kline[]
): Promise<void> {
  const prev = await getConsState(env, tgId, symbol, tf);
  const prefs = await loadNotifyPrefs(env, tgId); // کنترلِ هشدارها — خاموشی فقط پیام را قطع می‌کند، وضعیت ثبت می‌ماند
  const now = Date.now();

  if (hit) {
    const wasIn = prev?.in_box ?? false;
    let lastEvent = prev?.last_event_at ?? 0;
    if (!wasIn && now - lastEvent > CONS_COOLDOWN_MS && prefs.consEnter) {
      lastEvent = now;
      await sendConsEvent(api, tgId, richConsAutoEnter(symbol, tf, hit));
    }
    await putConsState(env, tgId, symbol, tf, {
      in_box: true,
      box_low: hit.low,
      box_high: hit.high,
      last_event_at: lastEvent,
    });
    return;
  }

  // بیرونِ جعبه — بریک‌اوت فقط اگر قبلاً داخلِ جعبه‌ای بودیم که با کلوزِ کندل و تأییدِ حجم شکسته شود
  if (!prev?.in_box || prev.box_low == null || prev.box_high == null) return;
  const closed = closedCandles(ks);
  const last = closed[closed.length - 1];
  if (!last) return; // کندلِ بسته‌ای نیست — قضاوت در لحظه ممنوع
  const up = last.close > prev.box_high * (1 + SOFT_EDGE);
  const down = last.close < prev.box_low * (1 - SOFT_EDGE);
  if (!up && !down) return; // کلوز داخل جعبه (حتی اگر لحظه‌ای بیرون رفته بود) = شکستِ ناموفق — اعلان نه، وضعیت می‌ماند

  let volRatio: number | null = null;
  if (closed.length >= CONS_VOL_WINDOW + 2) {
    const base = closed.slice(closed.length - 1 - CONS_VOL_WINDOW, closed.length - 1);
    const avg = base.reduce((s, k) => s + (k.volume ?? 0), 0) / CONS_VOL_WINDOW;
    if (avg > 0) {
      volRatio = last.volume / avg;
      if (volRatio < CONS_VOL_MULT) return; // شکستِ بی‌حجم — تأیید نمی‌شود؛ وضعیتِ جعبه می‌ماند
    }
  }

  let lastEvent = prev.last_event_at;
  if (now - lastEvent > CONS_COOLDOWN_MS && prefs.consBreak) {
    lastEvent = now;
    const bias = await dailySma200Bias(env, symbol, last.close).catch(() => null);
    await sendConsEvent(
      api,
      tgId,
      richConsAutoBreak(symbol, tf, { low: prev.box_low, high: prev.box_high }, last.close, up ? "up" : "down", volRatio, bias)
    );
  }
  await putConsState(env, tgId, symbol, tf, { in_box: false, box_low: null, box_high: null, last_event_at: lastEvent });
}

/** ارسالِ اعلانِ خودکار — rich با fallbackِ ساده، همان الگوی makeSender */
async function sendConsEvent(api: Api, chatId: number, markdown: string): Promise<void> {
  try {
    await api.raw.sendRichMessage({
      chat_id: chatId,
      rich_message: { markdown: rtlFix(markdown), is_rtl: true },
    } as never);
  } catch {
    try {
      await api.sendMessage(chatId, plainFromRich(rtlFix(markdown)));
    } catch (err) {
      console.error("cons event send failed:", err instanceof Error ? err.message : err);
    }
  }
}
