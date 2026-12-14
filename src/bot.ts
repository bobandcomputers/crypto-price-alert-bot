import { Bot, InputFile, type Api, type Context } from "grammy";
import { scoutSummary } from "./ai/messages.ts";
import { ownerId } from "./access.ts";
import { ownerCommands, registerPrivate } from "./private.ts";
import type { Env } from "./types.ts";
import { fa, maCardTexts, consSummaryLines, consSummaryAtrLines, alertDesc } from "./texts/fa.ts";
import {
  ensureUser,
  getSettings,
  watchlistOf,
  watchlistAdd,
  watchlistRemove,
  createAlert,
  activeAlertsOf,
  deleteAlert,
  deleteAlertGroup,
  setAlertStatus,
  patchSettings,
  getAlert,
  type AlertRow,
  type Settings,
  cacheGet,
  cachePut,
  scoutEnabled,
  scoutSetEnabled,
  scoutSymbolsOf,
  scoutSymbolAdd,
  scoutSymbolRemove,
} from "./db.ts";
import { resolveSymbol, tickerPrice, stats24h, klines, closedCandles } from "./market/kucoin.ts";
import { renderCandleChart } from "./market/chart.ts";
import { chartThemeId, chartThemeLabel } from "./market/themes.ts";
import { ma as computeMa } from "./indicators/ma.ts";
import { DEFAULTS, isTf } from "./defaults.ts";
import { splitArgs, parseDirection, parseTarget, isWatchlistToken, parseMaTypePeriod, lat, type Direction } from "./parsers.ts";
import { Keys } from "./keyboards.ts";
import { priceFa, priceEn, toFa, tehranClock, moveMark, pctShort, rtlFix } from "./format.ts";
import { srSnapshot, srLifecycleFa, SR_CATEGORIES, SR_TFS, renderSrPanelChart, whereIsPrice, priceChartZones } from "./sr/engine.ts";
import { effectiveRole } from "./sr/core.ts";
import { loadSrPrefs, saveSrPrefs, loadZones } from "./sr/state.ts";
import {
  priceTargetDescription,
  renderAlertMarkdown,
  richAlertCreated,
  richRiskResult,
  richLevResult,
  describeAlert,
} from "./alerts/rich.ts";
import { pickLevTier, LEV_MAX, LEV_COMFORT } from "./leverage.ts";
import { plainFromRich } from "./alerts/dispatch.ts";
import {
  buttonRows,
  sectionPriceMd,
  hubHomeMd,
  hubPriceMd,
  myAlertsMd,
  quickPriceMd,
  quickConsMd,
  quickMaMd,
  hubSrMd,
  watchlistMd,
  scoutPanelMd,
  alertsPanelMd,
  pricesMd,
  settingsPanelMd,
  settingsPickerMd,
  srPanelMd,
  srPrefsPanelMd,
  wherePanelMd,
  alertControlsPanelMd,
  type ConsPanelStatus,
} from "./panels.ts";
import { activeConsolidationsOf } from "./cons/state.ts";
import { loadNotifyPrefs, saveNotifyPrefs, type NotifyKey } from "./notify.ts";
import {
  WIZ_HOOKS,
  wizAnswer,
  wizCancel,
  wizIsFlow,
  wizLoad,
  wizStart,
  wizText,
  type WizSend,
  type WizState,
} from "./wizard.ts";
import { helpRootMd, helpTopicMd, HELP_TOPICS } from "./help.ts";

const MAX_ALERTS = 30;

// ---------- Context با env ----------

interface MyCtx extends Context {
  env: Env;
}

let cached: { env: Env; bot: Bot<MyCtx> } | null = null;

export function getBot(env: Env): Bot<MyCtx> {
  if (cached?.env === env) return cached.bot;
  const bot = new Bot<MyCtx>(env.BOT_TOKEN);
  register(bot, env);
  cached = { env, bot };
  return bot;
}

export async function initBot(env: Env): Promise<Bot<MyCtx>> {
  const bot = getBot(env);
  await bot.init();
  return bot;
}

/** توضیح دستورها به فارسی — پس از /init و در نخستین آپدیت ص زده می‌شود */
export async function registerCommandDescriptions(bot: Bot<MyCtx>, env: Env) {
  const commands = [
    { command: "start", description: fa.bot.cmd.start },
    { command: "price", description: fa.bot.cmd.price },
    { command: "alert", description: fa.bot.cmd.alert },
    { command: "consolidation", description: fa.bot.cmd.consolidation },
    { command: "ma", description: fa.bot.cmd.ma },
    { command: "risk", description: fa.bot.cmd.risk },
    { command: "lev", description: fa.bot.cmd.lev },
    { command: "sr", description: fa.bot.cmd.sr },
    { command: "where", description: fa.bot.cmd.where },
    { command: "watchlist", description: fa.bot.cmd.watchlist },
    { command: "alerts", description: fa.bot.cmd.alerts },
    { command: "prices", description: fa.bot.cmd.prices },
    { command: "settings", description: fa.bot.cmd.settings },
    { command: "help", description: fa.bot.cmd.help },
    { command: "myid", description: "نمایش شناسهٔ عددی تلگرام من" },
  ];

  // ⚠️ نکته‌ی مهم تلگرام: فقط ثبتِ language_code "fa" کافی نیست —
  // اگر زبانِ رابطِ اپِ کاربر فارسی نباشد، تلگرام فهرستِ «پیش‌فرض» را نشان می‌دهد.
  // پس هر دو scope را ثبت می‌کنیم تا اتوکامپلیتِ «/» برای همه کار کند.
  const jobs: Array<Promise<unknown>> = [
    // فهرستِ پیش‌فرض — همیشه نمایان، مستقل از زبانِ اپِ کاربر
    bot.api.setMyCommands(commands),
    // نسخه‌ی فارسی برای اپ‌هایی که زبانشان فارسی است
    bot.api.setMyCommands(commands, { language_code: "fa" }),
    // همه‌ی چت‌های خصوصی هم پوشش داده شود (دوباره‌آزمایی برای کلاینت‌های قدیمی)
    bot.api.setMyCommands(commands, { scope: { type: "all_private_chats" } }).catch(() => {}),
    // توضیح کوتاهِ ربات — بالای فهرستِ دستورها در اتوکامپلیت دیده می‌شود
    bot.api.setMyShortDescription(fa.bot.info.short),
    bot.api.setMyDescription(
      fa.bot.info.about
    ),
    // دکمه‌ی ☰ کنار جعبه‌ی تایپ → فهرستِ دستورها را همیشه در دسترس می‌گذارد
    bot.api.setChatMenuButton({ menu_button: { type: "commands" } }),
  ];

  const owner = ownerId(env);
  if (owner) jobs.push(bot.api.setMyCommands([...commands, ...ownerCommands], { scope: { type: "chat", chat_id: owner } }));
  const results = await Promise.allSettled(jobs);
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length > 0) {
    for (const f of failed) {
      const reason = (f as PromiseRejectedResult).reason;
      console.error("registerCommandDescriptions failed:", reason instanceof Error ? reason.message : String(reason));
    }
  } else {
    console.log("setMyCommands (default + fa) + descriptions + menu ok");
  }
}

// ---------- لایه Rich ----------

/** ارسال Rich Message با افزودن خودکار chat_id + fallback پیام ساده */
async function replyRich(ctx: MyCtx, markdown: string, other?: { reply_markup?: unknown }): Promise<void> {
  try {
    await ctx.replyWithRichMessage({ markdown: rtlFix(markdown), is_rtl: true }, other as never);
  } catch (err) {
    console.error("rich reply failed, fallback:", err instanceof Error ? err.message : err);
    try {
      await ctx.reply(plainFromRich(rtlFix(markdown)), other as never);
    } catch {
      /* بی‌خیال */
    }
  }
}

/** ویرایشِ متنِ Rich — پنل‌ها بعد از هر تغییر همین‌جا تازه می‌شوند؛ false = ویرایش نشد (تماس‌گیرنده جایگزین می‌چیند) */
async function editRich(ctx: MyCtx, markdown: string): Promise<boolean> {
  try {
    await ctx.editMessageText({ markdown: rtlFix(markdown), is_rtl: true } as never);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // محتوای یکسان (مثلاً دو بار زدنِ «برگردیم») خطا نیست — بی‌صدا رد شو
    if (msg.includes("message is not modified")) return true;
    console.error("rich edit failed:", msg);
    return false;
  }
}

/** هشدارِ ساخته‌شده → نمادش خودکار به واچ‌لیست کاربر اضافه می‌شود */
async function ensureWatched(env: Env, tgId: number, base: string): Promise<void> {
  try {
    await watchlistAdd(env, tgId, base);
  } catch (err) {
    console.error("watchlist auto-add failed:", err instanceof Error ? err.message : err);
  }
}

// ---------- پنل‌های اشتراکی ----------

async function sendAlertsPanel(ctx: MyCtx): Promise<void> {
  const alerts = await activeAlertsOf(ctx.env, ctx.from!.id, true);
  await replyRich(ctx, myAlertsMd(alerts));
}

async function refreshAlertsPanel(ctx: MyCtx): Promise<void> {
  const alerts = await activeAlertsOf(ctx.env, ctx.from!.id, true);
  await editRich(ctx, myAlertsMd(alerts));
}

function watchlistText(list: string[]): string {
  return watchlistMd(list);
}

// ---------- سیگنال اوتومات — پنل ----------

async function scoutText(c: MyCtx): Promise<string> {
  const tgId = c.from!.id;
  const [enabled, symbols] = await Promise.all([
    scoutEnabled(c.env, tgId),
    scoutSymbolsOf(c.env, tgId),
  ]);
  return scoutPanelMd(enabled, symbols, enabled ? await scoutSummary(c.env, symbols) : undefined);
}

async function openScoutPanel(c: MyCtx): Promise<void> {
  await replyRich(c, await scoutText(c));
}

async function openScoutPanelEdit(c: MyCtx): Promise<void> {
  await editRich(c, await scoutText(c));
}

/** وضعیتِ لحظه‌ایِ کانسولیدیشنِ کاربر — رصدِ خودکار (جعبه‌های تازه) + هشدارهای دستیِ در انتظار */
async function consPanelStatus(env: Env, tgId: number): Promise<ConsPanelStatus> {
  const [auto, alerts, s] = await Promise.all([
    activeConsolidationsOf(env, tgId),
    activeAlertsOf(env, tgId, true),
    getSettings(env, tgId),
  ]);
  return {
    auto: auto.map((a) => ({ symbol: a.symbol, tf: a.tf, low: a.box_low, high: a.box_high })),
    manual: alerts.filter((a) => a.type === "consolidation").map((a) => a.symbol),
    autoOn: !!s.cons_auto,
  };
}

// ---------- ویزاردِ گام‌به‌گام (wiz:*) — موتور در src/wizard.ts ----------

type Pending = { k: "ma_period" } | WizState;

const wizSend = (c: MyCtx): WizSend => (md) => replyRich(c, md);

/** پاسخِ دکمهٔ ویزارد (یا سازگارِ maf:*) — با بررسیِ جریانِ فعال */
async function wizOnAnswer(c: MyCtx, flow: string, step: string, value: string): Promise<void> {
  const st = await wizLoad({ env: c.env, tgId: c.from!.id });
  if (!st || st.flow !== flow) return void (await replyRich(c, fa.bot.expired));
  await wizAnswer({ env: c.env, tgId: c.from!.id, ctx: c }, st, step, value, wizSend(c));
}

/** ثبتِ نهاییِ جریانِ MA — touch یا بریک‌اوتِ پرحجم */
async function wizFinishMa(c: MyCtx, a: Record<string, string>): Promise<void> {
  const [sym, tf, ma, kind] = [a.sym, a.tf, a.ma, a.kind];
  const [maType, periodStr] = (ma ?? "").split(":");
  const maPeriod = Number(periodStr);
  if (!sym || !tf || !maType || !Number.isInteger(maPeriod) || maPeriod < 2) return void (await replyRich(c, fa.bot.expired));
  if (await hitAlertLimit(c.env, c.from!.id)) return void (await replyRich(c, fa.errors.tooManyAlerts));
  const volx = kind === "volx";
  const id = await createAlert(c.env, {
    tg_id: c.from!.id,
    chat_id: c.chat!.id,
    type: "ma",
    symbol: sym,
    direction: volx ? "any" : "above",
    target: null,
    target2: null,
    tf,
    params: volx
      ? { maType: maType as "ema" | "sma", maPeriod, mode: "cross_volume", volMult: 1.5, volWindow: 20, confirm: 1 }
      : { maType: maType as "ema" | "sma", maPeriod, mode: "touch" },
    group_tag: null,
  });
  await ensureWatched(c.env, c.from!.id, sym);
  await replyRich(
    c,
    renderAlertMarkdown({
      title: fa.rich.maCreated(sym),
      rows: maCardTexts.rows(volx ? "cross_volume" : "touch", "above", maType, maPeriod, tf),
      alertId: id,
      details: volx ? [fa.bot.symKucoin(sym), fa.bot.typeVolx] : [fa.bot.symKucoin(sym), fa.bot.typeTouch],
    })
  );
}

/** ثبتِ نهاییِ هشدارِ قیمت — بالاتر/پایین‌تر (درصدی یا دقیق) و ورود/خروج از بازه */
async function wizFinishPalert(c: MyCtx, a: Record<string, string>): Promise<void> {
  const sym = a.sym;
  const kind = a.kind ?? "";
  if (!sym || !kind) return void (await replyRich(c, fa.bot.expired));
  if (await hitAlertLimit(c.env, c.from!.id)) return void (await replyRich(c, fa.errors.tooManyAlerts));
  const now = await tickerPrice(c.env, sym);
  if (!(now > 0)) return void (await replyRich(c, fa.errors.generic));

  // شاخهٔ بازه — ورود (inside) یا خروج (outside) از بازهٔ lo–hi
  if (kind === "in" || kind === "out") {
    const lo = Number(a.lo);
    const hi = Number(a.hi);
    if (!(lo > 0) || !(hi > 0) || lo === hi) return void (await replyRich(c, fa.panels.wizPalertValBad));
    const target = Math.min(lo, hi);
    const target2 = Math.max(lo, hi);
    const direction = kind === "in" ? "inside" : "outside";
    const id = await createAlert(c.env, {
      tg_id: c.from!.id,
      chat_id: c.chat!.id,
      type: "price",
      symbol: sym,
      direction,
      target,
      target2,
      tf: "1m",
      params: {},
      group_tag: null,
    });
    await ensureWatched(c.env, c.from!.id, sym);
    const alertRow = {
      id, tg_id: c.from!.id, chat_id: c.chat!.id, type: "price", symbol: sym,
      direction, target, target2, tf: "1m", params: {}, group_tag: null,
      status: "active", created_at: "", fired_at: null,
    } as const;
    const cond = kind === "in"
      ? alertDesc.inRange(priceFa(target), priceFa(target2))
      : alertDesc.outRange(priceFa(target), priceFa(target2));
    return void (await replyRich(c, richAlertCreated(alertRow as never, cond, now)));
  }

  // شاخهٔ بالا/پایین — درصدی از قیمتِ لحظه یا قیمتِ دقیق
  const dir = kind === "below" ? "below" : "above";
  const val = a.val ?? "";
  if (!val) return void (await replyRich(c, fa.bot.expired));
  let target: number;
  let pct: number | null = null;
  if (val.endsWith("%")) {
    pct = Number(val.slice(0, -1));
    target = round(dir === "above" ? now * (1 + pct / 100) : now * (1 - pct / 100));
  } else {
    target = Number(val);
  }
  if (!(target > 0)) return void (await replyRich(c, fa.panels.wizPalertValBad));
  const params = pct ? { pct, basePrice: now } : {};
  const id = await createAlert(c.env, {
    tg_id: c.from!.id,
    chat_id: c.chat!.id,
    type: "price",
    symbol: sym,
    direction: dir,
    target,
    target2: null,
    tf: "1m",
    params,
    group_tag: null,
  });
  await ensureWatched(c.env, c.from!.id, sym);
  const alertRow = {
    id,
    tg_id: c.from!.id,
    chat_id: c.chat!.id,
    type: "price",
    symbol: sym,
    direction: dir,
    target,
    target2: null,
    tf: "1m",
    params,
    group_tag: null,
    status: "active",
    created_at: "",
    fired_at: null,
  } as const;
  await replyRich(
    c,
    richAlertCreated(
      alertRow as never,
      fa.bot.qaTarget(dir === "above" ? alertDesc.dirAbove : alertDesc.dirBelow, priceFa(target), dir === "above" ? "+" : "−", priceFa(now)),
      now
    )
  );
}

/** ثبتِ نهاییِ کانسولیدیشنِ دستی برای یک نماد — تایم‌فریم از تنظیمات؛ عرضِ درصدی یا ATR */
async function wizFinishCons(c: MyCtx, a: Record<string, string>): Promise<void> {
  const sym = a.sym;
  const hours = Number(a.hours);
  const pctRaw = a.pct ?? "";
  const atrMatch = pctRaw.match(/^atr:(\d+(?:\.\d+)?)$/);
  const atrMult = atrMatch ? Number(atrMatch[1]) : null;
  const pct = Number(pctRaw);
  if (!sym || !Number.isFinite(hours) || (!atrMult && !Number.isFinite(pct))) return void (await replyRich(c, fa.bot.expired));
  if (await hitAlertLimit(c.env, c.from!.id)) return void (await replyRich(c, fa.errors.tooManyAlerts));
  const s = await getSettings(c.env, c.from!.id);
  await createAlert(c.env, {
    tg_id: c.from!.id,
    chat_id: c.chat!.id,
    type: "consolidation",
    symbol: sym,
    direction: null,
    target: null,
    target2: null,
    tf: s.tf,
    params: atrMult ? { atrMult, minHours: hours } : { rangePct: pct, minHours: hours },
    group_tag: null,
  });
  await ensureWatched(c.env, c.from!.id, sym);
  const summary = atrMult
    ? consSummaryAtrLines(s.tf, atrMult, hours)
    : consSummaryLines(s.tf, pct, hours);
  await replyRich(c, fa.rich.consCreated(sym) + summary + `\n\n` + fa.bot.consFootManage);
}

/** محاسبهٔ حجم پوزیشن — مشترک میان دستورِ /risk و ویزارد؛ فرمولِ کتاب‌ها: حجم = ریسک ÷ فاصلهٔ استاپ */
async function riskCardFor(env: Env, sym: string, distRaw: string, riskRaw: string): Promise<{ ok: true; md: string } | { ok: false; msg: string }> {
  const riskUsd = Number(riskRaw);
  if (!Number.isFinite(riskUsd) || riskUsd <= 0) return { ok: false, msg: fa.panels.wizRiskBad };
  const entry = await tickerPrice(env, sym);
  if (!(entry > 0)) return { ok: false, msg: fa.errors.generic };
  let dist: number;
  let distLabel: string;
  const pct = distRaw.match(/^(\d+(?:\.\d+)?)%$/);
  if (pct) {
    const p = Number(pct[1]);
    dist = (entry * p) / 100;
    distLabel = `${priceFa(dist)}$ (${priceFa(p)}٪)`;
  } else {
    dist = Number(distRaw);
    distLabel = `${priceFa(dist)}$`;
  }
  if (!(dist > 0)) return { ok: false, msg: fa.panels.wizRiskDistBad };
  const size = riskUsd / dist;
  const notional = size * entry;
  return {
    ok: true,
    md: richRiskResult(sym, entry, distLabel, riskUsd, size, notional, entry - dist, entry + dist),
  };
}

/** ثبتِ نهاییِ ویزاردِ محاسبهٔ حجم */
async function wizFinishRisk(c: MyCtx, a: Record<string, string>): Promise<void> {
  if (!a.sym || !a.dist || !a.risk) return void (await replyRich(c, fa.bot.expired));
  const r = await riskCardFor(c.env, a.sym, a.dist, a.risk);
  return void (await replyRich(c, r.ok ? r.md : r.msg));
}

/** محاسبهٔ اهرم از حجم (تتر) — مشترک میان /lev و ویزارد: کمترین پلهٔ ≥ اهرمِ لازم، با سقفِ امنِ ربات */
function levCardFor(sizeRaw: string, marginRaw: string): { ok: true; md: string } | { ok: false; msg: string } {
  const notional = Number(sizeRaw);
  const margin = Number(marginRaw);
  if (!Number.isFinite(notional) || notional <= 0) return { ok: false, msg: fa.panels.wizLevSizeBad };
  if (!Number.isFinite(margin) || margin <= 0) return { ok: false, msg: fa.panels.wizLevMarginBad };
  const rawLev = notional / margin;
  const tier = pickLevTier(rawLev);
  const note =
    rawLev < 1
      ? fa.rich.levNoNeed
      : tier == null
        ? fa.rich.levTooHigh(priceFa(Math.ceil(rawLev)))
        : tier >= LEV_COMFORT
          ? fa.rich.levComfort
          : "";
  // حالتِ بی‌نیاز/فراتر-از-سقف هم کارت کامل دارد؛ فقط پله پیشنهادی نمی‌آید
  if (tier == null && rawLev > LEV_MAX) {
    return { ok: true, md: richLevResult(notional, margin, rawLev, null, fa.rich.levTooHigh(priceFa(Math.ceil(rawLev)))) };
  }
  return { ok: true, md: richLevResult(notional, margin, rawLev, tier, note) };
}

/** ثبتِ نهاییِ ویزاردِ محاسبهٔ اهرم */
async function wizFinishLev(c: MyCtx, a: Record<string, string>): Promise<void> {
  if (!a.size || !a.margin) return void (await replyRich(c, fa.bot.expired));
  const r = levCardFor(a.size, a.margin);
  return void (await replyRich(c, r.ok ? r.md : r.msg));
}

// ثبتِ هوک‌های نهاییِ ویزارد — فریم‌ورک بعد از «done» صدا می‌زند
WIZ_HOOKS.ma = wizFinishMa;
WIZ_HOOKS.palert = wizFinishPalert;
WIZ_HOOKS.cons = wizFinishCons;
WIZ_HOOKS.risk = wizFinishRisk;
WIZ_HOOKS.lev = wizFinishLev;
WIZ_HOOKS.chart = async (c, a) => {
  if (!a.sym) return void (await replyRich(c, fa.bot.expired));
  await sendPriceChart(c, a.sym, a.tf && a.tf !== "default" ? a.tf : undefined);
};
WIZ_HOOKS.sr = async (c, a) => {
  if (!a.sym) return void (await replyRich(c, fa.bot.expired));
  if (a.view === "where") return void (await openWhere(c, a.sym));
  await openSrPanel(c, a.sym);
};

// ---------- ثبت همه بخش‌ها ----------

function register(bot: Bot<MyCtx>, env: Env) {
  registerPrivate(bot, env);
  bot.use(async (ctx, next) => {
    (ctx as MyCtx).env = env;
    if (ctx.from) {
      try {
        await ensureUser(ctx.env, { id: ctx.from.id, username: ctx.from.username, first_name: ctx.from.first_name });
      } catch (err) {
        console.error("ensureUser failed:", err instanceof Error ? err.message : err);
      }
    }
    await next();
  });

  registerCommands(bot);
  registerCallbacks(bot);
  registerTextButtons(bot);

  bot.on("message", (ctx) => replyRich(ctx as MyCtx, fa.help));
  bot.catch((err) => {
    console.error("bot error:", err.error instanceof Error ? err.error.message : err.error);
  });
}

// ---------- Commands ----------

function registerCommands(bot: Bot<MyCtx>) {
  bot.command("start", (ctx) => replyRich(ctx as MyCtx, fa.welcome, { reply_markup: Keys.physicalMain() }));
  bot.command("help", (ctx) => replyRich(ctx as MyCtx, helpRootMd(), { reply_markup: Keys.physicalMain() }));

  bot.command("price", async (ctx) => {
    const args = splitArgs(ctx.message?.text);
    if (args.length < 2) return void (await replyRich(ctx as MyCtx, fa.errors.needToken));
    const tfTok = args[2];
    let tf: string | undefined;
    if (tfTok) {
      const low = tfTok.toLowerCase();
      if (!isTf(low)) return void (await replyRich(ctx as MyCtx, fa.errors.badTf(tfTok)));
      tf = low;
    }
    await sendPriceChart(ctx as MyCtx, args[1], tf);
  });

  bot.command("prices", async (ctx) => sendWatchlistPrices(ctx as MyCtx));

  bot.command("alert", async (ctx) => handlePriceAlert(ctx as MyCtx));
  bot.command("consolidation", async (ctx) => handleConsolidation(ctx as MyCtx));
  bot.command("ma", async (ctx) => handleMa(ctx as MyCtx));

  // محاسبهٔ حجم پوزیشن — /risk BTC 2% 50 (فاصلهٔ استاپ درصدی یا قیمتی، ریسک به تتر)
  bot.command("risk", async (ctx) => {
    const c = ctx as MyCtx;
    const args = splitArgs(ctx.message?.text).slice(1);
    if (args.length < 3) return void (await replyRich(c, fa.errors.badRisk));
    const full = await resolveSymbol(c.env, args[0] ?? "");
    if (!full) return void (await replyRich(c, fa.errors.unknownSymbol(args[0] ?? "")));
    const sym = full.replace(/USDT$/, "");
    const r = await riskCardFor(c.env, sym, args[1] ?? "", args[2] ?? "");
    return void (await replyRich(c, r.ok ? r.md : r.msg));
  });

  // محاسبهٔ اهرم از حجم — /lev 2500 250 (حجم به تتر، مارجین به تتر)
  bot.command("lev", async (ctx) => {
    const c = ctx as MyCtx;
    const args = splitArgs(ctx.message?.text).slice(1);
    if (args.length < 2) return void (await replyRich(c, fa.errors.badLev));
    const r = levCardFor(args[0] ?? "", args[1] ?? "");
    return void (await replyRich(c, r.ok ? r.md : r.msg));
  });

  bot.command("sr", async (ctx) => {
    const args = splitArgs(ctx.message?.text);
    const raw = args[1];
    if (!raw) {
      // بدونِ نماد: خلاصه‌ی مناطقِ رتبه‌دارِ همه‌ی واچ‌لیست از آمارِ ذخیره‌شده (بدونِ fetch تازه)
      const syms = await watchlistOf(ctx.env, ctx.from!.id);
      if (syms.length === 0) return void (await replyRich(ctx, fa.errors.watchlistEmpty));
      const lines: string[] = [fa.bot.srWl.title, ""];
      for (const sym of syms.slice(0, 8)) {
        const rows = [];
        for (const tf of SR_TFS) {
          const zs = await loadZones(ctx.env, sym, tf);
          for (const z of zs.slice(0, 2)) {
            rows.push(fa.bot.srWl.row(toFa(tf), effectiveRole(z) === "support" ? fa.panels.zoneSupport : fa.panels.zoneResist, priceFa(z.lower), priceFa(z.upper), priceFa((z as unknown as { score?: number }).score ?? 0), srLifecycleFa(z.lifecycle)));
          }
        }
        lines.push(`**${sym}/USDT**`, ...rows, "");
      }
      lines.push(fa.bot.srWl.foot);
      await replyRich(ctx, lines.join("\n"));
      return;
    }
    const sym = await resolveSymbol(ctx.env, raw);
    if (!sym) return void (await replyRich(ctx, fa.errors.unknownSymbol(raw)));
    await openSrPanel(ctx as MyCtx, sym);
  });

  bot.command("where", async (ctx) => {
    const args = splitArgs(ctx.message?.text).slice(1);
    if (args.length === 0) {
      return void (
        await replyRich(ctx as MyCtx, fa.bot.whereHint)
      );
    }
    const sym = await resolveSymbol(ctx.env, args[0]);
    if (!sym) return void (await replyRich(ctx as MyCtx, fa.errors.unknownSymbol(args[0])));
    await openWhere(ctx as MyCtx, sym);
  });

  bot.command("watchlist", async (ctx) => {
    const args = splitArgs(ctx.message?.text).slice(1);
    const sub = args[0]?.toLowerCase();
    if (sub === "remove") {
      for (const raw of args.slice(1)) {
        const sym = await resolveSymbol(ctx.env, raw);
        if (sym) await watchlistRemove(ctx.env, ctx.from!.id, sym);
        else await replyRich(ctx, fa.errors.unknownSymbol(raw));
      }
      const list2 = await watchlistOf(ctx.env, ctx.from!.id);
      return void (await replyRich(ctx, watchlistText(list2)));
    }

    const adds = sub === "add" ? args.slice(1) : args;
    if (adds.length > 0) {
      for (const raw of adds) {
        const sym = await resolveSymbol(ctx.env, raw);
        if (!sym) {
          await replyRich(ctx, fa.errors.unknownSymbol(raw));
          continue;
        }
        await watchlistAdd(ctx.env, ctx.from!.id, sym);
        await replyRich(ctx, fa.watchlist.added(sym));
      }
      return;
    }

    const list = await watchlistOf(ctx.env, ctx.from!.id);
    await replyRich(ctx, watchlistText(list));
  });

  bot.command("alerts", async (ctx) => sendAlertsPanel(ctx as MyCtx));

  bot.command("settings", async (ctx) => {
    const s = await getSettings(ctx.env, ctx.from!.id);
    await replyRich(ctx, settingsPanelMd(s));
  });
}

/** قیمت لحظه‌ای + چارت زنده — مشترک بین دستور /price و دکمه‌های بخش قیمت */
export async function sendPriceChart(ctx: MyCtx, rawSym: string, tf?: string): Promise<void> {
  const symbol = await resolveSymbol(ctx.env, rawSym);
  if (!symbol) return void (await replyRich(ctx, fa.errors.unknownSymbol(rawSym)));
  const s = await getSettings(ctx.env, ctx.from!.id);
  const interval = tf ?? s.tf;

  await ctx.api.sendChatAction(ctx.chat!.id, "upload_photo").catch(() => {});
  try {
    const candles = await klines(ctx.env, symbol, interval, DEFAULTS.chart.candles + DEFAULTS.chart.maPeriod + 10);
    const [price, st] = await Promise.all([tickerPrice(ctx.env, symbol), stats24h(ctx.env, symbol)]);
    // نواحیِ S/R — همهٔ مناطقِ مهمِ همین تایم‌فریم با رنگِ نقشِ خودشان (سبز/قرمز) روی کل چارت
    const zoneOverlays = s.sr_zones ? await priceChartZones(ctx.env, symbol, interval, closedCandles(candles)) : [];
    const drawn = candles.slice(-DEFAULTS.chart.candles);
    const maSeries = computeMa(s.ma_type, candles.map((k) => k.close), Math.min(s.ma_period, 200));
    const maOnDrawn = maSeries.slice(-DEFAULTS.chart.candles);
    const maRaw = maSeries[maSeries.length - 1];
    const lastMa: number | null = typeof maRaw === "number" && Number.isFinite(maRaw) ? maRaw : null;
    const display = `${symbol}/USDT`;
    const png = await renderCandleChart(drawn, {
      symbol: display,
      interval: interval.toUpperCase(),
      maSeries: maOnDrawn,
      maLabel: `${s.ma_type.toUpperCase()}(${s.ma_period})`,
      theme: chartThemeId(s.theme),
      zones: zoneOverlays,
    });

    const pct = st.priceChangePercent;
    const up = pct >= 0;
    const hasMa = lastMa != null && Number.isFinite(lastMa) && lastMa > 0 && price > 0;
    const maUp = hasMa && price >= lastMa;
    const maDist = hasMa ? Math.abs((price - lastMa) / lastMa) * 100 : 0;
    const maTxt = hasMa
      ? `${moveMark(price - lastMa)} ${pctShort(maDist)} ${maUp ? fa.bot.pricePanel.maPosAbove : fa.bot.pricePanel.maPosBelow}`
      : "—";

    const md =
      `## 💰 ${symbol}/USDT\n\n` +
      fa.bot.pricePanel.chartRow(display) +
      fa.bot.pricePanel.tableHead +
      fa.bot.pricePanel.rowCur(priceFa(price)) +
      fa.bot.pricePanel.rowChg(moveMark(pct), pctShort(pct), up ? fa.bot.pricePanel.grew : fa.bot.pricePanel.fell) +
      fa.bot.pricePanel.rowRange(priceFa(st.lowPrice), priceFa(st.highPrice)) +
      fa.bot.pricePanel.rowMa(`${s.ma_type.toUpperCase()}(${toFa(String(s.ma_period))})`, maTxt) +
      fa.bot.pricePanel.rowChartTf(toFa(interval)) +
      (s.sr_zones ? fa.bot.pricePanel.rowZones(zoneOverlays.filter((z) => z.kind === "support").length, zoneOverlays.filter((z) => z.kind === "resistance").length) : "") +
      fa.bot.pricePanel.foot(tehranClock(Date.now()));

    const quickKb = {
      inline_keyboard: [
        [
          { text: fa.bot.pricePanel.qaUp, callback_data: `qa:pu:${symbol}` },
          { text: fa.bot.pricePanel.qaDown, callback_data: `qa:pd:${symbol}` },
        ],
        [{ text: fa.panels.btnWlAdd(symbol), callback_data: `wl:add:${symbol}` }],
      ],
    };

    // Rich: عنوان + چارت + جدول + دکمه‌ها در «یک» پیام
    try {
      await (ctx as MyCtx).replyWithRichMessage({
        markdown: rtlFix(md),
        media: [{ id: "CHART", media: { type: "photo", media: new InputFile(png, `${symbol}_${interval}.png`) } }],
        is_rtl: true,
      } as never, { reply_markup: quickKb } as never);
    } catch {
      // اگر Rich با مدیا پشتیبانی نشد — مسیرِ قدیمیِ عکس+caption
      const caption =
        `<b>${display}</b>\n` +
        fa.bot.pricePanel.capHead(`${up ? "🟩 ▲" : "🟥 ▼"}`, priceEn(price), priceFa(price), pctShort(pct)) +
        fa.bot.pricePanel.capRange(priceEn(st.lowPrice), priceEn(st.highPrice)) +
        fa.bot.pricePanel.capTf(toFa(interval), `${s.ma_type.toUpperCase()}(${toFa(String(s.ma_period))})`) +
        fa.bot.pricePanel.capClock(tehranClock(Date.now()));
      return void (await ctx.replyWithPhoto(new InputFile(png, `${symbol}_${interval}.png`), {
        caption,
        parse_mode: "HTML",
        reply_markup: quickKb,
      }));
    }
  } catch (err) {
    console.error("price/chart error:", err instanceof Error ? err.message : err);
    return void (await replyRich(ctx, fa.errors.generic));
  }
}

/** قیمتِ متنی برای همه‌ی کوین‌های واچ‌لیست — جدولِ زیبا با ۲۴سِ رنگی */
export async function sendWatchlistPrices(ctx: MyCtx): Promise<void> {
  const wl = await watchlistOf(ctx.env, ctx.from!.id);
  if (wl.length === 0) {
    return void (await replyRich(ctx, fa.rich.pricesTitle + `\n\n` + fa.rich.pricesEmpty + `\n\n` + buttonRows([[{ label: fa.bot.pricePanel.btnOpenWl, data: "wl:open" }]])));
  }
  const rows: Array<{ sym: string; price: number; pct: number }> = [];
  for (const sym of wl) {
    try {
      const [p, st] = await Promise.all([tickerPrice(ctx.env, sym), stats24h(ctx.env, sym)]);
      rows.push({ sym, price: p, pct: st.priceChangePercent });
    } catch (err) {
      console.error(`price fetch failed for ${sym}:`, err instanceof Error ? err.message : err);
      rows.push({ sym, price: NaN, pct: 0 });
    }
  }
  await replyRich(
    ctx,
    pricesMd(rows) +
      `\n\n` +
      rows
        .filter((r) => Number.isNaN(r.price))
        .map((r) => fa.bot.priceFail(r.sym))
        .join("\n")
  );
}

// ---------- هشدار قیمت ----------

async function handlePriceAlert(ctx: MyCtx): Promise<void> {
  const args = splitArgs(ctx.message?.text).slice(1);
  if (args.length === 0) {
    await replyRich(ctx, fa.errors.badAlert);
    return;
  }
  if (await hitAlertLimit(ctx.env, ctx.from!.id)) {
    await replyRich(ctx, fa.errors.tooManyAlerts);
    return;
  }

  const symTok = args[0];
  let symbols: string[];

  if (isWatchlistToken(symTok)) {
    const wl = await watchlistOf(ctx.env, ctx.from!.id);
    if (wl.length === 0) return void (await replyRich(ctx, fa.errors.watchlistEmpty));
    symbols = wl;
  } else {
    const sym = await resolveSymbol(ctx.env, symTok);
    if (!sym) return void (await replyRich(ctx, fa.errors.unknownSymbol(symTok)));
    symbols = [sym];
  }

  let dirTok: string | undefined;
  let valTok: string | undefined;
  for (const a of args.slice(1)) {
    if (parseDirection(a)) dirTok = a;
    else if (lat(a).match(/^[\d.,]+%?(-[\d.,]+%?)?(k|m)?$/)) valTok = a.replace(/,/g, "");
  }
  if (!valTok) {
    await replyRich(ctx, fa.errors.badAlert);
    return;
  }
  const direction = parseDirection(dirTok);
  const target = parseTarget(valTok);
  if (!target) {
    await replyRich(ctx, fa.errors.badAlert);
    return;
  }

  const group = symbols.length > 1 ? `wl-${Date.now()}` : null;

  for (const symbolFull of symbols) {
    const symbol = symbolFull.replace(/USDT$/, "");
    try {
      if (await hitAlertLimit(ctx.env, ctx.from!.id)) break;
      const now = await tickerPrice(ctx.env, symbolFull);

      let dir: Direction;
      let v1: number;
      let v2: number | null = null;
      let pct: number | undefined;

      if (target.kind === "range") {
        dir = direction === "outside" ? "outside" : "inside";
        v1 = target.v1;
        v2 = target.v2 ?? null;
      } else if (target.kind === "pct") {
        const d: "above" | "below" = direction === "below" ? "below" : "above";
        dir = d;
        pct = target.v1;
        v1 = round(d === "above" ? now * (1 + target.v1 / 100) : now * (1 - target.v1 / 100));
      } else {
        const d: "above" | "below" = direction === "below" ? "below" : "above";
        dir = d;
        v1 = target.v1;
      }

      const id = await createAlert(ctx.env, {
        tg_id: ctx.from!.id,
        chat_id: ctx.chat!.id,
        type: "price",
        symbol,
        direction: dir,
        target: v1,
        target2: v2 ?? null,
        tf: "1m",
        params: { pct, basePrice: pct != null ? now : undefined },
        group_tag: group,
      });
      await ensureWatched(ctx.env, ctx.from!.id, symbol);

      const synthetic: AlertRow = {
        id,
        tg_id: ctx.from!.id,
        chat_id: ctx.chat!.id,
        type: "price",
        symbol,
        direction: dir,
        target: v1,
        target2: v2,
        tf: "1m",
        params: { pct, basePrice: pct != null ? now : undefined },
        group_tag: group,
        status: "active",
        created_at: "",
        fired_at: null,
      };

      await replyRich(
        ctx,
        renderAlertMarkdown({
          title: fa.rich.priceCreated(symbol),
          rows: [
            [fa.rich.rowCond, `**${priceTargetDescription(synthetic)}**`],
            [fa.bot.priceAtCreate, `**${priceFa(now)}$**`],
            ["تایم‌فریم", fa.rich.tfInstant],
          ],
          alertId: id,
          details: [fa.bot.symKucoin(symbol), fa.bot.typePrice],
        })
      );
    } catch (err) {
      console.error("alert create failed:", err instanceof Error ? err.message : err);
      await replyRich(ctx, fa.errors.generic);
    }
  }
}

async function hitAlertLimit(env: Env, tgId: number): Promise<boolean> {
  const rows = await activeAlertsOf(env, tgId, false);
  return rows.length >= MAX_ALERTS;
}

function round(v: number): number {
  if (Math.abs(v) >= 1000) return Math.round(v * 100) / 100;
  return Number(v.toPrecision(6));
}

// ---------- تثبیت ----------

async function handleConsolidation(ctx: MyCtx): Promise<void> {
  const args = splitArgs(ctx.message?.text).slice(1);
  if (args.length === 0) {
    await replyRich(ctx, fa.errors.badConsolidation);
    return;
  }

  const s = await getSettings(ctx.env, ctx.from!.id);
  let symbols: string[];

  if (isWatchlistToken(args[0])) {
    const wl = await watchlistOf(ctx.env, ctx.from!.id);
    if (wl.length === 0) return void (await replyRich(ctx, fa.errors.watchlistEmpty));
    symbols = wl;
  } else {
    const sym = await resolveSymbol(ctx.env, args[0]);
    if (!sym) return void (await replyRich(ctx, fa.errors.unknownSymbol(args[0])));
    symbols = [sym];
  }

  let rangePct = s.consolid_pct;
  let minHours = s.consolid_hours;
  let tf = s.tf;
  for (const a of args.slice(1)) {
    const low = a.toLowerCase();
    if (low.endsWith("%")) {
      const p = Number(low.slice(0, -1));
      if (Number.isFinite(p) && p > 0 && p <= 50) rangePct = p;
    } else if (/^\d+(\.\d+)?[mhd]$/.test(low)) {
      minHours = toHours(low);
    } else if (isTf(low)) {
      tf = low;
    }
  }

  const group = symbols.length > 1 ? `cons-${Date.now()}` : null;
  for (const symbolFull of symbols) {
    if (await hitAlertLimit(ctx.env, ctx.from!.id)) break;
    await createAlert(ctx.env, {
      tg_id: ctx.from!.id,
      chat_id: ctx.chat!.id,
      type: "consolidation",
      symbol: symbolFull.replace(/USDT$/, ""),
      direction: null,
      target: null,
      target2: null,
      tf,
      params: { rangePct, minHours },
      group_tag: group,
    });
    await ensureWatched(ctx.env, ctx.from!.id, symbolFull.replace(/USDT$/, ""));
  }
  await replyRich(
    ctx,
    fa.rich.consCreated(symbols.length > 1 ? fa.bot.wlName : symbols[0].replace(/USDT$/, "")) +
      consSummaryLines(tf, rangePct, minHours) +
      `\n\n` +
      fa.bot.consFootOnce
  );
}

function toHours(tok: string): number {
  const t = tok.toLowerCase();
  const n = Number(t.slice(0, -1));
  if (t.endsWith("d")) return n * 24;
  if (t.endsWith("m")) return Math.max(0.25, n / 60);
  return n;
}

// ---------- میانگین متحرک ----------

async function handleMa(ctx: MyCtx): Promise<void> {
  const args = splitArgs(ctx.message?.text).slice(1);
  if (args.length === 0) {
    await replyRich(ctx, fa.errors.badMa);
    return;
  }
  if (await hitAlertLimit(ctx.env, ctx.from!.id)) {
    await replyRich(ctx, fa.errors.tooManyAlerts);
    return;
  }

  const s = await getSettings(ctx.env, ctx.from!.id);
  const symbolFull = await resolveSymbol(ctx.env, args[0]);
  if (!symbolFull) return void (await replyRich(ctx, fa.errors.unknownSymbol(args[0])));
  const symbol = symbolFull.replace(/USDT$/, "");

  let direction: "above" | "below" = "above";
  let tf = s.ma_tf;
  let type: "ema" | "sma" = s.ma_type;
  let period = s.ma_period;
  let mode: "cross" | "touch" = "cross";

  // همه‌ی توکن‌های بعد از نماد یک‌جا می‌خوانند — ترتیب آزاد است:
  // touch/تاچ · هر جهت · هر تایم‌فریمِ معتبر · بقیه = توکن‌های MA («sma 100» یا «EMA(66)»)
  const maToks: string[] = [];
  for (const raw of args.slice(1)) {
    const a = lat(raw).toLowerCase();
    if (a === "touch" || a === fa.bot.maParse.touch || a === fa.bot.maParse.touchWord) mode = "touch";
    else if (["above", fa.bot.maParse.up, fa.bot.maParse.upAlt, ">", "+"].includes(a)) direction = "above";
    else if (["below", fa.bot.maParse.down, fa.bot.maParse.downAlt, "<"].includes(a)) direction = "below";
    else if (isTf(a)) tf = a;
    else maToks.push(lat(raw));
  }
  if (maToks.length > 0) {
    const parsed = parseMaTypePeriod(maToks);
    if (parsed) {
      type = parsed.type;
      period = parsed.period;
    }
  }

  const id = await createAlert(ctx.env, {
    tg_id: ctx.from!.id,
    chat_id: ctx.chat!.id,
    type: "ma",
    symbol,
    direction,
    target: null,
    target2: null,
    tf,
    params: mode === "touch" ? { maType: type, maPeriod: period, mode: "touch" } : { maType: type, maPeriod: period, confirm: 1 },
    group_tag: null,
  });
  await ensureWatched(ctx.env, ctx.from!.id, symbol);

  await replyRich(
    ctx,
    renderAlertMarkdown({
      title: fa.rich.maCreated(symbol),
      rows: maCardTexts.rows(mode === "touch" ? "touch" : "cross", direction, type, period, tf),
      alertId: id,
      details:
        mode === "touch"
          ? [
              fa.bot.ma.touchExplain,
              fa.bot.symKucoin(symbol),
            ]
          : [
              fa.bot.ma.closeExplain,
              fa.bot.symKucoin(symbol),
            ],
    })
  );
}

// ---------- پنل‌های مشترکِ S/R — از دستور و دکمه‌ها ----------

/** پیش‌نمایشِ تم — چارتِ نمونهٔ BTC 4h در تمِ تازه‌ذخیره‌شده */
async function sendThemePreview(c: MyCtx, s: Settings): Promise<void> {
  try {
    const raw = await klines(c.env, "BTC", DEFAULTS.settings.tf, DEFAULTS.chart.candles + DEFAULTS.chart.maPeriod + 10);
    const drawn = (raw ?? []).slice(-DEFAULTS.chart.candles);
    if (drawn.length < 30) return;
    const maSeries = computeMa(s.ma_type, (raw ?? []).map((k) => k.close), Math.min(s.ma_period, 200));
    const png = await renderCandleChart(drawn, {
      symbol: "BTC/USDT",
      interval: DEFAULTS.settings.tf.toUpperCase(),
      maSeries: maSeries.slice(-DEFAULTS.chart.candles),
      maLabel: `${s.ma_type.toUpperCase()}(${s.ma_period})`,
      theme: chartThemeId(s.theme),
    });
    await c.replyWithRichMessage(
      {
        markdown: rtlFix(fa.settings.previewCaption(chartThemeLabel(s.theme))),
        media: [{ id: "CHART", media: { type: "photo", media: new InputFile(png, `theme_${chartThemeId(s.theme)}.png`) } }],
        is_rtl: true,
      } as never
    );
  } catch (e) {
    console.error("theme preview failed:", e instanceof Error ? e.message : e);
  }
}


/** پنلِ کاملِ /sr — با چارتِ ناحیه‌ها؛ از دستورِ /sr و دکمه‌ی srp: */
async function openSrPanel(c: MyCtx, sym: string): Promise<void> {
  await replyRich(c, fa.bot.analyzing);
  const snap = await srSnapshot(c.env, sym);
  if (!snap) return void (await replyRich(c, fa.errors.generic));
  // تمِ کاربر — اگر خواندنِ تنظیمات فلج شد، تیره
  const theme = chartThemeId(await getSettings(c.env, c.from!.id).then((s) => s.theme).catch(() => "dark"));
  // چارتِ ناحیه‌ها — تایم‌فریمِ قوی‌ترین منطقه؛ شکست = همان پنلِ متنیِ همیشگی
  const png = await renderSrPanelChart(c.env, snap, theme).catch(() => null);
  if (png) {
    try {
      await c.replyWithRichMessage(
        {
          markdown: rtlFix(fa.bot.srChartCaption(srPanelMd(snap))),
          media: [{ id: "CHART", media: { type: "photo", media: new InputFile(png, `sr_${sym}.png`) } }],
          is_rtl: true,
        } as never
      );
      return;
    } catch {
      // ریک+مدیا نیفتاد — پنلِ متنی
    }
  }
  await replyRich(c, srPanelMd(snap));
}

/** پنلِ «ما کجاییم؟» — از دستورِ /where و دکمه‌ی where: */
async function openWhere(c: MyCtx, sym: string): Promise<void> {
  const price = await tickerPrice(c.env, sym);
  if (!(price > 0)) return void (await replyRich(c, fa.errors.generic));
  const res = await whereIsPrice(c.env, sym, price);
  if (!res) return void (await replyRich(c, fa.errors.generic));
  await replyRich(c, wherePanelMd(res));
}

// ---------- دکمه‌های فیزیکی: مسیریابی متن بخش‌ها ----------

function registerTextButtons(bot: Bot<MyCtx>) {
  bot.on("message:text", async (ctx, next) => {
    const c = ctx as MyCtx;
    const t = ctx.message.text.trim();
    // ورودِ دستیِ معلق — با فشارِ دکمهٔ فیزیکی یا فرستادنِ دستور بی‌خیال می‌شویم
    const pendKey = `pending:${c.from!.id}`;
    const pend = await cacheGet<Pending>(c.env, pendKey);
    const kbBtns: string[] = [
      fa.kb.hub,
      fa.kb.alerts,
      fa.kb.myAlerts,
      fa.kb.price,
      fa.kb.qaPrice,
      fa.kb.qcons,
      fa.kb.qma,
      fa.kb.risk,
      fa.kb.lev,
      fa.kb.sr,
      fa.kb.scout,
      fa.kb.watchlist,
      fa.kb.settings,
      fa.kb.help,
    ];
    if (pend && (t.startsWith("/") || kbBtns.includes(t))) {
      // ورودِ دستیِ معلق یا ویزارد — با دکمهٔ فیزیکی یا دستور بی‌خیال
      await cachePut(c.env, pendKey, null, 1);
    }
    switch (t) {
      // کیبوردهای قدیمی — این دو دیگر روی کیبورد جدید نیستند
      case fa.kb.hub:
        return void (await replyRich(c, hubHomeMd()));
      case fa.kb.alerts:
        return void (await sendAlertsPanel(c));
      // بخش‌های کیبورد فیزیکی — هر دکمه، پنلِ بخشِ خودش
      case fa.kb.myAlerts:
        return void (await sendAlertsPanel(c));
      case fa.kb.price:
        return void (await replyRich(c, hubPriceMd()));
      case fa.kb.qaPrice:
        return void (await replyRich(c, quickPriceMd()));
      case fa.kb.qcons: {
        const status = await consPanelStatus(c.env, c.from!.id);
        return void (await replyRich(c, quickConsMd(status)));
      }
      case fa.kb.qma:
        return void (await replyRich(c, quickMaMd()));
      case fa.kb.risk:
        return void (await wizStart({ env: c.env, tgId: c.from!.id }, "risk", wizSend(c)));
      case fa.kb.lev:
        return void (await wizStart({ env: c.env, tgId: c.from!.id }, "lev", wizSend(c)));
      case fa.kb.sr:
        return void (await replyRich(c, hubSrMd(await watchlistOf(c.env, c.from!.id))));
      case fa.kb.scout:
        return void (await openScoutPanel(c));
      case fa.kb.watchlist: {
        const list = await watchlistOf(c.env, c.from!.id);
        return void (await replyRich(c, watchlistText(list)));
      }
      case fa.kb.settings: {
        const s = await getSettings(c.env, c.from!.id);
        return void (await replyRich(c, settingsPanelMd(s)));
      }
      case fa.kb.help:
        return void (await replyRich(c, helpRootMd(), { reply_markup: Keys.physicalMain() }));
      default: {
        // درخواستِ در انتظار — عددِ دورهٔ MA از «✍️ ورود دستیِ دوره»
        const pend2 = pend?.k === "ma_period" ? pend : await cacheGet<Pending>(c.env, pendKey);
        if (pend2?.k === "ma_period") {
          await cachePut(c.env, pendKey, null, 1);
          const n = Number(lat(t).trim());
          if (Number.isInteger(n) && n >= 2 && n <= 365) {
            await patchSettings(c.env, c.from!.id, { ma_period: n });
            const s = await getSettings(c.env, c.from!.id);
            return void (await replyRich(c, fa.settings.saved + `\n\n` + settingsPanelMd(s)));
          }
          return void (await replyRich(c, fa.bot.maManualBad));
        }
        // ویزاردِ فعال — پیامِ بعدی ورودیِ گامِ فعلی است
        if (pend2?.k === "wiz") {
          await wizText({ env: c.env, tgId: c.from!.id, ctx: c }, pend2, t, wizSend(c));
          return;
        }
        // نمادِ خام به‌جای دستور: «BTC» یا «BTC 4h» → همان خروجیِ /price
        if (!t.startsWith("/") && !t.includes("\n")) {
          const parts = t.split(/\s+/).filter(Boolean);
          if (parts.length >= 1 && parts.length <= 2) {
            const sym = await resolveSymbol(c.env, parts[0] ?? "");
            if (sym) {
              const tfTok = parts[1]?.toLowerCase();
              return void (await sendPriceChart(c, sym, tfTok && isTf(tfTok) ? tfTok : undefined));
            }
          }
        }
        return next();
      }
    }
  });
}

// ---------- Callbacks ----------

function registerCallbacks(bot: Bot<MyCtx>) {
  // «ما کجاییم؟» — از دکمه‌ی پنلِ /sr
  bot.callbackQuery(/^where:([A-Za-z0-9]{2,12})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await openWhere(ctx as MyCtx, ctx.match![1].toUpperCase());
  });

  // نقشه‌ی کاملِ /sr — از دکمه‌ی پنلِ where
  bot.callbackQuery(/^srp:([A-Za-z0-9]{2,12})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await openSrPanel(ctx as MyCtx, ctx.match![1].toUpperCase());
  });

  // واچ‌لیست: دکمه‌ی آغاز — پنل را می‌فرستد
  bot.callbackQuery(/^wl:open$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await replyRich(ctx as MyCtx, watchlistText(await watchlistOf(ctx.env, ctx.from!.id)));
  });

  // ---------- سیگنال اوتومات ----------

  bot.callbackQuery(/^scout:toggle$/, async (ctx) => {
    const c = ctx as MyCtx;
    const tgId = c.from!.id;
    const enabled = await scoutEnabled(c.env, tgId);
    if (!enabled) {
      const syms = await scoutSymbolsOf(c.env, tgId);
      if (syms.length === 0) {
        return ctx.answerCallbackQuery({ text: fa.scout.errNoCoins, show_alert: true });
      }
    }
    await scoutSetEnabled(c.env, tgId, !enabled);
    await ctx.answerCallbackQuery({ text: !enabled ? fa.scout.turnedOn : fa.scout.turnedOff, show_alert: true });
    await openScoutPanelEdit(c);
  });

  bot.callbackQuery(/^scout:del:([A-Za-z0-9]{2,12})$/, async (ctx) => {
    const c = ctx as MyCtx;
    const sym = ctx.match![1].toUpperCase();
    await scoutSymbolRemove(c.env, c.from!.id, sym);
    await ctx.answerCallbackQuery({ text: fa.scout.removed(sym) });
    await openScoutPanelEdit(c);
  });

  bot.callbackQuery(/^scout:add:([A-Za-z0-9]{2,12})$/, async (ctx) => {
    const c = ctx as MyCtx;
    const base = ctx.match![1].toUpperCase();
    await scoutSymbolAdd(c.env, c.from!.id, base);
    await ctx.answerCallbackQuery({ text: fa.scout.added(base) });
    await openScoutPanelEdit(c);
  });

  // واچ‌لیست: حذف — همین پیام با لیستِ تازه ویرایش می‌شود
  bot.callbackQuery(/^wl:del:(.+)$/, async (ctx) => {
    const c = ctx as MyCtx;
    const sym = ctx.match![1];
    const list = await watchlistOf(c.env, c.from!.id);
    if (!list.includes(sym)) {
      return ctx.answerCallbackQuery({ text: fa.errors.itemNotFound });
    }
    await watchlistRemove(c.env, c.from!.id, sym);
    const updated = await watchlistOf(c.env, c.from!.id);
    await ctx.answerCallbackQuery({ text: fa.watchlist.removed(sym) });
    await editRich(c, watchlistText(updated));
  });

  // واچ‌لیست: افزودن — باز همِ همین پیامِ بازتاب‌شونده
  bot.callbackQuery(/^wl:add:([A-Za-z0-9]{2,12})$/, async (ctx) => {
    const c = ctx as MyCtx;
    const base = ctx.match![1].toUpperCase();
    await watchlistAdd(c.env, c.from!.id, base);
    const updated = await watchlistOf(c.env, c.from!.id);
    await ctx.answerCallbackQuery({ text: fa.watchlist.added(base) });
    await editRich(c, watchlistText(updated));
  });

  // مرکز کنترل: دست‌کاری هشدارها از پنل — بعدش لیست تازه می‌شود
  bot.callbackQuery(/^act:(del|pause|resume):(\d+)$/, async (ctx) => {
    const c = ctx as MyCtx;
    const action = ctx.match![1];
    const id = Number(ctx.match![2]);
    let ok = false;
    if (action === "del") ok = await deleteAlert(c.env, c.from!.id, id);
    else if (action === "pause") ok = await setAlertStatus(c.env, c.from!.id, id, "paused");
    else ok = await setAlertStatus(c.env, c.from!.id, id, "active");
    if (!ok) return ctx.answerCallbackQuery({ text: fa.errors.itemNotFound });
    await ctx.answerCallbackQuery({
      text: action === "del" ? fa.bot.toasts.deleted : action === "pause" ? fa.bot.toasts.paused : fa.bot.toasts.resumed,
    });
    await refreshAlertsPanel(c);
  });

  bot.callbackQuery(/^act:delg:(.+)$/, async (ctx) => {
    const c = ctx as MyCtx;
    const ok = await deleteAlertGroup(c.env, c.from!.id, ctx.match![1]);
    await ctx.answerCallbackQuery({ text: ok ? fa.bot.toasts.groupDeleted : fa.errors.itemNotFound });
    await refreshAlertsPanel(c);
  });

  // نوتیف‌ها: توقف/حذف از خودِ پیام هشدار — پیام هم وضعیت جدیدش را نشان می‌دهد
  bot.callbackQuery(/^alr:(pause|resume|del):(\d+)$/, async (ctx) => {
    const c = ctx as MyCtx;
    const action = ctx.match![1];
    const id = Number(ctx.match![2]);
    let ok = false;
    if (action === "del") ok = await deleteAlert(c.env, c.from!.id, id);
    else if (action === "pause") ok = await setAlertStatus(c.env, c.from!.id, id, "paused");
    else ok = await setAlertStatus(c.env, c.from!.id, id, "active");
    if (!ok) return ctx.answerCallbackQuery({ text: fa.errors.itemNotFound });
    await ctx.answerCallbackQuery({
      text: action === "del" ? fa.bot.toasts.deleted : action === "pause" ? fa.bot.toasts.paused : fa.bot.toasts.resumed,
    });
    if (action === "del") {
      await editRich(c, fa.bot.deletedPanel);
    } else {
      const a = await getAlert(c.env, c.from!.id, id);
      if (!a) return;
      const paused = a.status === "paused";
      const buttons = buttonRows([
        [
          paused
            ? { label: fa.alertsList.resume, data: `alr:resume:${id}`, style: "success" as const }
            : { label: fa.alertsList.pause, data: `alr:pause:${id}` },
          { label: fa.alertsList.del, data: `alr:del:${id}`, style: "danger" as const },
        ],
      ]);
      await editRich(
        c,
        `## ${paused ? fa.bot.statusPaused : fa.bot.statusResumed}\n\n` +
          fa.bot.rowSym(a.symbol) +
          fa.bot.rowCond(describe(a)) +
          buttons +
          fa.bot.manageAll
      );
    }
  });

  bot.callbackQuery(/^set:(tf|crp|cmin|mat|map|mattf|theme)$/, async (ctx) => {
    const key = ctx.match![1];
    const md = settingsPickerMd(key);
    if (!md) return ctx.answerCallbackQuery({ text: fa.errors.itemNotFound });
    await ctx.answerCallbackQuery();
    await editRich(ctx as MyCtx, md);
  });

  // روشن/خاموش‌کردنِ نواحیِ S/R روی چارتِ /price — همهٔ مناطقِ مهمِ همان تایم‌فریم
  bot.callbackQuery(/^set:sz$/, async (ctx) => {
    const s = await getSettings(ctx.env, ctx.from!.id);
    await patchSettings(ctx.env, ctx.from!.id, { sr_zones: s.sr_zones ? 0 : 1 });
    await ctx.answerCallbackQuery(s.sr_zones ? fa.bot.toasts.szOff : fa.bot.toasts.szOn);
    await editRich(ctx as MyCtx, settingsPanelMd({ ...s, sr_zones: s.sr_zones ? 0 : 1 }));
  });

  // کانسولیدیشنِ خودکارِ واچ‌لیست — دکمه‌های قدیمیِ تنظیمات حالا به کنترلِ هشدارها می‌رسند
  bot.callbackQuery(/^set:consauto$/, async (ctx) => {
    const c = ctx as MyCtx;
    const [p, sr] = await Promise.all([loadNotifyPrefs(c.env, c.from!.id), loadSrPrefs(c.env, c.from!.id)]);
    await ctx.answerCallbackQuery();
    await editRich(c, alertControlsPanelMd(p, sr.enabled));
  });

  // ---------- کنترلِ هشدارها — کلیدِ هر نوعِ پیام ----------

  bot.callbackQuery(/^set:alerts$/, async (ctx) => {
    const c = ctx as MyCtx;
    const [p, sr] = await Promise.all([loadNotifyPrefs(c.env, c.from!.id), loadSrPrefs(c.env, c.from!.id)]);
    await ctx.answerCallbackQuery();
    await editRich(c, alertControlsPanelMd(p, sr.enabled));
  });

  bot.callbackQuery(/^set:np:(price|cons|maCross|maTouch|maVol|consEnter|consBreak|wyAccum|wyDist|pattern)$/, async (ctx) => {
    const c = ctx as MyCtx;
    const key = ctx.match![1] as NotifyKey;
    const p = await loadNotifyPrefs(c.env, c.from!.id);
    const next = { ...p, [key]: !p[key] };
    await saveNotifyPrefs(c.env, c.from!.id, next);
    await ctx.answerCallbackQuery(next[key] ? fa.bot.toasts.npOn : fa.bot.toasts.npOff);
    const sr = await loadSrPrefs(c.env, c.from!.id);
    await editRich(c, alertControlsPanelMd(next, sr.enabled));
  });

  // کلیدِ اصلیِ سیگنال‌های S/R — همان موتورِ sr_prefs
  bot.callbackQuery(/^set:srmaster$/, async (ctx) => {
    const c = ctx as MyCtx;
    const p = await loadSrPrefs(c.env, c.from!.id);
    const next = { ...p, enabled: !p.enabled };
    if (next.enabled) {
      if (next.types !== "all" && next.types.length === 0) next.types = "all";
      if (next.tfs !== "all" && next.tfs.length === 0) next.tfs = "all";
    }
    await saveSrPrefs(c.env, c.from!.id, next);
    await ctx.answerCallbackQuery(next.enabled ? fa.bot.toasts.srOn : fa.bot.toasts.srOff);
    const np = await loadNotifyPrefs(c.env, c.from!.id);
    await editRich(c, alertControlsPanelMd(np, next.enabled));
  });

  bot.callbackQuery(/^set:menu$/, async (ctx) => {
    const s = await getSettings(ctx.env, ctx.from!.id);
    await ctx.answerCallbackQuery();
    await editRich(ctx as MyCtx, settingsPanelMd(s));
  });

  // ورودِ دستیِ دورهٔ MA — پیامِ بعدیِ کاربر به‌عنوانِ عدد خوانده می‌شود
  bot.callbackQuery(/^set:maIn$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await cachePut(ctx.env, `pending:${ctx.from!.id}`, { k: "ma_period" }, 600);
    await replyRich(ctx as MyCtx, fa.bot.maManualPrompt);
  });

  // ---------- راهنما — پنل‌های آموزشِ هر بخش ----------

  bot.callbackQuery(/^help:([a-z0-9]+)$/, async (ctx) => {
    const id = ctx.match![1];
    const known = id === "root" || HELP_TOPICS.some((t) => t.id === id);
    if (!known) {
      return void (await ctx.answerCallbackQuery(fa.bot.expired));
    }
    await ctx.answerCallbackQuery();
    const md = id === "root" ? helpRootMd() : helpTopicMd(id);
    // اگر ویرایشِ پیام به هر دلیل نتیجه نداد — پیامِ تازه می‌فرستیم؛ دکمهٔ کور نمی‌ماند
    const ok = await editRich(ctx as MyCtx, md);
    if (!ok) await replyRich(ctx as MyCtx, md);
  });

  // ---------- ترجیحاتِ سیگنال‌های S/R ----------

  // ورود به پنلِ S/R از تنظیمات
  bot.callbackQuery(/^set:srprefs$/, async (ctx) => {
    const p = await loadSrPrefs(ctx.env, ctx.from!.id);
    await ctx.answerCallbackQuery();
    await editRich(ctx as MyCtx, srPrefsPanelMd(p));
  });

  // کلِ موتورِ S/R روشن/خاموش — خاموشی، هم از صفِ ارسال و هم از کرنِ تحلیل می‌گذرد
  bot.callbackQuery(/^set:sron$/, async (ctx) => {
    const p = await loadSrPrefs(ctx.env, ctx.from!.id);
    const next = { ...p, enabled: !p.enabled };
    if (next.enabled) {
      if (next.types !== "all" && next.types.length === 0) next.types = "all";
      if (next.tfs !== "all" && next.tfs.length === 0) next.tfs = "all";
    }
    await saveSrPrefs(ctx.env, ctx.from!.id, next);
    await ctx.answerCallbackQuery(next.enabled ? fa.bot.toasts.srOn : fa.bot.toasts.srOff);
    await editRich(ctx as MyCtx, srPrefsPanelMd(next));
  });

  // خاموش/روشن‌کردنِ یک دسته — «همه» هنگامِ اولین خاموش‌سازی به فهرستِ صریح تبدیل می‌شود
  bot.callbackQuery(/^set:src:(\w+)$/, async (ctx) => {
    const id = ctx.match![1];
    if (!SR_CATEGORIES.some((c) => c.id === id)) return void (await ctx.answerCallbackQuery());
    const p = await loadSrPrefs(ctx.env, ctx.from!.id);
    let types: string[] | "all";
    if (p.types === "all") {
      types = SR_CATEGORIES.map((c) => c.id).filter((x) => x !== id);
    } else {
      types = p.types.includes(id) ? p.types.filter((x) => x !== id) : [...p.types, id];
      if (types.length === SR_CATEGORIES.length) types = "all";
    }
    const next = { ...p, types };
    await saveSrPrefs(ctx.env, ctx.from!.id, next);
    await ctx.answerCallbackQuery();
    await editRich(ctx as MyCtx, srPrefsPanelMd(next));
  });

  // خاموش/روشن‌کردنِ یک تایم‌فریم برای قوانینِ منطقه‌ای — سقف/کفِ تاریخی مشمولِ این پالایش نیست
  bot.callbackQuery(/^set:srtf:(1h|4h|1d|1w)$/, async (ctx) => {
    const tf = ctx.match![1];
    const p = await loadSrPrefs(ctx.env, ctx.from!.id);
    let tfs: string[] | "all";
    if (p.tfs === "all") {
      tfs = [...SR_TFS].filter((x) => x !== tf);
    } else {
      tfs = p.tfs.includes(tf) ? p.tfs.filter((x) => x !== tf) : [...p.tfs, tf];
      if (tfs.length === SR_TFS.length) tfs = "all";
    }
    const next = { ...p, tfs };
    await saveSrPrefs(ctx.env, ctx.from!.id, next);
    await ctx.answerCallbackQuery(tfs === "all" ? fa.bot.toasts.tfsAll : fa.bot.toasts.tfsDone);
    await editRich(ctx as MyCtx, srPrefsPanelMd(next));
  });

  // برگشتِ به پیش‌فرضِ کامل — همه‌ی دسته‌ها و تایم‌فریم‌ها روشن
  bot.callbackQuery(/^set:srall$/, async (ctx) => {
    const p = await loadSrPrefs(ctx.env, ctx.from!.id);
    const next: typeof p = { ...p, enabled: true, types: "all", tfs: "all" };
    await saveSrPrefs(ctx.env, ctx.from!.id, next);
    await ctx.answerCallbackQuery(fa.bot.toasts.srAll);
    await editRich(ctx as MyCtx, srPrefsPanelMd(next));
  });

  // «برگردیم به منو» — منوی اصلی دوباره باز می‌شود (با کیبورد فیزیکی)
  bot.callbackQuery(/^set:home$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    try {
      await ctx.deleteMessage();
    } catch {
      /* پیامِ قبلی اگر حذف نشد، مهم نیست */
    }
    await replyRich(ctx as MyCtx, fa.welcome, { reply_markup: Keys.physicalMain() });
  });

  bot.callbackQuery(/^setv:(tf|crp|cmin|mat|map|mattf|theme):(.+)$/, async (ctx) => {
    const key = ctx.match![1];
    const val = ctx.match![2];
    if (key === "tf") await patchSettings(ctx.env, ctx.from!.id, { tf: val });
    else if (key === "mattf") await patchSettings(ctx.env, ctx.from!.id, { ma_tf: val });
    else if (key === "crp") await patchSettings(ctx.env, ctx.from!.id, { consolid_pct: Number(val) });
    else if (key === "cmin") await patchSettings(ctx.env, ctx.from!.id, { consolid_hours: Number(val) });
    else if (key === "mat") await patchSettings(ctx.env, ctx.from!.id, { ma_type: val as "ema" | "sma" });
    else if (key === "map") await patchSettings(ctx.env, ctx.from!.id, { ma_period: Number(val) });
    else if (key === "theme") await patchSettings(ctx.env, ctx.from!.id, { theme: chartThemeId(val) });
    const s = await getSettings(ctx.env, ctx.from!.id);
    await ctx.answerCallbackQuery({ text: fa.settings.saved });
    await editRich(ctx as MyCtx, settingsPanelMd(s));
    if (key === "theme") await sendThemePreview(ctx as MyCtx, s);
  });

  // ---------- هاب‌ها — مرکزِ ربات ----------

  bot.callbackQuery(/^hub:(home|price|alerts|sr|wl|scout)$/, async (ctx) => {
    const id = ctx.match![1];
    await ctx.answerCallbackQuery();
    if (id === "home") return void (await editRich(ctx as MyCtx, hubHomeMd()));
    if (id === "price") return void (await editRich(ctx as MyCtx, hubPriceMd()));
    if (id === "scout") return void (await openScoutPanelEdit(ctx as MyCtx));
    if (id === "wl") {
      const list = await watchlistOf(ctx.env, ctx.from!.id);
      return void (await editRich(ctx as MyCtx, watchlistMd(list)));
    }
    if (id === "alerts") {
      // پیام‌های قدیمی هنوز دکمهٔ «🔔 هشدارها» را دارند — به «هشدارهای من» می‌رسد
      const alerts = await activeAlertsOf(ctx.env, ctx.from!.id, true);
      return void (await editRich(ctx as MyCtx, myAlertsMd(alerts)));
    }
    if (id === "sr") {
      const list = await watchlistOf(ctx.env, ctx.from!.id);
      return void (await editRich(ctx as MyCtx, hubSrMd(list)));
    }
  });

  // بخش‌های مستقلِ سابقِ «مرکز هشدارها» — هر کدام پنلِ خودشان
  bot.callbackQuery(/^hub:(al|al:price|al:cons|al:ma)$/, async (ctx) => {
    const id = ctx.match![1];
    await ctx.answerCallbackQuery();
    if (id === "al") {
      const alerts = await activeAlertsOf(ctx.env, ctx.from!.id, true);
      return void (await editRich(ctx as MyCtx, myAlertsMd(alerts)));
    }
    if (id === "al:price") return void (await editRich(ctx as MyCtx, quickPriceMd()));
    if (id === "al:cons") {
      const status = await consPanelStatus(ctx.env, ctx.from!.id);
      return void (await editRich(ctx as MyCtx, quickConsMd(status)));
    }
    if (id === "al:ma") return void (await editRich(ctx as MyCtx, quickMaMd()));
  });

  // ---------- دکمه‌های زیرمنوها ----------

  bot.callbackQuery(/^chan:([A-Za-z0-9]{2,12})$/, async (ctx) => {
    const base = ctx.match![1].toUpperCase();
    await ctx.answerCallbackQuery();
    await sendPriceChart(ctx as MyCtx, base);
  });

  bot.callbackQuery(/^prices:all$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await sendWatchlistPrices(ctx as MyCtx);
  });

  // هشدار سریع قیمت ±۵٪
  bot.callbackQuery(/^qa:(pu|pd):(WL|[A-Za-z0-9]{2,12})$/, async (ctx) => {
    const c = ctx as MyCtx;
    const dir: "above" | "below" = ctx.match![1] === "pu" ? "above" : "below";
    const tok = ctx.match![2].toUpperCase();
    await ctx.answerCallbackQuery({ text: fa.bot.toasts.preparing });
    const bases = tok === "WL" ? await watchlistOf(c.env, c.from!.id) : [tok];
    if (bases.length === 0) return void (await replyRich(c, fa.errors.watchlistEmpty));
    if (await hitAlertLimit(c.env, c.from!.id)) {
      return void (await replyRich(c, fa.errors.tooManyAlerts));
    }
    const group = tok === "WL" ? `wl-${Date.now()}` : null;
    const pct = 5;
    for (const base of bases) {
      try {
        const now = await tickerPrice(c.env, base);
        const v1 = round(dir === "above" ? now * (1 + pct / 100) : now * (1 - pct / 100));
        const id = await createAlert(c.env, {
          tg_id: c.from!.id,
          chat_id: c.chat!.id,
          type: "price",
          symbol: base,
          direction: dir,
          target: v1,
          target2: null,
          tf: "1m",
          params: { pct, basePrice: now },
          group_tag: group,
        });
        await ensureWatched(c.env, c.from!.id, base);
        const alertRow = {
          id,
          tg_id: c.from!.id,
          chat_id: c.chat!.id,
          type: "price",
          symbol: base,
          direction: dir,
          target: v1,
          target2: null,
          tf: "1m",
          params: { pct, basePrice: now },
          group_tag: group,
          status: "active",
          created_at: "",
          fired_at: null,
        } as const;
        await replyRich(
          c,
          richAlertCreated(
            alertRow as never,
            fa.bot.qaTarget(dir === "above" ? alertDesc.dirAbove : alertDesc.dirBelow, priceFa(v1), dir === "above" ? "+" : "−", priceFa(now)),
            now
          )
        );
      } catch (err) {
        console.error("quick alert failed:", err instanceof Error ? err.message : err);
        await replyRich(c, fa.errors.generic);
      }
    }
  });

  // تثبیت سریع با پیش‌فرض‌های تنظیمات
  bot.callbackQuery(/^qcons:(WL|[A-Za-z0-9]{2,12})$/, async (ctx) => {
    const c = ctx as MyCtx;
    const tok = ctx.match![1].toUpperCase();
    await ctx.answerCallbackQuery({ text: fa.bot.toasts.preparing });
    const bases = tok === "WL" ? await watchlistOf(c.env, c.from!.id) : [tok];
    if (bases.length === 0) return void (await replyRich(c, fa.errors.watchlistEmpty));
    const s = await getSettings(c.env, c.from!.id);
    const group = tok === "WL" ? `cons-${Date.now()}` : null;
    for (const base of bases) {
      if (await hitAlertLimit(c.env, c.from!.id)) break;
      await createAlert(c.env, {
        tg_id: c.from!.id,
        chat_id: c.chat!.id,
        type: "consolidation",
        symbol: base,
        direction: null,
        target: null,
        target2: null,
        tf: s.tf,
        params: { rangePct: s.consolid_pct, minHours: s.consolid_hours },
        group_tag: group,
      });
      await ensureWatched(c.env, c.from!.id, base);
    }
    await replyRich(
      c,
      fa.rich.consCreated(tok === "WL" ? fa.bot.wlName : bases[0]) +
        consSummaryLines(s.tf, s.consolid_pct, s.consolid_hours) +
        `\n\n` +
        fa.bot.consFootManage
    );
  });

  // میانگین متحرک سریع با تنظیمات فعلی
  bot.callbackQuery(/^qma:(up|dn|t):(WL|[A-Za-z0-9]{2,12})$/, async (ctx) => {
    const c = ctx as MyCtx;
    const mode: "cross" | "touch" = ctx.match![1] === "t" ? "touch" : "cross";
    const direction: "above" | "below" = ctx.match![1] === "up" ? "above" : "below";
    const tok = ctx.match![2].toUpperCase();
    await ctx.answerCallbackQuery({ text: fa.bot.toasts.preparing });
    const bases = tok === "WL" ? await watchlistOf(c.env, c.from!.id) : [tok];
    if (bases.length === 0) return void (await replyRich(c, fa.errors.watchlistEmpty));
    if (await hitAlertLimit(c.env, c.from!.id)) {
      return void (await replyRich(c, fa.errors.tooManyAlerts));
    }
    const s = await getSettings(c.env, c.from!.id);
    const group = tok === "WL" ? `ma-${Date.now()}` : null;
    for (const base of bases) {
      const id = await createAlert(c.env, {
        tg_id: c.from!.id,
        chat_id: c.chat!.id,
        type: "ma",
        symbol: base,
        direction,
        target: null,
        target2: null,
        tf: s.ma_tf,
        params: mode === "touch" ? { maType: s.ma_type, maPeriod: s.ma_period, mode: "touch" } : { maType: s.ma_type, maPeriod: s.ma_period, confirm: 1 },
        group_tag: group,
      });
      await ensureWatched(c.env, c.from!.id, base);
      await replyRich(
        c,
        renderAlertMarkdown({
          title: fa.rich.maCreated(base),
          rows: maCardTexts.rows(mode === "touch" ? "touch" : "cross", direction, s.ma_type, s.ma_period, s.ma_tf),
          alertId: id,
          details:
            mode === "touch"
              ? [fa.bot.symKucoin(base), fa.bot.typeTouch]
              : [fa.bot.symKucoin(base), fa.bot.typeCross],
        })
      );
    }
  });

  // ---------- ویزاردِ گام‌به‌گام (wiz:*) ----------

  // آغازِ جریان — پاک‌سازیِ وضعیتِ پیشین و پرسیدنِ گامِ اول
  bot.callbackQuery(/^wiz:([a-z]+)$/, async (ctx) => {
    const c = ctx as MyCtx;
    await ctx.answerCallbackQuery({ text: fa.bot.toasts.preparing });
    const flow = ctx.match![1];
    if (!wizIsFlow(flow)) return void (await replyRich(c, fa.bot.expired));
    await wizStart({ env: c.env, tgId: c.from!.id }, flow, wizSend(c));
  });

  // پاسخِ دکمه‌ها — wiz:{flow}:{step}:{value}
  bot.callbackQuery(/^wiz:([a-z]+):([a-z_]+):(.+)$/, async (ctx) => {
    const c = ctx as MyCtx;
    await ctx.answerCallbackQuery();
    const [, flow, step, value] = ctx.match!;
    await wizOnAnswer(c, flow, step, value);
  });

  bot.callbackQuery(/^wiz:cancel$/, async (ctx) => {
    const c = ctx as MyCtx;
    await ctx.answerCallbackQuery();
    await wizCancel({ env: c.env, tgId: c.from!.id }, wizSend(c));
  });

  // ---------- سازگاری با دکمه‌های ویزاردِ MAی پیش از فریم‌ورک ----------
  // پیام‌های قدیمیِ چت هنوز دکمه‌های maf:* دارند — به همان جریانِ ma می‌رسند

  bot.callbackQuery(/^maf:start$/, async (ctx) => {
    const c = ctx as MyCtx;
    await ctx.answerCallbackQuery({ text: fa.bot.toasts.preparing });
    await wizStart({ env: c.env, tgId: c.from!.id }, "ma", wizSend(c));
  });

  bot.callbackQuery(/^maf:sym:([A-Za-z0-9]{2,12})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await wizOnAnswer(ctx as MyCtx, "ma", "sym", ctx.match![1].toUpperCase());
  });

  bot.callbackQuery(/^maf:tf:(1h|2h|4h|6h|12h|1d)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await wizOnAnswer(ctx as MyCtx, "ma", "tf", ctx.match![1]);
  });

  bot.callbackQuery(/^maf:ma:(ema|sma):(\d{1,3})$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await wizOnAnswer(ctx as MyCtx, "ma", "ma", `${ctx.match![1]}:${ctx.match![2]}`);
  });

  bot.callbackQuery(/^maf:maperiod$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await wizOnAnswer(ctx as MyCtx, "ma", "ma", "manual");
  });

  bot.callbackQuery(/^maf:kind:(touch|volx)$/, async (ctx) => {
    await ctx.answerCallbackQuery({ text: fa.bot.toasts.preparing });
    await wizOnAnswer(ctx as MyCtx, "ma", "kind", ctx.match![1]);
  });

  bot.callbackQuery(/^maf:cancel$/, async (ctx) => {
    const c = ctx as MyCtx;
    await ctx.answerCallbackQuery();
    await wizCancel({ env: c.env, tgId: c.from!.id }, wizSend(c));
  });
}

/** یک خط توصیف هشدار برای پیام‌های ساده */
function describe(a: AlertRow): string {
  return describeAlert(a);
}

export type { Api };
