/**
 * موتورِ اجراییِ S/R — تحلیل، رویداد، اعلان‌رسانی.
 * قیودِ Workers Free: هر اجرا باندِ کوچک دارد؛ صفِ رویدادها با بازتلاشِ مجزا از تولید.
 * قانونِ کتاب: کندلِ ناتمام هرگز — همه‌ی رویدادها فقط از کندلِ بسته‌شده.
 */
import { Api, InputFile } from "grammy";
import { closedCandles, klines, type Kline } from "../market/kucoin.ts";
import { priceFa, priceEn, toFa, pctShort, rtlFix } from "../format.ts";
import {
  srRole,
  srCategoryLabel,
  srEventLabel,
  srLifecycleLabel,
  srLifecycleDefault,
  srRoleStateLabel,
  srNote,
  srCard,
} from "../texts/fa.ts";
import { renderCandleChart } from "../market/chart.ts";
import type { ChartMark, ChartZoneOverlay } from "../market/chartSvg.ts";
import type { ChartThemeId } from "../market/themes.ts";
import type { Env } from "../types.ts";
import {
  SR_PARAMS,
  clusterPivots,
  effectiveRole,
  evalZoneCandles,
  fillReactions,
  mergeLevelSeeds,
  scoreZone,
  swingPivots,
  wilderAtr,
  intervalOverlap,
  type SrLevel,
  type SrLevelSeed,
  type SrRole,
  type SrZone,
  type ZoneEvent,
} from "./core.ts";
import {
  allWatchSymbols,
  enqueueEvent,
  isDelivered,
  loadExtremes,
  loadZones,
  markDelivered,
  nextRound,
  pendingEvents,
  saveExtreme,
  saveZones,
  srGateReady,
  suppressEvent,
  watchlistSubscribers,
  loadSrPrefs,
  type ExtremeRec,
  type SrPrefs,
} from "./state.ts";
import { plainFromRich } from "../alerts/dispatch.ts";

export const SR_TFS = ["1h", "4h", "1d", "1w"] as const;
/** پنجره‌های بسته — هرکدام با یک درخواستِ KuCoin پوشش داده می‌شود؛ بک‌فیلِ عمیقِ پله‌ایِ بعدی */
const SR_BACK: Record<string, number> = { "1h": 400, "4h": 400, "1d": 600, "1w": 240 };

export interface SrTfResult {
  tf: string;
  atr: number;
  zones: Array<SrZone & { score: number }>;
  earliest: number;
}
export interface SrSymbolResult {
  symbol: string;
  tfs: SrTfResult[];
  ath: ExtremeRec;
  atl: ExtremeRec;
  coverage: number; // نخستینِ کندلِ روزانه — پوششِ تاریخِ در دسترس
}

// ---------- تحلیلِ یک نماد در یک تایم‌فریم ----------

async function analyzeTf(env: Env, sym: string, tf: string): Promise<SrTfResult | null> {
  const back = SR_BACK[tf];
  if (!back) return null;
  const raw = await klines(env, sym, tf, back);
  const cks = closedCandles(raw ?? []);
  if (cks.length < 30) return null;

  const { atr } = wilderAtr(cks, 14);
  if (!Number.isFinite(atr) || atr <= 0) return null;

  const pivots = swingPivots(cks, SR_PARAMS);
  const fresh = clusterPivots(pivots, atr, SR_PARAMS, sym, tf);
  const prevList = await loadZones(env, sym, tf);
  const prevById = new Map(prevList.map((z) => [z.zone_id, z]));

  const close = cks[cks.length - 1].close;
  const zones: SrZone[] = [];
  for (const f of fresh) {
    const prev = prevById.get(f.zone_id) ?? null;
    // حافظه‌ی کامل: برخوردهای قدیمی از پیشین می‌آیند؛ وضعیتِ نقش از پیشین ادامه می‌یابد
    if (prev) f.reactions = prev.reactions;

    // برخوردهای تازه — ولی فقط برخوردهای «پس از تولدِ منطقه»؛ برخوردهای تاریخیِ پنجره رویداد نمی‌شوند
    const beforeCount = f.reactions.length;
    fillReactions(f, cks, atr, SR_PARAMS);
    const cut = prev ? Math.max(prev.last_activity_at, prev.reactions.at(-1)?.t ?? 0, 0) : Infinity;
    for (let i = beforeCount; i < f.reactions.length; i++) {
      const r = f.reactions[i];
      if (r.t <= cut) continue; // برخوردِ تاریخی — بی‌سروصدا ثبت، بدونِ هشدار
      const k = `${sym}|${tf}|REACTION_CONFIRMED|${f.zone_id}|${r.t}`;
      if (!(await isDelivered(env, k))) {
        await pushEventToWatchers(
          env,
          k,
          zoneEventMd(sym, tf, "REACTION_CONFIRMED", f, r.t, close, `واکنش معتبر جدید از ناحیهٔ ${f.role === "support" ? "حمایت" : "مقاومت"} (مجموع: ${toFa(String(f.reactions.length))})`)
        );
      }
    }

    // چرخه‌ی حالتِ نقش — فقط روی دُمِ جدید؛ تکرار به‌واسطه‌ی کلیدِ یکتای بلعیده می‌شود
    const { zone: evaluated, events } = evalZoneCandles(prev ?? f, cks.slice(-6), atr, SR_PARAMS);
    f.lifecycle = evaluated.lifecycle;
    f.prior_role = evaluated.prior_role;
    f.broken_dir = evaluated.broken_dir;
    f.reversal_rejected_at = evaluated.reversal_rejected_at;
    f.epoch = prev?.epoch ?? 0;
    // نشانگرِ کندل: منطقه‌ی تازه‌متولد از «الان» شروع می‌کند — تاریخِ پنجره بازپخش نمی‌شود
    f.last_processed_candle = prev ? evaluated.last_processed_candle : evaluated.last_processed_candle || cks[cks.length - 1].openTime;
    f.last_activity_at = Math.max(f.last_activity_at, ...events.map((e) => e.candleTime), evaluated.last_activity_at);

    // منطقه‌ی تازه‌متولد: وضعیتِ کنونی بی‌سروصدا پذیرفته می‌شود — شکست‌ها/ریتست‌های تاریخیِ پیش از تولد، هشدار نمی‌شوند
    const bornEvents = prev ? events : [];
    for (const ev of bornEvents) {
      const k = `${sym}|${tf}|${ev.type}|${ev.zone.zone_id}|${ev.candleTime}`;
      if (!(await isDelivered(env, k))) {
        await pushEventToWatchers(env, k, zoneEventMd(sym, tf, ev.type, ev.zone, ev.candleTime, ev.price, ev.note));
      }
    }

    // نزدیک‌شدن و تماس — «دوباره‌آرم» با اپوک: خروج از محدوده، ورودِ دوباره = هشدارِ تازه
    // منطقه‌ی متولدِ نو با قیمتِ داخل/نزدیک، بی‌سروصدا اپوکش می‌شود ۱ — هشدارِ تولد نمی‌دهد
    const dEdge = Math.min(Math.abs(close - f.lower), Math.abs(close - f.upper));
    const inside = close >= f.lower && close <= f.upper;
    if (dEdge > SR_PARAMS.gaussFar * atr) {
      f.epoch = 0; // خارج شد — اپوکِ تازه شکل می‌گیرد تا برگشتِ دوباره هشدار بدهد
    } else if (dEdge <= SR_PARAMS.proxAtr * atr && f.epoch === 0) {
      if (!prev) {
        f.epoch = 1; // تولد — ساکت؛ از این‌پس هر بازگشتِ تازه هشدارِ خودش را دارد
      } else {
        const type = inside ? "ZONE_TOUCHED" : "ZONE_APPROACHING";
        const k = `${sym}|${tf}|${type}|${f.zone_id}|${f.epoch}`;
        if (!(await isDelivered(env, k))) {
          await pushEventToWatchers(env, k, zoneEventMd(sym, tf, type, f, close, close, inside ? srNote.approachInside : srNote.approachNear));
        }
        f.epoch = 1;
      }
    }

    zones.push(f);
  }

  // پنجره‌ی امتیاز نهایی اینجا محاسبه می‌شود؛ اتصالِ چند-TF در srSnapshot اضافه می‌شود
  await saveZones(env, sym, tf, zones);
  const scored = zones.map((z) => ({ ...z, score: scoreZone(z, 0).total }));  return { tf, atr, zones: scored, earliest: cks[0].openTime };
}

// ---------- سقف‌سنجیِ تاریخی‌آهنگِ ATH/ATL — روی مدارِ روزانه ----------

async function analyzeExtremes(env: Env, sym: string): Promise<{ ath: ExtremeRec; atl: ExtremeRec } | null> {
  const raw = await klines(env, sym, "1d", SR_BACK["1d"]);
  const cks = closedCandles(raw ?? []);
  if (cks.length < 30) return null;
  const { atr } = wilderAtr(cks, 14);
  if (!Number.isFinite(atr) || atr <= 0) return null;

  let hi = cks[0], lo = cks[0];
  for (const c of cks) {
    if (c.high > hi.high) hi = c;
    if (c.low < lo.low) lo = c;
  }
  const ath: ExtremeRec = { kind: "ath", price: hi.high, t: hi.openTime, earliest: cks[0].openTime };
  const atl: ExtremeRec = { kind: "atl", price: lo.low, t: lo.openTime, earliest: cks[0].openTime };
  const prevMap = await loadExtremes(env, sym);
  const prevAth = prevMap["ath"]?.rec ?? null;
  const prevAtl = prevMap["atl"]?.rec ?? null;
  const close = cks[cks.length - 1].close;
  const last = cks[cks.length - 1];

  // ATH — کشفِ قیمت فقط با بسته‌شدن بالای سقفِ قبلی + بافر
  if (prevAth && close > prevAth.price + SR_PARAMS.breakAtr * atr) {
    const k = `${sym}|1d|ATH_BREAKOUT_CONFIRMED|${last.openTime}`;
    if (!(await isDelivered(env, k))) {
      await pushEventToWatchers(
        env,
        k,
        extremesMd(sym, "ATH_BREAKOUT_CONFIRMED", close, prevAth.price, srNote.athBreakout)
      );
    }
    await saveExtreme(env, sym, ath, prevAth);
  }
  if (!prevAth) await saveExtreme(env, sym, ath, null);
  if (!prevAtl) await saveExtreme(env, sym, atl, null);

  if (prevAth) {
    // نزدیک‌شدن و رفضِ سقفِ تاریخی
    const d = prevAth.price - close;
    if (d >= 0 && d <= atr * 2) {
      const k = `${sym}|1d|HISTORICAL_HIGH_APPROACHING|${prevAth.t}`;
      if (!(await isDelivered(env, k))) {
        await pushEventToWatchers(env, k, extremesMd(sym, "HISTORICAL_HIGH_APPROACHING", close, prevAth.price, srNote.highApproaching));
      }
      if (last.high >= prevAth.price - atr * 0.25 && last.close < prevAth.price) {
        const k2 = `${sym}|1d|HISTORICAL_HIGH_REJECTION|${last.openTime}`;
        if (!(await isDelivered(env, k2))) {
          await pushEventToWatchers(env, k2, extremesMd(sym, "HISTORICAL_HIGH_REJECTION", last.close, prevAth.price, srNote.highRejection));
        }
      }
    }
  }

  // ATL — آینه
  if (prevAtl && close < prevAtl.price - SR_PARAMS.breakAtr * atr) {
    const k = `${sym}|1d|ATL_BREAKDOWN_CONFIRMED|${last.openTime}`;
    if (!(await isDelivered(env, k))) {
      await pushEventToWatchers(env, k, extremesMd(sym, "ATL_BREAKDOWN_CONFIRMED", close, prevAtl.price, srNote.atlBreakdown));
    }
    await saveExtreme(env, sym, atl, prevAtl);
  } else if (prevAtl) {
    const d = close - prevAtl.price;
    if (d >= 0 && d <= atr * 2) {
      const k = `${sym}|1d|HISTORICAL_LOW_APPROACHING|${prevAtl.t}`;
      if (!(await isDelivered(env, k))) {
        await pushEventToWatchers(env, k, extremesMd(sym, "HISTORICAL_LOW_APPROACHING", close, prevAtl.price, srNote.lowApproaching));
      }
      if (last.low <= prevAtl.price + atr * 0.25 && last.close > prevAtl.price) {
        const k2 = `${sym}|1d|HISTORICAL_LOW_REJECTION|${last.openTime}`;
        if (!(await isDelivered(env, k2))) {
          await pushEventToWatchers(env, k2, extremesMd(sym, "HISTORICAL_LOW_REJECTION", last.close, prevAtl.price, srNote.lowRejection));
        }
      }
    }
  }

  return { ath, atl };
}

// ---------- اسنپ‌شاتِ یک نماد — برای دستورِ /sr ----------

export async function srSnapshot(env: Env, sym: string): Promise<SrSymbolResult | null> {
  // تایم‌فریم‌ها موازی — کلِ بازتاب در حدِ یک fetch کندل بماند
  const [tfs, ex] = await Promise.all([
    Promise.all([...SR_TFS].map((tf) => analyzeTf(env, sym, tf))),
    analyzeExtremes(env, sym),
  ]);
  const tfList = tfs.filter((t): t is SrTfResult => t !== null);
  if (tfList.length === 0) return null;

  // اتصالِ چند-TF: هر منطقه امتیازِ خودش را با شمارِ منطقه‌های نزدیک در بقیه‌ی تایم‌فریم‌ها می‌گیرد
  for (const a of tfList) {
    for (const z of a.zones) {
      let extra = 0;
      for (const b of tfList) {
        if (b.tf === a.tf) continue;
        const near = b.zones.some((z2) => Math.abs(z2.center - z.center) <= Math.max(b.atr, a.atr) * 0.75);
        if (near) extra++;
      }
      z.score = scoreZone(z, extra).total;
    }
  }

  const coverage = tfList.find((t) => t.tf === "1d")?.earliest ?? 0;
  return { symbol: sym, tfs: tfList, ath: ex?.ath ?? { kind: "ath", price: 0, t: 0, earliest: coverage }, atl: ex?.atl ?? { kind: "atl", price: 0, t: 0, earliest: coverage }, coverage };
}

// ---------- گردشِ کرن: باندِ کوچک + نوبت‌دهی + تحویلِ صف ----------

export async function runSrTick(env: Env): Promise<void> {
  const syms = await allWatchSymbols(env);
  if (syms.length === 0) { await deliverPending(env); return; }
  // دروازه: تحلیل هر ۱۲۰ ثانیه — صفِ تحویلِ رویدادها اما هر دقیقه می‌رود
  const ready = await srGateReady(env, 120);
  if (!ready) { await deliverPending(env); return; }
  const round = await nextRound(env, syms.length);
  const picked = [syms[round % syms.length], syms[(round + 1) % syms.length]].filter((s, i, a) => a.indexOf(s) === i);
  for (const sym of picked) {
    try {
      await analyzeExtremes(env, sym);
      for (const tf of SR_TFS) await analyzeTf(env, sym, tf);
    } catch (err) {
      console.error(`sr tick failed for ${sym}:`, err instanceof Error ? err.message : err);
    }
  }
  await deliverPending(env);
}

// ---------- تحویلِ مستقلِ صف — فِرِستِ جدا از تولید ----------

export async function deliverPending(env: Env, api?: Api): Promise<void> {
  const pend = await pendingEvents(env, 12);
  if (pend.length === 0) return;
  const api2 = api ?? new Api(env.BOT_TOKEN);
  for (const p of pend) {
    try {
      let md = p.md;
      let png: Uint8Array<ArrayBuffer> | null = null;
      if (md.includes("[[CHART]]")) {
        // تصویر در لحظهٔ تحویل ساخته می‌شود — از کشِ کندل‌های همان تحلیل، بدونِ تماسِ تازه به صرافی
        png = await renderEventChart(env, p.k).catch(() => null);
        md = md.replace("[[CHART]]", png ? "![نواحی حمایت و مقاومت](tg://photo?id=CHART)" : "");
      }
      await sendSrEvent(api2, p.chatId, md, png);
      await markDelivered(env, p.k, p.chatId, true);
    } catch {
      await markDelivered(env, p.k, p.chatId, false);
    }
  }
}

async function sendSrEvent(api: Api, chatId: number, md: string, png: Uint8Array<ArrayBuffer> | null): Promise<void> {
  md = rtlFix(md);
  if (png) {
    try {
      await api.raw.sendRichMessage({
        chat_id: chatId,
        rich_message: {
          markdown: md,
          is_rtl: true,
          media: [{ id: "CHART", media: { type: "photo", media: new InputFile(png, "sr_zone.png") } }],
        },
      } as never);
      return;
    } catch {
      // ریک+مدیا پشتیبانی نشد — عکسِ ساده با کپشنِ متنی؛ سیگنال نباید به تصویر وابسته بماند
      await api.sendPhoto(chatId, new InputFile(png, "sr_zone.png"), { caption: plainFromRich(md), parse_mode: "HTML" });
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
 * چارتِ رویداد با نوارِ منطقهٔ کانونی — از کندل‌هایِ کش‌شده (همان کلیدِ تحلیل، صفر تماسِ تازه).
 * شکست = null → تحویلِ متنیِ همیشگی.
 */
async function renderEventChart(env: Env, k: string): Promise<Uint8Array<ArrayBuffer> | null> {
  // کلیدِ منطقه‌ای: sym|tf|TYPE|zone|candleTime — کلیدِ تاریخی: sym|1d|TYPE|candleTime
  const parts = k.split("|");
  const sym = parts[0] ?? "";
  const tf = parts[1] ?? "";
  const type = parts[2] ?? "";
  const zoneId = parts[3] ?? "";
  try {
    if (categoryOfEvent(type) === "extremes") {
      const raw = await klines(env, sym, "1d", SR_BACK["1d"] ?? 600);
      const cks = closedCandles(raw ?? []).slice(-150);
      if (cks.length < 30) return null;
      const ex = await loadExtremes(env, sym);
      const marks: ChartMark[] = [];
      if (ex["ath"]) marks.push({ price: ex["ath"].rec.price, label: `ATH ${priceEn(ex["ath"].rec.price)}` });
      if (ex["atl"]) marks.push({ price: ex["atl"].rec.price, label: `ATL ${priceEn(ex["atl"].rec.price)}` });
      if (marks.length === 0) return null;
      return await renderCandleChart(cks, { symbol: `${sym}/USDT`, interval: "1D", marks });
    }
    const back = SR_BACK[tf];
    if (!back) return null;
    const raw = await klines(env, sym, tf, back);
    const cks = closedCandles(raw ?? []).slice(-150);
    if (cks.length < 30) return null;
    const zones = await loadZones(env, sym, tf);
    const focus = zones.find((z) => z.zone_id === zoneId);
    if (!focus) return null;
    const close = cks[cks.length - 1]?.close ?? focus.center;
    const overlays: ChartZoneOverlay[] = [{ lower: focus.lower, upper: focus.upper, kind: effectiveRole(focus), focus: true }];
    // سه همسایهٔ نزدیک برای دیدنِ زمینِ بازی — کم‌رنگ
    const others = zones
      .filter((z) => z.zone_id !== zoneId)
      .sort((a, b) => Math.abs(a.center - close) - Math.abs(b.center - close))
      .slice(0, 3);
    for (const z of others) overlays.push({ lower: z.lower, upper: z.upper, kind: "context" });
    return await renderCandleChart(cks, { symbol: `${sym}/USDT`, interval: tf.toUpperCase(), zones: overlays });
  } catch (err) {
    console.error("sr chart render failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** چارتِ پنلِ /sr — سطوحِ ادغام‌شدهٔ همهٔ تایم‌فریم‌ها بر چارتِ تایم‌فریمِ قوی‌ترین سطح؛ رنگ و برچسب از نقش؛ تم فقط وقتی کاربر معلوم است */
export async function renderSrPanelChart(env: Env, res: SrSymbolResult, theme?: ChartThemeId): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const levels = srLevels(res).sort((a, b) => b.score - a.score);
    if (levels.length === 0) return null;
    const topTf = levels[0].tf;
    const back = SR_BACK[topTf];
    if (!back) return null;
    const raw = await klines(env, res.symbol, topTf, back);
    const cks = closedCandles(raw ?? []).slice(-150);
    if (cks.length < 30) return null;
    // همهٔ سطح‌ها لبه و برچسبِ خودشان را دارند؛ دو سطحِ برتر کانونی و پررنگ
    return await renderCandleChart(cks, { symbol: `${res.symbol}/USDT`, interval: topTf.toUpperCase(), zones: levelOverlays(levels, 8), theme });
  } catch (err) {
    console.error("sr panel chart failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

// ---------- «سطوحِ S/R» — ادغامِ نواحیِ هم‌پوشانِ همهٔ تایم‌فریم‌ها ----------

/** چیپِ نقشِ سطح روی چارت — فقط حروفِ ASCII: فونتِ چارت ایموجی ندارد؛ رنگ خودش نقش را می‌گوید */
const levelChip = (role: SrRole): string => (role === "support" ? "S" : "R");

/** لایه‌های چارت از سطح‌ها: هر سطح یا مرز و برچسب‌ «S/R + قیمت» با رنگِ نقش؛ قوی‌ترین‌ها کانونی */
function levelOverlays(levels: SrLevel[], max = 8, focusTop = 2): ChartZoneOverlay[] {
  return [...levels]
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((lv, i) => ({
      lower: lv.lower,
      upper: lv.upper,
      kind: lv.role === "support" ? ("support" as const) : ("resistance" as const),
      focus: i < focusTop,
      label: `${levelChip(lv.role)} ${priceEn(lv.center)}`,
    }));
}

/** سطوحِ یک اسنپ‌شات: نواحیِ معتبرِ همهٔ تایم‌فریم‌ها به سطح‌های متمایز ادغام می‌شوند */
export function srLevels(res: SrSymbolResult): SrLevel[] {
  const seeds: SrLevelSeed[] = [];
  for (const t of res.tfs) {
    for (const z of t.zones) {
      if (z.lifecycle === "invalidated") continue;
      seeds.push({
        lower: z.lower,
        upper: z.upper,
        center: z.center,
        role: effectiveRole(z),
        score: z.score,
        tf: t.tf,
        reactions: z.reactions.length,
      });
    }
  }
  return mergeLevelSeeds(seeds);
}

/** دانه‌هایِ سطح از نواحیِ تازه‌محاسبه‌شدهٔ یک تایم‌فریم — برای راهِ پشتیبانِ بدونِ D1 */
function seedsOfZones(zones: SrZone[], tf: string): SrLevelSeed[] {
  return zones.map((z) => ({
    lower: z.lower,
    upper: z.upper,
    center: z.center,
    role: effectiveRole(z),
    score: scoreZone(z, 0).total,
    tf,
    reactions: z.reactions.length,
  }));
}

/**
 * سطوحِ قابل رسم روی چارتِ /price برای (نماد، تایم‌فریم):
 * - نواحیِ موتور از همهٔ تایم‌فریم‌ها (۱h/۴h/۱d/۱w) از D1 خوانده می‌شوند؛
 * - امتیازِ هر ناحیه با هم‌خیابی (هر تایم‌فریمِ دیگری که همین محدوده را دیده) بالا می‌رود؛
 * - هم‌پوشان‌ها ادغام و «صحیح‌ترین» سطح‌ها با نقشِ خودشان (حمایت سبز/مقاومت قرمز + برچسب S/R) رسم می‌شوند؛
 * - اگر D1 خالی بود، از کندل‌های بسته‌شدهٔ در دسترس تازه‌محاسبه می‌شود (بدون نوشتن در D1).
 */
export async function priceChartZones(env: Env, sym: string, tf: string, cks: Kline[]): Promise<ChartZoneOverlay[]> {
  try {
    const order = [tf, ...SR_TFS.filter((x) => x !== tf)];
    const zoneLists = await Promise.all(order.map((t) => loadZones(env, sym, t)));
    const valid = zoneLists.map((zs, i) => ({ tf: order[i], zs: zs.filter((z) => z.lifecycle !== "invalidated") }));
    const seeds: SrLevelSeed[] = [];
    for (const src of valid) {
      for (const z of src.zs) {
        // هم‌خیابی: با هر تایم‌فریمِ دیگر که همین محدوده را دیده، امتیازِ سطح بالا می‌رود
        const extra = valid.filter(
          (o) => o.tf !== src.tf && o.zs.some((z2) => intervalOverlap(z, z2))
        ).length;
        seeds.push({
          lower: z.lower,
          upper: z.upper,
          center: z.center,
          role: effectiveRole(z),
          score: scoreZone(z, extra).total,
          tf: src.tf,
          reactions: z.reactions.length,
        });
      }
    }
    if (seeds.length > 0) return levelOverlays(mergeLevelSeeds(seeds));
    if (cks.length < 30) return [];
    const { atr } = wilderAtr(cks, 14);
    if (!Number.isFinite(atr) || atr <= 0) return [];
    const pivots = swingPivots(cks, SR_PARAMS);
    const zones = clusterPivots(pivots, atr, SR_PARAMS, sym, tf);
    for (const z of zones) fillReactions(z, cks, atr, SR_PARAMS);
    return levelOverlays(mergeLevelSeeds(seedsOfZones(zones, tf)));
  } catch (err) {
    console.error("price chart zones failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

// ---------- «ما کجاییم؟» — موقعیتِ لحظه‌ایِ قیمت رویِ نقشه‌ی S/R ----------

export interface WhereRow {
  tf: string;
  /** منطقه‌ای که قیمت الان داخلش است (باریک‌ترین، اگر چندتا هم‌پوشان باشند) */
  inside: SrZone | null;
  /** نزدیک‌ترین حمایتِ زیرِ قیمت — با نقشِ عملی */
  supportBelow: SrZone | null;
  /** فاصله‌ی قیمت تا لبه‌ی بالاییِ آن حمایت (٪) */
  suppBelowDistPct: number | null;
  /** نزدیک‌ترین مقاومتِ بالای قیمت — با نقشِ عملی */
  resistanceAbove: SrZone | null;
  /** فاصله‌ی قیمت تا لبه‌ی پایینیِ آن مقاومت (٪) */
  resistAboveDistPct: number | null;
}

export interface WhereResult {
  symbol: string;
  price: number;
  rows: WhereRow[];
}

/** فقط مناطقِ ذخیره‌شده (D1) — بدونِ fetchِ کندل؛ سريع و ارزان */
export async function whereIsPrice(env: Env, sym: string, price: number): Promise<WhereResult | null> {
  if (!(price > 0)) return null;
  const rows: WhereRow[] = [];
  for (const tf of SR_TFS) {
    const zones = (await loadZones(env, sym, tf)).filter((z) => z.lifecycle !== "invalidated");
    const inside =
      zones
        .filter((z) => price >= z.lower && price <= z.upper)
        .sort((a, b) => a.upper - a.lower - (b.upper - b.lower))[0] ?? null;
    const below =
      zones
        .filter((z) => z.upper < price && effectiveRole(z) === "support")
        .sort((a, b) => b.upper - a.upper)[0] ?? null;
    const above =
      zones
        .filter((z) => z.lower > price && effectiveRole(z) === "resistance")
        .sort((a, b) => a.lower - b.lower)[0] ?? null;
    rows.push({
      tf,
      inside,
      supportBelow: below,
      suppBelowDistPct: below ? ((price - below.upper) / price) * 100 : null,
      resistanceAbove: above,
      resistAboveDistPct: above ? ((above.lower - price) / price) * 100 : null,
    });
  }
  return { symbol: sym, price, rows };
}

async function pushEventToWatchers(env: Env, k: string, md: string): Promise<void> {
  // قالبِ کلید: sym|tf|TYPE|zone|candleTime
  const parts = k.split("|");
  const sym = parts[0] ?? "";
  const tf = parts[1] ?? "";
  const type = parts[2] ?? "";
  const cat = categoryOfEvent(type);
  const chats = await watchlistSubscribers(env, sym);
  let queued = 0;
  let muted = 0;
  for (const chatId of chats) {
    const prefs = await loadSrPrefs(env, chatId);
    // پالایشِ تایم‌فریم فقط برای قوانینِ منطقه‌ای — سقف/کفِ تاریخی ذاتاً ۱d است و با دسته‌ی خودش کنترل می‌شود
    const tfAllowed = cat === "extremes" ? true : wantsTf(prefs, tf);
    if (!prefs.enabled || !wantsEvent(prefs, type) || !tfAllowed) {
      // خاموشیِ کاربر — ثبتِ نهاییِ بی‌ارسال؛ دوباره‌فعال‌کردن، تاریخچه را سرریز نمی‌کند
      await suppressEvent(env, k, chatId);
      muted++;
      continue;
    }
    await enqueueEvent(env, k, chatId, md);
    queued++;
  }
  console.log(`sr event queued: ${k} → ${queued} chat(s), muted ${muted}`);
}

// ---------- دسته‌بندیِ سیگنال‌ها — خوراکِ انتخابِ نوعِ هشدار در تنظیمات ----------

export interface SrCategory {
  id: string;
  label: string;
  events: string[];
}

export const SR_CATEGORIES: SrCategory[] = [
  { id: "breaks", label: srCategoryLabel.breaks, events: ["ZONE_BROKEN", "ROLE_REVERSAL_PENDING"] },
  {
    id: "reversals",
    label: srCategoryLabel.reversals,
    events: [
      "SUPPORT_TO_RESISTANCE_CONFIRMED",
      "RESISTANCE_TO_SUPPORT_CONFIRMED",
      "ROLE_REVERSAL_REJECTED",
      "ROLE_REVERSAL_INVALIDATED",
    ],
  },
  { id: "reactions", label: srCategoryLabel.reactions, events: ["REACTION_CONFIRMED"] },
  { id: "watch", label: srCategoryLabel.watch, events: ["ZONE_APPROACHING", "ZONE_TOUCHED"] },
  {
    id: "extremes",
    label: srCategoryLabel.extremes,
    events: [
      "ATH_BREAKOUT_CONFIRMED",
      "ATL_BREAKDOWN_CONFIRMED",
      "HISTORICAL_HIGH_APPROACHING",
      "HISTORICAL_HIGH_REJECTION",
      "HISTORICAL_HIGH_REVERSAL_CONFIRMED",
      "HISTORICAL_LOW_APPROACHING",
      "HISTORICAL_LOW_REJECTION",
      "HISTORICAL_LOW_REVERSAL_CONFIRMED",
    ],
  },
];

export function categoryOfEvent(type: string): string | null {
  for (const c of SR_CATEGORIES) if (c.events.includes(type)) return c.id;
  return null;
}

/** گپ اجازه‌ی دیدنِ این نوعِ رویداد را دارد؟ */
function wantsEvent(prefs: SrPrefs, type: string): boolean {
  if (prefs.types === "all") return true;
  const c = categoryOfEvent(type);
  return c != null && prefs.types.includes(c);
}

/** پالایشِ تایم‌فریم برای قوانینِ منطقه‌ای (تاریخی‌ها مستثنی — با کلیدِ دسته‌ی خودشان کنترل می‌شوند) */
export function wantsTf(prefs: SrPrefs, tf: string): boolean {
  if (prefs.tfs === "all") return true;
  return prefs.tfs.includes(tf);
}

// ---------- متنِ فارسیِ رویدادها — هم‌قِ یک‌دست با کل بات؛ واژه‌نامه در src/texts/fa.ts ----------

type SrDir = "bull" | "bear" | "flat";

/**
 * معنیِ رویداد برای «قیمت» — بر اساسِ جهت، نه نامِ قانون:
 * واکنش از حمایت = صعودی، از مقاومت = نزولی؛ شکستِ مقاومت = صعودی، شکستِ حمایت = نزولی؛
 * ریتستِ در جریان = تماشا؛ برعکس‌شدن به مقاومت = نزولی، به حمایت = صعودی؛
 * ردِ شکست (بازپس‌گیری) = برقراریِ نقشِ قبلی: حمایتِ پس‌گرفته = صعودی، مقاومتِ پس‌گرفته = نزولی.
 * منطقهٔ شکسته با «نقشِ عملی» داوری می‌شود — حمایتی که زیرش شکسته سدِ بالاسری است.
 */
function dirFor(type: string, z?: SrZone): SrDir {
  switch (type) {
    case "REACTION_CONFIRMED":
      return z ? (effectiveRole(z) === "support" ? "bull" : "bear") : "flat";
    case "ZONE_BROKEN":
      return z?.broken_dir === "below" ? "bear" : z?.broken_dir === "above" ? "bull" : "flat";
    case "ROLE_REVERSAL_PENDING":
      return "flat"; // ریتست در جریان — هنوز هیچ‌قطع نیست
    case "ROLE_REVERSAL_REJECTED":
      // شکست رد شد و نقشِ قبلی برگشت: بازپس‌گیریِ حمایت = صعودی، بازپس‌گیریِ مقاومت = نزولی
      return z ? (z.role === "support" ? "bull" : "bear") : "flat";
    case "SUPPORT_TO_RESISTANCE_CONFIRMED":
    case "ATL_BREAKDOWN_CONFIRMED":
    case "HISTORICAL_HIGH_REJECTION":
      return "bear";
    case "RESISTANCE_TO_SUPPORT_CONFIRMED":
    case "ATH_BREAKOUT_CONFIRMED":
    case "HISTORICAL_LOW_REJECTION":
      return "bull";
    default:
      return "flat"; // تماس، نزدیکی، سقف/کفِ در راه
  }
}

const BAR: Record<SrDir, string> = {
  bull: "🟩 🟩 🟩 🟩 🟩",
  bear: "🟥 🟥 🟥 🟥 🟥",
  flat: "🟨 🟨 🟨 🟨 🟨",
};

const ARROW: Record<SrDir, string> = { bull: "🟩 ▲", bear: "🟥 ▼", flat: "🟨 ◎" };

/** چیپِ شناساییِ سریعِ نوعِ منطقه — با نقشِ عملی (شکسته = سدِ آن‌سو) */
const zoneChip = (z: SrZone): string => (effectiveRole(z) === "support" ? "🛡" : "🧱");

/** سطرِ «نقش فعلی» — صادق درباره‌ی وضعیتِ شکست/تغییرِ نقش */
function roleStateFa(z: SrZone): string {
  if (z.broken_dir === "below") return srRoleStateLabel.supportBroken;
  if (z.broken_dir === "above") return srRoleStateLabel.resistanceBroken;
  const w = z.role === "support" ? srRole.support : srRole.resistance;
  return z.prior_role
    ? srRoleStateLabel.priorFmt(w, z.prior_role === "support" ? srRole.support : srRole.resistance)
    : w;
}

function zoneEventMd(sym: string, tf: string, type: string, z: SrZone, candleTime: number, price: number, note: string): string {
  const dir = dirFor(type, z);
  const chip = zoneChip(z);
  return [
    `${BAR[dir]} ${chip} **${srCard.brand} · ${srEventLabel[type] ?? type}**`,
    `## ${ARROW[dir]} ${chip} ${effectiveRole(z) === "support" ? srRole.support : srRole.resistance} · ${sym}/USDT · ${toFa(tf)}`,
    srCard.header,
    srCard.align,
    srCard.eventRow(type),
    srCard.zoneRow(priceFa(z.lower), priceFa(z.upper)),
    srCard.confirmPriceRow(priceFa(price)),
    srCard.currentRoleRow(roleStateFa(z)),
    srCard.reactionsRow(toFa(String(z.reactions.length))),
    srCard.zoneStateRow(lifecycleFa(z.lifecycle)),
    srCard.confirmTimeRow(Math.floor(candleTime / 1000)),
    srCard.chartSlot,
    srCard.eventFooter(note),
  ].join("\n");
}

function extremesMd(sym: string, type: string, price: number, level: number, note: string): string {
  const dir = dirFor(type);
  return [
    `${BAR[dir]} 🏔 **${srCard.brand} · ${srCard.historicalEvent}**`,
    `## ${ARROW[dir]} ${sym}/USDT — ${type}`,
    srCard.header,
    srCard.align,
    srCard.eventRow(type),
    srCard.levelRow(priceFa(level)),
    srCard.currentPriceRow(priceFa(price)),
    srCard.distanceRow(pctShort((Math.abs(price - level) / (level || 1)) * 100)),
    srCard.coverageRow(),
    srCard.chartSlot,
    srCard.extremesFooter(note),
  ].join("\n");
}

function lifecycleFa(lc: string): string {
  return srLifecycleLabel[lc] ?? srLifecycleDefault;
}

/** برای پنل‌های بیرونِ موتور — وضعیتِ منطقه به فارسی */
export function srLifecycleFa(lc: string): string {
  return lifecycleFa(lc);
}
