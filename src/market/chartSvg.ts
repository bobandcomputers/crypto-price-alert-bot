/** ورودی و خروجی خالص: CDN کندل‌ها → رشته‌ی SVG چارت قندلی (بدون وابستگیِ Runtime) */
import type { Kline } from "./kucoin.ts";
import type { MaSeries } from "../indicators/ma.ts";
import { chartPalette, type ChartPalette, type ChartThemeId } from "./themes.ts";

// ---------- پالتِ پیش‌فرض (تمِ تیره) — شناسه‌ی تم از opts.theme خوانده می‌شود ----------
export const C = chartPalette("dark");

/** نواحیِ S/R روی چارت — نوارِ نیمه‌شفاف زیرِ کندل‌ها */
export interface ChartZoneOverlay {
  lower: number;
  upper: number;
  kind: "support" | "resistance" | "context";
  /** منطقهٔ کانونی = همان رویدادِ پیام — پررنگ با لبه و برچسب */
  focus?: boolean;
  /** برچسبِ سطح — حرفِ نقش (S/R) و قیمت؛ هر سطحِ برچسب‌دار لبه و برچسبِ خودش را با رنگِ نقش می‌گیرد */
  label?: string;
}

/** خط‌های سطحِ تاریخی (ATH/ATL) — خط‌چین */
export interface ChartMark {
  price: number;
  label: string;
  color?: string;
}

export interface ChartOptions {
  symbol: string;
  interval: string;
  /** مقادیر MA هم‌طولِ candles برای رسم خط میانگین (خالی = رسم نکن) */
  maSeries?: MaSeries;
  maLabel?: string;
  /** نواحیِ S/R — کانونی پررنگ، بقیهٔ مناطق محیطی کم‌رنگ */
  zones?: ChartZoneOverlay[];
  /** خط‌چینِ سقف/کفِ تاریخی */
  marks?: ChartMark[];
  /** تمِ رنگی — نامشخص = «تیره» (خروجیِ پیش از تم‌سازی) */
  theme?: ChartThemeId;
}

const W = 960;
const H = 540;
const PAD = { l: 16, r: 78, t: 36, b: 30 };
const PRICE_H = 380;
const VOL_H = 64;
const VOL_GAP = 12;

export function buildCandleSvg(candles: Kline[], opts: ChartOptions): string {
  const n = candles.length;
  if (n === 0) throw new Error("no candles");
  const all = candles;
  const maS = opts.maSeries ?? [];
  const P: ChartPalette = chartPalette(opts.theme);

  // دامنه‌ی قیمت از قیمت‌های رسم‌شده + MA
  let lo = Math.min(...all.map((k) => k.low));
  let hi = Math.max(...all.map((k) => k.high));
  for (const v of maS) if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const pad = (hi - lo) * 0.06 || hi * 0.01 || 1;
  lo -= pad; hi += pad;

  const plotW = W - PAD.l - PAD.r;
  const xOf = (i: number) => PAD.l + (plotW / n) * (i + 0.5);
  const candleW = Math.max(2, Math.min(14, (plotW / n) * 0.62));
  const yOf = (p: number) => PAD.t + ((hi - p) / (hi - lo)) * PRICE_H;
  const maxVol = Math.max(...all.map((k) => k.volume), 1);
  const volBase = PAD.t + PRICE_H + VOL_GAP;
  const volHOf = (v: number) => (v / maxVol) * VOL_H;

  const fmtAxis = (v: number) => Number.isFinite(v) ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "—";

  const parts: string[] = [];

  // پس‌زمینه
  parts.push(`<rect width="${W}" height="${H}" fill="${P.bg}"/>`);

  // عنوان
  const lastC = all[n - 1];
  const lastPrice = lastC.close;
  const changePct = ((lastPrice - all[0].open) / all[0].open) * 100;
  const chColor = changePct >= 0 ? P.up : P.down;
  parts.push(
    `<text x="${PAD.l}" y="24" font-family="Vazirmatn" font-size="18" font-weight="600" fill="${P.textStrong}">${opts.symbol} · ${opts.interval}</text>`,
    opts.maLabel
      ? `<text x="${W - PAD.r - 10}" y="24" font-family="Vazirmatn" font-size="14" font-weight="600" fill="${P.ma}" text-anchor="end">${opts.maLabel}</text>`
      : "",
    `<text x="${W / 2}" y="24" font-family="Vazirmatn" font-size="14" fill="${chColor}" text-anchor="middle">${changePct >= 0 ? "+" : ""}${fmtAxis(changePct)}%</text>`
  );

  // شبکه و برچسب محور عمودی (راست)
  const rows = 5;
  for (let i = 0; i <= rows; i++) {
    const p = lo + ((hi - lo) * i) / rows;
    const y = yOf(p);
    parts.push(`<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y}" y2="${y}" stroke="${P.grid}" stroke-width="1"/>`);
    parts.push(
      `<text x="${W - PAD.r + 8}" y="${y + 4}" font-family="Vazirmatn" font-size="12" fill="${P.text}">${fmtAxis(p)}</text>`
    );
  }

  // نواحیِ S/R — زیرِ کندل‌ها تا کندل‌ها خوانا بمانند
  const clampY = (y: number) => Math.max(PAD.t, Math.min(PAD.t + PRICE_H, y));
  if (opts.zones?.length) {
    for (const z of opts.zones) {
      const yT = clampY(yOf(z.upper));
      const yB = clampY(yOf(z.lower));
      if (yB <= PAD.t || yT >= PAD.t + PRICE_H) continue; // بیرون از قابِ قیمتی
      const fill = z.kind === "support" ? P.zoneSupport : z.kind === "resistance" ? P.zoneResist : P.zoneContext;
      const op = z.focus ? 0.24 : 0.09;
      parts.push(
        `<rect x="${PAD.l}" y="${yT.toFixed(1)}" width="${plotW}" height="${Math.max(2, yB - yT).toFixed(1)}" fill="${fill}" opacity="${op}" rx="3"/>`
      );
    }
  }

  // کندل‌ها + حجم‌ها
  for (let i = 0; i < n; i++) {
    const k = all[i];
    const up = k.close >= k.open;
    const color = up ? P.up : P.down;
    const x = xOf(i);
    const yH = yOf(k.high);
    const yL = yOf(k.low);
    const yO = yOf(k.open);
    const yC = yOf(k.close);
    const top = Math.min(yO, yC);
    const body = Math.max(1.5, Math.abs(yC - yO));
    parts.push(`<line x1="${x}" x2="${x}" y1="${yH}" y2="${yL}" stroke="${color}" stroke-width="1.2"/>`);
    parts.push(`<rect x="${x - candleW / 2}" y="${top}" width="${candleW}" height="${body}" fill="${color}" rx="1"/>`);
    const vh = volHOf(k.volume);
    parts.push(
      `<rect x="${x - candleW / 2}" y="${volBase + (VOL_H - vh)}" width="${candleW}" height="${vh}" fill="${color}" opacity="0.45" rx="1"/>`
    );
  }

  // خط MA
  if (opts.maSeries) {
    const pts: string[] = [];
    for (let i = 0; i < n; i++) {
      const v = maS[i];
      if (v == null) continue;
      pts.push(`${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`);
    }
    if (pts.length > 1) {
      parts.push(`<polyline points="${pts.join(" ")}" fill="none" stroke="${P.ma}" stroke-width="1.8" opacity="0.95"/>`);
    }
  }

  // لبه‌هایِ سطح‌ها + خط‌چینِ سقف/کفِ تاریخی — رویِ کندل‌ها؛ رنگ و برچسب، از نقشِ سطح
  if (opts.zones?.length) {
    for (const z of opts.zones) {
      if (!z.focus && !z.label) continue;
      const col = z.kind === "support" ? P.zoneSupport : z.kind === "resistance" ? P.zoneResist : P.zoneContext;
      const op = z.focus ? 0.9 : 0.45;
      for (const p of [z.lower, z.upper]) {
        const y = clampY(yOf(p));
        parts.push(
          `<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${col}" stroke-width="${z.focus ? 1.6 : 1.2}" stroke-opacity="${op}"/>`
        );
        // برچسبِ لبه فقط برای کانونیِ بی‌برچسب — مانند چارتِ رویدادها
        if (z.focus && !z.label) {
          parts.push(
            `<text x="${W - PAD.r + 8}" y="${(y + 4).toFixed(1)}" font-family="Vazirmatn" font-size="12" font-weight="600" fill="${col}">${fmtAxis(p)}</text>`
          );
        }
      }
      // برچسبِ سطح — یک بار روی مرزِ راست، با حرفِ نقش (S/R) و قیمتِ سطح
      if (z.label) {
        const yMid = clampY(yOf((z.lower + z.upper) / 2));
        parts.push(
          `<text x="${W - PAD.r + 8}" y="${(yMid + 4).toFixed(1)}" font-family="Vazirmatn" font-size="11" font-weight="600" fill="${col}" fill-opacity="${z.focus ? 1 : 0.75}">${z.label}</text>`
        );
      }
    }
  }
  if (opts.marks?.length) {
    for (const m of opts.marks) {
      const y = clampY(yOf(m.price));
      const col = m.color ?? P.mark;
      parts.push(
        `<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${col}" stroke-width="1.4" stroke-dasharray="7 5" opacity="0.95"/>`,
        `<text x="${W - PAD.r + 8}" y="${(y + 4).toFixed(1)}" font-family="Vazirmatn" font-size="12" font-weight="600" fill="${col}">${m.label}</text>`
      );
    }
  }

  // خط قیمت آخر (نشانگر)
  const yLast = yOf(lastPrice);
  parts.push(
    `<line x1="${PAD.l}" x2="${W - PAD.r}" y1="${yLast}" y2="${yLast}" stroke="${P.lastPrice}" stroke-width="1" stroke-dasharray="4 4"/>`,
    `<rect x="${W - PAD.r + 2}" y="${yLast - 9}" width="${PAD.r - 8}" height="18" rx="4" fill="${P.lastPriceTag}"/>`,
    `<text x="${W - PAD.r + 8}" y="${yLast + 4}" font-family="Vazirmatn" font-size="12" font-weight="600" fill="${P.textStrong}">${fmtAxis(lastPrice)}</text>`
  );

  // برچسب زمان (ساعتِ تهران) زیر چارت
  const step = Math.max(1, Math.floor(n / 6));
  const axisTehran = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tehran",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const axisLabel = (ts: number): string => {
    // قالبِ قطعی: ماه-روز ساعت:دقیقه به ساعتِ تهران (h23 تا نیمه‌شب «۲۴» نشود)
    const p = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(ts));
    const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
    return `${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
  };
  for (let i = n - 1; i >= 0; i -= step) {
    const label = axisLabel(all[i].openTime);
    parts.push(
      `<text x="${xOf(i).toFixed(0)}" y="${H - 10}" font-family="Vazirmatn" font-size="11" fill="${P.text}" text-anchor="middle">${label}</text>`
    );
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    parts.join("") +
    `</svg>`
  );
}
