/**
 * موتورِ اجراییِ فازبندیِ حجمی — انباشت/توزیع (خوانشِ حجم‌محورِ وایکف).
 *
 * 📊 حجم‌محور، سرِ جای خودش: هیچ برچسبی بدون برتریِ حجمِ خرید/فروش داخل جعبه صادر نمی‌شود و
 * فیک‌اوت‌ها (اسپرینگ/آپ‌ثراست) و خروج‌های پرحجم (SOS/SOW) همگی با کلوزِ کندلِ بسته + حجم سنجیده می‌شوند.
 *
 * قیودِ Workers Free — الگوی sr/engine.ts:
 *  • دروازهٔ ۱۲۰ ثانیه + نوبت‌دهی؛ هر تیک دو نماد × سه تایم‌فریم (۱h/۴h/۱d)
 *  • صفِ ارسالِ جدا از تولید؛ کلیدِ آشتیِ انحصاری ضدِ دوباره‌پیام پس از ری‌استارت
 *  • قانونِ کتاب: کندلِ ناتمام هرگز — همه‌چیز از کندلِ بسته‌شده.
 */
import { Api, InputFile } from "grammy";
import type { Env } from "../types.ts";
import { klines, closedCandles } from "../market/kucoin.ts";
import { renderCandleChart } from "../market/chart.ts";
import type { ChartZoneOverlay } from "../market/chartSvg.ts";
import { allWatchlistSymbols } from "../db.ts";
import { watchlistSubscribers } from "../sr/state.ts";
import { loadNotifyPrefs } from "../notify.ts";
import { priceFa, toFa, rtlFix } from "../format.ts";
import { plainFromRich } from "../alerts/dispatch.ts";
import {
  WY_TFS,
  WY_PARAMS,
  advanceWy,
  freshWyState,
  wilderAtr,
  type WyEvent,
  type WyEventType,
  type WyState,
} from "./core.ts";
import {
  enqueueWyEvent,
  isWyDelivered,
  loadWyState,
  markWyDelivered,
  pendingWyEvents,
  saveWyState,
  suppressWyEvent,
  wyGateReady,
  wyNextRound,
} from "./state.ts";
import { wyCard, wyEventLabel, wyNote, wyPhaseLabel } from "../texts/fa.ts";

/** پنجره‌های بسته — هم‌کلیدِ sr/engine.ts تا از کشِ گرم و پشتیبانِ کهنهٔ همان موتور استفاده کنیم */
const WY_BACK: Record<string, number> = { "1h": 400, "4h": 400, "1d": 240 };
const WY_GATE_SEC = 120;
const WY_PER_TICK = 2;

// ---------- گردشِ کرن ----------

export async function runWyTick(env: Env): Promise<void> {
  const syms = await allWatchlistSymbols(env);
  if (syms.length === 0) {
    await deliverPendingWy(env);
    return;
  }
  const ready = await wyGateReady(env, WY_GATE_SEC);
  if (!ready) {
    await deliverPendingWy(env);
    return;
  }
  const round = await wyNextRound(env, syms.length);
  const picked = [syms[round % syms.length], syms[(round + 1) % syms.length]].filter((s, i, a) => a.indexOf(s) === i);
  for (const sym of picked) {
    for (const tf of WY_TFS) {
      // هر تایم‌فریم مستقل — خطای یکی، بقیه را قربانی نکند
      try {
        await analyzeWyTf(env, sym, tf);
      } catch (err) {
        console.error(`wy tick failed for ${sym} ${tf}:`, err instanceof Error ? err.message : err);
      }
    }
  }
  await deliverPendingWy(env);
}

async function analyzeWyTf(env: Env, sym: string, tf: string): Promise<void> {
  const back = WY_BACK[tf];
  if (!back) return;
  const raw = await klines(env, sym, tf, back);
  const cks = closedCandles(raw ?? []);
  if (cks.length < 40) return;
  const { atr } = wilderAtr(cks, WY_PARAMS.atrPeriod);
  if (!Number.isFinite(atr) || atr <= 0) return;

  const prev = (await loadWyState(env, sym, tf)) ?? freshWyState();
  const { st, events } = advanceWy(prev, cks, atr, { now: Date.now() });
  await saveWyState(env, sym, tf, st);

  for (const e of events) {
    // کلیدِ آشتی: نماد|تایم‌فریم|نوع|کندلِ تأیید — دوباره‌پخشِ تاریخ و دوباره‌پیام ممنوع
    const k = `${sym}|${tf}|${e.type}|${e.candleTime}`;
    if (await isWyDelivered(env, k)) continue;
    await pushWyEventToWatchers(env, k, sym, tf, e, st);
  }
}

// ---------- رویداد → مشترک‌های واچ‌لیست — دروازهٔ حجمیِ ترجیحاتِ هر کاربر ----------

/** رویدادهای سمتِ انباشت در برابرِ سمتِ توزیع — کلیدِ دروازهٔ ترجیحات */
const ACCUM_EVENTS: ReadonlySet<WyEventType> = new Set(["PHASE_ACCUM_SUSPECTED", "SPRING", "ACCUM_SOS"]);

async function pushWyEventToWatchers(env: Env, k: string, sym: string, tf: string, e: WyEvent, st: WyState): Promise<void> {
  const chats = await watchlistSubscribers(env, sym);
  const md = wyEventMd(sym, tf, e, st);
  let queued = 0;
  let muted = 0;
  for (const chatId of chats) {
    const prefs = await loadNotifyPrefs(env, chatId);
    const allowed = ACCUM_EVENTS.has(e.type) ? prefs.wyAccum : prefs.wyDist;
    if (!allowed) {
      // خاموشیِ کاربر — ثبتِ نهاییِ بی‌ارسال؛ روشن‌کردنِ دوباره، بک‌لاگ را سرریز نمی‌کند
      await suppressWyEvent(env, k, chatId);
      muted++;
      continue;
    }
    await enqueueWyEvent(env, k, chatId, md);
    queued++;
  }
  console.log(`wy event queued: ${k} → ${queued} chat(s), muted ${muted}`);
}

// ---------- تحویلِ مستقلِ صف — ارسالِ جدا از تولید ----------

export async function deliverPendingWy(env: Env, api?: Api): Promise<void> {
  const pend = await pendingWyEvents(env);
  if (pend.length === 0) return;
  const api2 = api ?? new Api(env.BOT_TOKEN);
  for (const p of pend) {
    try {
      let md = p.md;
      let png: Uint8Array<ArrayBuffer> | null = null;
      if (md.includes("[[CHART]]")) {
        // چارت در لحظهٔ تحویل، از کشِ کندل‌ها — تماسِ تازه به صرافی نیست
        png = await renderWyEventChart(env, p.k).catch(() => null);
        md = md.replace("[[CHART]]", png ? "![جعبهٔ فازبندی](tg://photo?id=CHART)" : "");
      }
      await sendWyEvent(api2, p.chatId, md, png);
      await markWyDelivered(env, p.k, p.chatId, true);
    } catch {
      await markWyDelivered(env, p.k, p.chatId, false);
    }
  }
}

async function sendWyEvent(api: Api, chatId: number, md: string, png: Uint8Array<ArrayBuffer> | null): Promise<void> {
  md = rtlFix(md);
  if (png) {
    try {
      await api.raw.sendRichMessage({
        chat_id: chatId,
        rich_message: {
          markdown: md,
          is_rtl: true,
          media: [{ id: "CHART", media: { type: "photo", media: new InputFile(png, "wy_phase.png") } }],
        },
      } as never);
      return;
    } catch {
      // رچ+مدیا پذیرفته نشد — عکسِ ساده با کپشن؛ سیگنال نباید به تصویر وابسته بماند
      await api.sendPhoto(chatId, new InputFile(png, "wy_phase.png"), { caption: plainFromRich(md), parse_mode: "HTML" });
      return;
    }
  }
  try {
    await api.raw.sendRichMessage({ chat_id: chatId, rich_message: { markdown: md, is_rtl: true } } as never);
  } catch {
    await api.sendMessage(chatId, plainFromRich(md));
  }
}

/**
 * چارتِ رویداد — جعبهٔ کانونی (سبز = انباشت، قرمز = توزیع) روی ۱۵۰ کندلِ اخیرِ همان تایم‌فریم.
 * از کشِ همان کلیدِ تحلیل — شکست = null → تحویلِ متنیِ همیشگی.
 */
async function renderWyEventChart(env: Env, k: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const parts = k.split("|");
  const sym = parts[0] ?? "";
  const tf = parts[1] ?? "";
  const type = parts[2] ?? "";
  try {
    const back = WY_BACK[tf];
    if (!back) return null;
    const raw = await klines(env, sym, tf, back);
    const cks = closedCandles(raw ?? []).slice(-150);
    if (cks.length < 30) return null;
    const st = await loadWyState(env, sym, tf);
    const box = st?.box ?? st?.done_box ?? null;
    const phase = st?.phase ?? null;
    if (!box) return null;
    const isDist = phase === "distribution" || type === "UPTHURST" || type === "DIST_SOW" || type === "PHASE_DIST_SUSPECTED";
    const zones: ChartZoneOverlay[] = [
      {
        lower: box.low,
        upper: box.high,
        kind: isDist ? "resistance" : "support",
        focus: true,
        label: `${isDist ? "D" : "A"} ${sym}`,
      },
    ];
    return await renderCandleChart(cks, { symbol: `${sym}/USDT`, interval: tf.toUpperCase(), zones });
  } catch (err) {
    console.error("wy chart render failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// ---------- کارتِ رویداد — همهٔ واژه‌ها در texts/fa.ts؛ اینجا فقط چیدمان ----------

type WyDir = "bull" | "bear" | "flat";

function dirForWy(type: WyEventType): WyDir {
  if (type === "SPRING" || type === "ACCUM_SOS") return "bull";
  if (type === "UPTHURST" || type === "DIST_SOW") return "bear";
  return "flat"; // برچسبِ احتمالیِ فاز — هنوز جهتِ قطعی نیست
}

const NOTE_FOR: Record<WyEventType, string> = {
  PHASE_ACCUM_SUSPECTED: wyNote.accumSuspected,
  PHASE_DIST_SUSPECTED: wyNote.distSuspected,
  SPRING: wyNote.spring,
  UPTHURST: wyNote.upthrust,
  ACCUM_SOS: wyNote.sos,
  DIST_SOW: wyNote.sow,
};

const BAR: Record<WyDir, string> = {
  bull: "🟩 🟩 🟩 🟩 🟩",
  bear: "🟥 🟥 🟥 🟥 🟥",
  flat: "🟨 🟨 🟨 🟨 🟨",
};
const ARROW: Record<WyDir, string> = { bull: "🟩 ▲", bear: "🟥 ▼", flat: "🟨 ◎" };

function wyEventMd(sym: string, tf: string, e: WyEvent, st: WyState): string {
  const dir = dirForWy(e.type);
  const phase = e.phase ?? st.phase;
  const label = wyEventLabel[e.type] ?? e.type;
  const rows: string[] = [wyCard.header, wyCard.align, wyCard.eventRow(label)];
  const box = st.box ?? st.done_box;
  if (box) rows.push(wyCard.boxRow(priceFa(box.low), priceFa(box.high)));
  if (phase) rows.push(wyCard.phaseRow(wyPhaseLabel[phase]));
  if (st.ev) {
    // نسبتِ برتری در سمتِ خودِ فاز خوانده می‌شود — کارت همیشه از دیدِ فاز حرف می‌زند
    const dom = phase === "distribution" ? Math.min(1 / Math.max(st.ev.domRatio, 0.1), 9.9) : st.ev.domRatio;
    rows.push(wyCard.domRow(priceFa(Math.min(dom, 9.9)), phase === "distribution" ? "down" : "up"));
    rows.push(wyCard.dryRow(st.ev.dryUp));
    rows.push(
      wyCard.structRow(
        phase === "accumulation" && st.ev.higherLows
          ? wyNote.structHigherLows
          : phase === "distribution" && st.ev.lowerHighs
            ? wyNote.structLowerHighs
            : wyNote.structMixed
      )
    );
    rows.push(
      wyCard.legRow(
        st.ev.afterDecline ? wyNote.legDecline : st.ev.afterAdvance ? wyNote.legAdvance : wyNote.legFlat
      )
    );
  }
  rows.push(wyCard.priceRow(priceFa(e.price)));
  rows.push(wyCard.confirmTimeRow(Math.floor(e.candleTime / 1000)));
  rows.push(wyCard.chartSlot);
  rows.push(wyCard.footer(NOTE_FOR[e.type]));
  return [
    `${BAR[dir]} 📊 **${wyCard.brand} · ${label}**`,
    `## ${ARROW[dir]} ${phase ? wyPhaseLabel[phase] : "جعبهٔ قیمتی"} · ${sym}/USDT · ${toFa(tf)}`,
    ...rows,
  ].join("\n");
}

// ---------- عیب‌یابی — خوراکِ GET /debug/wy ----------

export async function wyDebugState(env: Env, sym: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { symbol: sym, tfs: {} as Record<string, unknown> };
  const tfs: Record<string, unknown> = {};
  for (const tf of WY_TFS) {
    const st = await loadWyState(env, sym, tf);
    tfs[tf] = st
      ? {
          box: st.box,
          phase: st.phase,
          domRatio: st.ev?.domRatio ?? null,
          dryUp: st.ev?.dryUp ?? null,
          higherLows: st.ev?.higherLows ?? null,
          lowerHighs: st.ev?.lowerHighs ?? null,
          preLegAtr: st.ev?.preLegAtr ?? null,
          pending: st.pending,
          markers: {
            spring: st.spring_done,
            upthrust: st.upthrust_done,
            sos: st.sos_done,
            sow: st.sow_done,
          },
          last_processed_candle: st.last_processed_candle,
          last_phase_event_at: st.last_phase_event_at,
        }
      : null;
  }
  out.tfs = tfs;
  return out;
}
