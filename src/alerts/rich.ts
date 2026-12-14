import { priceFa, toFa, faDuration, pctShort } from "../format.ts";
import { maLabel as fmtMa } from "../format.ts";
import { fa, tableHeader, rangeIn, rangeOut, alertDesc } from "../texts/fa.ts";
import type { AlertRow } from "../db.ts";

/**
 * ساخت پیام هشدار با Rich Markdown — سینتکس جدید فرمت‌دهی تلگرام
 * (تیتر، جدول، جزئیاتِ بازشو <details> و دکمه‌های inline داخل خود پیام).
 */

const B = (s: string) => `**${s}**`;

const coinTitle = (symbol: string) => `${toFa(symbol.replace(/USDT$|USD$|FDUSD$/, ""))}$`;

export interface RichPanel {
  title: string;
  rows: [string, string][];
  alertId: number;
  details: string[];
  /** برای ویرایشِ وضعیت (توقف/ادامه) در پیام‌های موجود */
  paused?: boolean;
  /** هشدارِ تریگرشده نوتیفِ نهایی است — دکمه ندارد */
  deleteOnly?: boolean;
  /** نوارِ رنگی + نشانگرِ جهت — فقط در نوتیفِ تریگرشده */
  band?: "bull" | "bear" | "flat";
}

/** نوارِ رنگیِ دیدنی بالای پیامِ تریگر — سبز/قرمز/زرد از روی خودِ پیام خوانده می‌شود */
const BANDS: Record<NonNullable<RichPanel["band"]>, string> = {
  bull: "🟩🟩🟩🟩🟩🟩",
  bear: "🟥🟥🟥🟥🟥🟥",
  flat: "🟨🟨🟨🟨🟨🟨",
};

const DIRS: Record<NonNullable<RichPanel["band"]>, string> = {
  bull: fa.rich.band.bull,
  bear: fa.rich.band.bear,
  flat: fa.rich.band.flat,
};

/** بندِ بالای نوتیفِ تریگر: نوارِ رنگ + جهت */
const triggerBand = (dir: NonNullable<RichPanel["band"]>): string =>
  `${BANDS[dir]} **${DIRS[dir]}**`;

export function alertButtonsBlock(id: number, opts?: { paused?: boolean; deleteOnly?: boolean }): string {
  if (opts?.deleteOnly) {
    return [
      `<tg-button-row align="center">`,
      `<tg-button type="callback_data" style="danger" data="alr:del:${id}">${fa.rich.btnDelete}</tg-button>`,
      `</tg-button-row>`,
    ].join("\n");
  }
  return [
    `<tg-button-row align="center">`,
    opts?.paused
      ? `<tg-button type="callback_data" style="success" data="alr:resume:${id}">${fa.rich.btnResume}</tg-button>`
      : `<tg-button type="callback_data" data="alr:pause:${id}">${fa.rich.btnPause}</tg-button>`,
    `<tg-button type="callback_data" style="danger" data="alr:del:${id}">${fa.rich.btnDelete}</tg-button>`,
    `</tg-button-row>`,
  ].join("\n");
}

const settingsDetails = (lines: string[]): string =>
  `<details><summary>${fa.rich.detailsSum}</summary>\n\n${lines.map((l) => `- ${l}`).join("\n")}\n\n</details>`;

export interface RichPanel {
  title: string;
  rows: [string, string][];
  alertId: number;
  details: string[];
}

export function renderAlertMarkdown(p: RichPanel): string {
  const table = [
    tableHeader,
    `|:-------------|--------------:|`,
    ...p.rows.map(([k, v]) => `| ${k} | ${v} |`),
  ].join("\n");
  return [
    // بالا: نوارِ رنگِ سبز/قرمز/زرد + نشانگرِ جهت — از پن کیلومتر هم این پیام تریگرشده دیده می‌شود
    ...(p.band ? [triggerBand(p.band)] : []),
    p.title,
    table,
    settingsDetails(p.details),
    // هشدار فایرشده کارش تمام است — هیچ دکمه‌ای لازم ندارد
    ...(p.deleteOnly ? [] : [alertButtonsBlock(p.alertId, { paused: p.paused })]),
  ].join("\n\n");
}

/** جهتِ نوارِ رنگ از روی نوعِ هشدار */
const dirOfPrice = (d: AlertRow["direction"]): NonNullable<RichPanel["band"]> =>
  d === "below" ? "bear" : d === "above" ? "bull" : "flat";

/** تأییدیهِ ساخته‌شدنِ هشدار — بدونِ نوارِ تریگر، با دکمه‌های توقف/حذف */
export function richAlertCreated(a: AlertRow, targetText: string, currentPrice?: number): string {
  const extra: [string, string][] = currentPrice != null ? [[fa.rich.rowPrice, B(priceFa(currentPrice))]] : [];
  return renderAlertMarkdown({
    title: fa.rich.createdTitle(coinTitle(a.symbol)),
    rows: [
      [fa.rich.rowCond, B(targetText)],
      [fa.rich.rowSym, B(a.symbol + "/USDT · KuCoin")],
      ...extra,
      [fa.rich.rowStatus, B(fa.rich.rowActive)],
    ],
    alertId: a.id,
    details: [
      fa.rich.hintManage,
      fa.rich.hintDelete,
    ],
  });
}

export function richPriceAlert(a: AlertRow, price: number, targetText: string): string {
  const band = dirOfPrice(a.direction);
  const move =
    band === "bull" ? B(fa.rich.moveToBull)
    : band === "bear" ? B(fa.rich.moveToBear)
    : B(a.direction === "outside" ? fa.rich.moveOut : fa.rich.moveIn);
  return renderAlertMarkdown({
    band,
    title: fa.rich.priceTitle(coinTitle(a.symbol)),
    rows: [
      [fa.rich.rowCond, B(targetText)],
      [fa.rich.rowMove, move],
      [fa.rich.rowPrice, B(priceFa(price))],
      [fa.rich.rowSym, B(a.symbol + "/USDT · KuCoin")],
    ],
    alertId: a.id,
    details: [
      fa.rich.legendAll,
      fa.rich.typePrice,
      fa.rich.priceDone,
      fa.rich.riskHint,
    ],
    deleteOnly: true,
  });
}

export function richConsolidationAlert(a: AlertRow, low: number, high: number, widthPct: number, currentPrice: number): string {
  const isAtr = a.params.atrMult != null;
  return renderAlertMarkdown({
    band: "flat",
    title: fa.rich.consTitle(coinTitle(a.symbol)),
    rows: [
      [fa.rich.rowRange, B(`${priceFa(low)} – ${priceFa(high)}`)],
      [fa.rich.rowWidth, B(pctShort(widthPct))],
      [fa.rich.rowDur, B(fa.rich.moreThan + faDuration(a.params.minHours ?? 12))],
      [fa.rich.rowPrice, B(priceFa(currentPrice))],
      [fa.rich.rowTf, B(toFa(a.tf))],
    ],
    alertId: a.id,
    details: [
      fa.rich.legendFlat,
      isAtr
        ? fa.rich.consDetailAtr(priceFa(a.params.atrMult ?? 2), faDuration(a.params.minHours ?? 12))
        : fa.rich.consDetail(priceFa(a.params.rangePct ?? 4), faDuration(a.params.minHours ?? 12)),
      fa.rich.consOnce,
      fa.rich.riskHint,
    ],
    deleteOnly: true,
  });
}

// ---------- کانسولیدیشنِ خودکارِ واچ‌لیست — اعلانِ رصدِ دائمی، بدونِ ردیفِ هشدار ----------

/** دکمه‌های کارتِ خودکار: چارت، نقشهٔ S/R و ساختِ هشدارِ رنجِ دستی */
function consAutoButtons(symbol: string): string {
  return [
    `<tg-button-row align="center">`,
    `<tg-button type="callback_data" data="chan:${symbol}">${fa.rich.btnChartSm}</tg-button>`,
    `<tg-button type="callback_data" data="srp:${symbol}">${fa.rich.btnMapSm}</tg-button>`,
    `</tg-button-row>`,
    `<tg-button-row align="center">`,
    `<tg-button type="callback_data" style="primary" data="qcons:${symbol}">${fa.rich.btnConsAlert}</tg-button>`,
    `</tg-button-row>`,
  ].join("\n");
}

const consAutoTable = (rows: [string, string][]) =>
  [
    tableHeader,
    `|:-------------|--------------:|`,
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
  ].join("\n");

export interface ConsAutoHit {
  low: number;
  high: number;
  widthPct: number;
  windowHours: number;
  price: number;
}

/** کارتِ نتیجهٔ «محاسبهٔ اهرم از حجم» — کمترین پلهٔ ≥ اهرمِ لازم؛ tier=null = بیرونِ سقف یا بی‌نیاز. حجم تتری است — ارز در محاسبه نیست */
export function richLevResult(
  notional: number,
  margin: number,
  rawLev: number,
  tier: number | null,
  note: string
): string {
  const buttons = [
    `<tg-button-row align="center">`,
    `<tg-button type="callback_data" data="hub:home">🏠 ${fa.kb.home}</tg-button>`,
    `</tg-button-row>`,
  ].join("\n");
  const rows: [string, string][] = [
    [fa.rich.levRowNotional, B(priceFa(notional))],
    [fa.rich.levRowMargin, B(`${priceFa(margin)} USDT`)],
    [fa.rich.levRowRaw, B(`${priceFa(rawLev)}×`)],
  ];
  if (tier != null) {
    rows.push([fa.rich.levRowTier, B(`${priceFa(tier)}×`)]);
    rows.push([fa.rich.levRowReq, B(`${priceFa(notional / tier)} USDT`)]);
  }
  const details = [
    note,
    ...(tier != null && tier >= 10 ? [fa.rich.levComfort] : []),
    fa.rich.levBook,
  ];
  return [
    fa.rich.levTitle,
    consAutoTable(rows),
    settingsDetails(details),
    buttons,
  ].join("\n\n");
}

/** کارتِ نتیجهٔ «محاسبهٔ حجم پوزیشن» — فرمولِ کتاب‌ها: حجم = ریسک ÷ فاصلهٔ استاپ */
export function richRiskResult(
  symbol: string,
  entry: number,
  distLabel: string,
  riskUsd: number,
  size: number,
  notional: number,
  stopLow: number,
  stopHigh: number
): string {
  const buttons = [
    `<tg-button-row align="center">`,
    `<tg-button type="callback_data" data="chan:${symbol}">${fa.rich.btnChartSm}</tg-button>`,
    `<tg-button type="callback_data" data="hub:home">🏠 ${fa.kb.home}</tg-button>`,
    `</tg-button-row>`,
  ].join("\n");
  return [
    fa.rich.riskTitle(coinTitle(symbol)),
    consAutoTable([
      [fa.rich.riskRowEntry, B(priceFa(entry))],
      [fa.rich.riskRowDist, B(distLabel)],
      [fa.rich.riskRowRisk, B(`${priceFa(riskUsd)} USDT`)],
      [fa.rich.riskRowSize, B(`${priceFa(size)} ${symbol}`)],
      [fa.rich.riskRowNotional, B(`${priceFa(notional)} USDT`)],
    ]),
    settingsDetails([fa.rich.riskStops(priceFa(stopLow), priceFa(stopHigh)), fa.rich.riskBook]),
    buttons,
  ].join("\n\n");
}

/** اعلانِ خودکارِ «ورود به کانسولیدیشن» — از رصدِ دائمیِ واچ‌لیست، نه هشدارِ دستی */
export function richConsAutoEnter(symbol: string, tf: string, hit: ConsAutoHit): string {
  return [
    triggerBand("flat"),
    fa.rich.consAutoEnterTitle(coinTitle(symbol)),
    consAutoTable([
      [fa.rich.rowRange, B(`${priceFa(hit.low)} – ${priceFa(hit.high)}`)],
      [fa.rich.rowWidth, B(pctShort(hit.widthPct))],
      [fa.rich.rowDur, B(faDuration(hit.windowHours))],
      [fa.rich.rowTf, B(toFa(tf))],
      [fa.rich.rowPrice, B(priceFa(hit.price))],
    ]),
    settingsDetails([fa.rich.consAutoEnterDetail]),
    consAutoButtons(symbol),
  ].join("\n\n");
}

/** اعلانِ خودکارِ «بریک‌اوت از جعبه» — فقط با کلوزِ کندل بیرونِ جعبه + تأییدِ حجم (اصل کتاب‌ها) */
export function richConsAutoBreak(
  symbol: string,
  tf: string,
  box: { low: number; high: number },
  price: number,
  dir: "up" | "down",
  volRatio?: number | null,
  bias?: "up" | "down" | null
): string {
  const mark = dir === "up" ? "🚀" : "💥";
  return [
    triggerBand(dir === "up" ? "bull" : "bear"),
    fa.rich.consAutoBreakTitle(mark, coinTitle(symbol)),
    consAutoTable([
      [fa.rich.consAutoBox, B(`${priceFa(box.low)} – ${priceFa(box.high)}`)],
      [fa.rich.rowPrice, B(priceFa(price))],
      ...(volRatio != null ? [[fa.rich.volRatioRow, B(fa.rich.volRatioVal(priceFa(volRatio)))] as [string, string]] : []),
      [fa.rich.rowTf, B(toFa(tf))],
    ]),
    settingsDetails([
      fa.rich.consAutoBreakDetail,
      ...(bias === "up" ? [fa.rich.biasUp] : bias === "down" ? [fa.rich.biasDown] : []),
      fa.rich.riskHint,
    ]),
    consAutoButtons(symbol),
  ].join("\n\n");
}

export function richMaAlert(a: AlertRow, closePrice: number, maValue: number, closeTime: number): string {
  const maLn = fmtMa(a.params.maType ?? "ema", a.params.maPeriod ?? 200);
  const bull = a.direction !== "below";
  return renderAlertMarkdown({
    band: bull ? "bull" : "bear",
    title: fa.rich.maTitle(maLn, coinTitle(a.symbol)),
    rows: [
      [fa.rich.rowPos, B(a.direction === "below" ? fa.rich.belowLine : fa.rich.aboveLine) + ` **${maLn}**`],
      [fa.rich.rowCross, B(bull ? fa.rich.crossUp : fa.rich.crossDown)],
      [fa.rich.rowClose, B(priceFa(closePrice))],
      [fa.rich.rowMa, B(priceFa(maValue))],
      [fa.rich.rowCloseTime, `![زمان](tg://time?unix=${Math.floor(closeTime / 1000)}&format=ih)`],
      [fa.rich.rowTf, B(toFa(a.tf))],
    ],
    alertId: a.id,
    details: [
      fa.rich.legendTwo,
      fa.rich.maDetail(toFa(a.tf), a.direction === "below" ? fa.rich.condBelow : fa.rich.condAbove, maLn),
      fa.rich.maLive,
      fa.rich.riskHint,
    ],
    deleteOnly: true,
  });
}

/** پیامِ «تماسِ قیمت با MA» — نه کراس؛ لمسِ خط توسطِ بازه‌ی کندلِ بسته */
export function richMaTouchAlert(a: AlertRow, closePrice: number, maValue: number, closeTime: number): string {
  const maLn = fmtMa(a.params.maType ?? "ema", a.params.maPeriod ?? 200);
  return renderAlertMarkdown({
    band: "flat",
    title: fa.rich.touchTitle(maLn, coinTitle(a.symbol)),
    rows: [
      [fa.rich.rowTf, B(toFa(a.tf))],
      [fa.rich.rowMa, B(priceFa(maValue))],
      [fa.rich.rowClose, B(priceFa(closePrice))],
      [fa.rich.rowCloseTime, `![زمان](tg://time?unix=${Math.floor(closeTime / 1000)}&format=ih)`],
    ],
    alertId: a.id,
    details: [
      fa.rich.touchWhat,
      fa.rich.touchTrend,
      fa.rich.touchOnce,
      fa.rich.riskHint,
    ],
    deleteOnly: true,
  });
}

/** پیامِ «بریک‌اوتِ پرحجم از MA» — کراسِ تازهٔ هر دو جهت با تأییدِ حجم + بایاسِ SMA200 روزانه */
export function richMaVolumeAlert(a: AlertRow, closePrice: number, maValue: number, closeTime: number, volRatio: number, bias?: "up" | "down" | null): string {
  const maLn = fmtMa(a.params.maType ?? "ema", a.params.maPeriod ?? 200);
  const bull = closePrice > maValue;
  return renderAlertMarkdown({
    band: bull ? "bull" : "bear",
    title: fa.rich.volTitle(maLn, coinTitle(a.symbol)),
    rows: [
      [fa.rich.rowCross, B(bull ? fa.rich.crossUp : fa.rich.crossDown)],
      [fa.rich.rowMa, B(priceFa(maValue))],
      [fa.rich.rowClose, B(priceFa(closePrice))],
      [fa.rich.volRatioRow, B(fa.rich.volRatioVal(priceFa(volRatio)))],
      [fa.rich.rowCloseTime, `![زمان](tg://time?unix=${Math.floor(closeTime / 1000)}&format=ih)`],
      [fa.rich.rowTf, B(toFa(a.tf))],
    ],
    alertId: a.id,
    details: [
      fa.rich.volExplain(priceFa(a.params.volMult ?? 2), toFa(String(a.params.volWindow ?? 20))),
      ...(bias === "up" ? [fa.rich.biasUp] : bias === "down" ? [fa.rich.biasDown] : []),
      fa.rich.maLive,
      fa.rich.riskHint,
    ],
    deleteOnly: true,
  });
}

/** برای هشدار قیمتِ درصدی: جمله‌ی هدف با درصد */
export function priceTargetDescription(a: AlertRow): string {
  if (a.direction === "above") {
    return a.params.pct != null && a.params.basePrice != null
      ? fa.rich.abovePct(priceFa(a.target ?? 0), priceFa(a.params.pct))
      : fa.rich.abovePlain(priceFa(a.target ?? 0));
  }
  if (a.direction === "below") {
    return a.params.pct != null
      ? fa.rich.belowPct(priceFa(a.target ?? 0), priceFa(a.params.pct))
      : fa.rich.belowPlain(priceFa(a.target ?? 0));
  }
  if (a.direction === "inside") {
    return a.target != null && a.target2 != null ? rangeIn(priceFa(a.target), priceFa(a.target2)) : "—";
  }
  if (a.direction === "outside") {
    return a.target != null && a.target2 != null ? rangeOut(priceFa(a.target), priceFa(a.target2)) : "—";
  }
  return "—";
}

/** توصیفِ یک‌خطیِ هشدار — منبعِ مشترکِ «⚠️ هشدارهای فعال» و پیام‌هایِ ساده */
export function describeAlert(a: AlertRow): string {
  const dir = a.direction === "below" ? alertDesc.dirBelow : alertDesc.dirAbove;
  switch (a.type) {
    case "price": {
      if (a.direction === "inside" && a.target != null && a.target2 != null)
        return alertDesc.inRange(priceFa(Math.min(a.target, a.target2)), priceFa(Math.max(a.target, a.target2)));
      if (a.direction === "outside" && a.target != null && a.target2 != null)
        return alertDesc.outRange(priceFa(Math.min(a.target, a.target2)), priceFa(Math.max(a.target, a.target2)));
      return alertDesc.pxRow(dir, priceFa(a.target ?? 0));
    }
    case "consolidation":
      return a.params.atrMult != null
        ? alertDesc.consRowAtr(priceFa(a.params.atrMult), priceFa(a.params.minHours ?? 12), toFa(a.tf))
        : alertDesc.consRow(priceFa(a.params.rangePct ?? 4), priceFa(a.params.minHours ?? 12), toFa(a.tf));
    case "ma": {
      const maTxt = `${(a.params.maType ?? "ema").toUpperCase()}(${toFa(String(a.params.maPeriod ?? 200))})`;
      if (a.params.mode === "touch") return alertDesc.touchRow(maTxt, toFa(a.tf));
      if (a.params.mode === "cross_volume") return alertDesc.volRow(maTxt, toFa(a.tf));
      return alertDesc.maRow(dir, maTxt, toFa(a.tf));
    }
    default:
      return String(a.type);
  }
}
