/**
 * موتورِ اجراییِ الگوهای کندل — رویکردِ ترکیبی: الگو + تأییدهای مستقل.
 *
 * 🕯 خودِ الگو به‌تنهایی اعلان نمی‌سازد؛ امتیاز = الگو (۱) + حجم + زمینهٔ روند + ناحیهٔ S/R.
 * اعلان فقط با امتیازِ کافی — و هرگز ادعای پیش‌بینی ندارد.
 *
 * قیودِ Workers Free — الگوی wy/engine.ts:
 *  • دروازهٔ ۱۲۰ ثانیه + نوبت‌دهی؛ هر تیک دو نماد × سه تایم‌فریم (۱h/۴h/۱d)
 *  • صفِ ارسالِ جدا از تولید؛ کلیدِ آشتیِ انحصاری ضدِ دوباره‌پیام پس از ری‌استارت
 *  • قانونِ کتاب: کندلِ ناتمام هرگز — همه‌چیز از کندلِ بسته‌شده.
 */
import { Api, InputFile } from "grammy";
import type { Env } from "../types.ts";
import { klines, closedCandles, type Kline } from "../market/kucoin.ts";
import { renderCandleChart } from "../market/chart.ts";
import type { ChartZoneOverlay } from "../market/chartSvg.ts";
import { allWatchlistSymbols } from "../db.ts";
import { watchlistSubscribers } from "../sr/state.ts";
import type { SrZone } from "../sr/core.ts";
import { loadNotifyPrefs } from "../notify.ts";
import { priceFa, toFa, rtlFix } from "../format.ts";
import { plainFromRich } from "../alerts/dispatch.ts";
import {
  PT_TFS,
  PT_PARAMS,
  advancePt,
  freshPtState,
  wilderAtr,
  type PtEvent,
  type PtEventType,
  type PtState,
} from "./core.ts";
import {
  enqueuePtEvent,
  isPtDelivered,
  loadPtState,
  markPtDelivered,
  pendingPtEvents,
  savePtState,
  suppressPtEvent,
  ptGateReady,
  ptNextRound,
} from "./state.ts";
import { ptCard, ptEventLabel, ptNote, srRole } from "../texts/fa.ts";

/** پنجره‌های بسته — هم‌کلیدِ wy/engine.ts تا از کشِ گرم استفاده کنیم */
const PT_BACK: Record<string, number> = { "1h": 400, "4h": 400, "1d": 240 };
const PT_GATE_SEC = 120;
const PT_PER_TICK = 2;

// ---------- گردشِ کرن ----------

export async function runPatternTick(env: Env): Promise<void> {
  const syms = await allWatchlistSymbols(env);
  if (syms.length === 0) {
    await deliverPendingPt(env);
    return;
  }
  const ready = await ptGateReady(env, PT_GATE_SEC);
  if (!ready) {
    await deliverPendingPt(env);
    return;
  }
  const round = await ptNextRound(env, syms.length);
  const picked = [syms[round % syms.length], syms[(round + 1) % syms.length]].filter((s, i, a) => a.indexOf(s) === i);
  for (const sym of picked) {
    for (const tf of PT_TFS) {
      // هر تایم‌فریم مستقل — خطای یکی، بقیه را قربانی نکند
      try {
        await analyzePtTf(env, sym, tf);
      } catch (err) {
        console.error(`pt tick failed for ${sym} ${tf}:`, err instanceof Error ? err.message : err);
      }
    }
  }
  await deliverPendingPt(env);
}

async function analyzePtTf(env: Env, sym: string, tf: string): Promise<void> {
  const back = PT_BACK[tf];
  if (!back) return;
  const raw = await klines(env, sym, tf, back);
  const cks = closedCandles(raw ?? []);
  if (cks.length < 40) return;
  const { atr } = wilderAtr(cks, PT_PARAMS.atrPeriod);
  if (!Number.isFinite(atr) || atr <= 0) return;

  const prev = (await loadPtState(env, sym, tf)) ?? freshPtState();
  const zone = await zoneHitForCandle(env, sym, tf, cks, atr);
  const { st, event } = advancePt(prev, cks, atr, PT_PARAMS, zone);
  await savePtState(env, sym, tf, st);
  if (!event) return;

  // کلیدِ آشتی: نماد|تایم‌فریم|نوع|کندلِ الگو — دوباره‌پخشِ تاریخ و دوباره‌پیام ممنوع
  const k = `${sym}|${tf}|${event.type}|${event.candleTime}`;
  if (await isPtDelivered(env, k)) return;
  await pushPtEventToWatchers(env, k, sym, tf, event);
}

// ---------- تأییدِ ناحیهٔ S/R — از ناحیه‌های ذخیره‌شدهٔ موتورِ S/R ----------

/** برخوردِ کندلِ الگو با یک ناحیهٔ فعال — تا ۰٫۲۵×ATR فاصله هم شمرده می‌شود */
async function zoneHitForCandle(
  env: Env,
  sym: string,
  tf: string,
  cks: Kline[],
  atr: number,
): Promise<{ role: "support" | "resistance"; low: number; high: number } | null> {
  try {
    const c = cks[cks.length - 1]!;
    const rows = await env.DB.prepare("SELECT v FROM sr_zones WHERE sym = ?1 AND tf = ?2").bind(sym, tf).all<{ v: string }>();
    let best: { role: "support" | "resistance"; low: number; high: number } | null = null;
    let bestDist = 0.25 * atr;
    for (const row of rows.results ?? []) {
      const z = JSON.parse(row.v) as SrZone;
      // ناحیه‌های شکسته/نامعتبر — زمینهٔ الگوی برگشتی نیستند
      if (z.lifecycle === "invalidated" || z.lifecycle === "broken") continue;
      const dist = Math.max(0, Math.max(z.lower - c.high, c.low - z.upper));
      if (dist <= bestDist) {
        best = { role: z.role, low: z.lower, high: z.upper };
        bestDist = dist;
      }
    }
    return best;
  } catch (err) {
    console.error("pt zone lookup failed:", err instanceof Error ? err.message : err);
    return null; // ناحیه نباید اعلان را نگه دارد
  }
}

// ---------- رویداد → مشترک‌های واچ‌لیست — دروازهٔ ترجیحاتِ هر کاربر ----------

async function pushPtEventToWatchers(env: Env, k: string, sym: string, tf: string, e: PtEvent): Promise<void> {
  const chats = await watchlistSubscribers(env, sym);
  const md = ptEventMd(sym, tf, e);
  let queued = 0;
  let muted = 0;
  for (const chatId of chats) {
    const prefs = await loadNotifyPrefs(env, chatId);
    if (!prefs.pattern) {
      // خاموشیِ کاربر — ثبتِ نهاییِ بی‌ارسال؛ روشن‌کردنِ دوباره، بک‌لاگ را سرریز نمی‌کند
      await suppressPtEvent(env, k, chatId);
      muted++;
      continue;
    }
    await enqueuePtEvent(env, k, chatId, md);
    queued++;
  }
  console.log(`pt event queued: ${k} → ${queued} chat(s), muted ${muted}`);
}

// ---------- تحویلِ مستقلِ صف — ارسالِ جدا از تولید ----------

export async function deliverPendingPt(env: Env, api?: Api): Promise<void> {
  const pend = await pendingPtEvents(env);
  if (pend.length === 0) return;
  const api2 = api ?? new Api(env.BOT_TOKEN);
  for (const p of pend) {
    try {
      let md = p.md;
      let png: Uint8Array<ArrayBuffer> | null = null;
      if (md.includes("[[CHART]]")) {
        // چارت در لحظهٔ تحویل، از کشِ کندل‌ها — تماسِ تازه به صرافی نیست
        png = await renderPtEventChart(env, p.k).catch(() => null);
        md = md.replace("[[CHART]]", png ? "![کندلِ الگو](tg://photo?id=CHART)" : "");
      }
      await sendPtEvent(api2, p.chatId, md, png);
      await markPtDelivered(env, p.k, p.chatId, true);
    } catch {
      await markPtDelivered(env, p.k, p.chatId, false);
    }
  }
}

async function sendPtEvent(api: Api, chatId: number, md: string, png: Uint8Array<ArrayBuffer> | null): Promise<void> {
  md = rtlFix(md);
  if (png) {
    try {
      await api.raw.sendRichMessage({
        chat_id: chatId,
        rich_message: {
          markdown: md,
          is_rtl: true,
          media: [{ id: "CHART", media: { type: "photo", media: new InputFile(png, "pt_candle.png") } }],
        },
      } as never);
      return;
    } catch {
      // رچ+مدیا پذیرفته نشد — عکسِ ساده با کپشن؛ سیگنال نباید به تصویر وابسته بماند
      await api.sendPhoto(chatId, new InputFile(png, "pt_candle.png"), { caption: plainFromRich(md), parse_mode: "HTML" });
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
 * چارتِ رویداد — کندلِ الگو با نوارِ کانونی روی ۱۵۰ کندلِ اخیرِ همان تایم‌فریم.
 * از کشِ همان کلیدِ تحلیل — شکست = null → تحویلِ متنیِ همیشگی.
 */
async function renderPtEventChart(env: Env, k: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const parts = k.split("|");
  const sym = parts[0] ?? "";
  const tf = parts[1] ?? "";
  const type = parts[2] ?? "";
  const candleTime = Number(parts[3] ?? 0);
  try {
    const back = PT_BACK[tf];
    if (!back) return null;
    const raw = await klines(env, sym, tf, back);
    const cks = closedCandles(raw ?? []).slice(-150);
    if (cks.length < 30) return null;
    const c = cks.find((x) => x.openTime === candleTime);
    if (!c) return null;
    const isBull = type === "BULL_ENGULF" || type === "HAMMER";
    const zones: ChartZoneOverlay[] = [
      {
        lower: c.low,
        upper: c.high,
        kind: isBull ? "support" : "resistance",
        focus: true,
        label: `P ${sym}`,
      },
    ];
    return await renderCandleChart(cks, { symbol: `${sym}/USDT`, interval: tf.toUpperCase(), zones });
  } catch (err) {
    console.error("pt chart render failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// ---------- کارتِ رویداد — همهٔ واژه‌ها در texts/fa.ts؛ اینجا فقط چیدمان ----------

type PtDir = "bull" | "bear";

function dirForPt(type: PtEventType): PtDir {
  return type === "BULL_ENGULF" || type === "HAMMER" ? "bull" : "bear";
}

const BAR: Record<PtDir, string> = {
  bull: "🟩 🟩 🟩 🟩 🟩",
  bear: "🟥 🟥 🟥 🟥 🟥",
};
const ARROW: Record<PtDir, string> = { bull: "🟩 ▲", bear: "🟥 ▼" };

const NOTE_FOR: Record<PtEventType, string> = {
  BULL_ENGULF: ptNote.bullEngulf,
  BEAR_ENGULF: ptNote.bearEngulf,
  HAMMER: ptNote.hammer,
  SHOOT_STAR: ptNote.shootStar,
};

function ptEventMd(sym: string, tf: string, e: PtEvent): string {
  const dir = dirForPt(e.type);
  const label = ptEventLabel[e.type] ?? e.type;
  const rows: string[] = [ptCard.header, ptCard.align, ptCard.eventRow(label)];
  rows.push(ptCard.candleRow(priceFa(e.low), priceFa(e.high)));
  rows.push(ptCard.volRow(`${priceFa(e.volRatio)}×`));
  rows.push(
    ptCard.legRow(
      e.legRatio <= -1 ? ptCard.priorMove.decline : e.legRatio >= 1 ? ptCard.priorMove.rise : ptCard.priorMove.flat
    )
  );
  if (e.zoneRole != null && e.zoneLow != null && e.zoneHigh != null) {
    rows.push(ptCard.zoneRow(e.zoneRole === "support" ? `🟩 ${srRole.support}` : `🟥 ${srRole.resistance}`, priceFa(e.zoneLow), priceFa(e.zoneHigh)));
  } else {
    rows.push(ptCard.noZoneRow());
  }
  rows.push(ptCard.scoreRow(e.score, 4));
  rows.push(ptCard.priceRow(priceFa(e.price)));
  rows.push(ptCard.confirmTimeRow(Math.floor(e.candleTime / 1000)));
  rows.push(ptCard.chartSlot);
  rows.push(ptCard.footer(NOTE_FOR[e.type]));
  return [
    `${BAR[dir]} 🕯 **${ptCard.brand} · ${label}**`,
    `## ${ARROW[dir]} ${ptCard.directionTitle[dir]} · ${sym}/USDT · ${toFa(tf)}`,
    ...rows,
  ].join("\n");
}

// ---------- عیب‌یابی — خوراکِ GET /debug/patterns ----------

export async function ptDebugState(env: Env, sym: string): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { symbol: sym, tfs: {} as Record<string, unknown> };
  const tfs: Record<string, unknown> = {};
  for (const tf of PT_TFS) {
    const st = await loadPtState(env, sym, tf);
    tfs[tf] = st
      ? {
          last_processed_candle: st.last_processed_candle,
          last_processed_iso: st.last_processed_candle > 0 ? new Date(st.last_processed_candle).toISOString() : null,
        }
      : null;
  }
  out.tfs = tfs;
  return out;
}
