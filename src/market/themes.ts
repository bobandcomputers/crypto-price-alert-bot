/** تم‌های رنگیِ چارت — انتخابِ کاربر در «⚙️ تنظیمات» ذخیره می‌شود */

/** اجزای پالتِ چارت — هر تم باید همه را داشته باشد */
export interface ChartPalette {
  bg: string;
  grid: string;
  text: string;
  textStrong: string;
  up: string;
  down: string;
  ma: string;
  /** خط‌چینِ قیمتِ آخر */
  lastPrice: string;
  /** پس‌زمینه‌ی کپسولِ برچسبِ قیمتِ آخر */
  lastPriceTag: string;
  /** نواحیِ S/R + لبه‌ی کانونی */
  zoneSupport: string;
  zoneResist: string;
  zoneContext: string;
  /** خط‌چینِ سقف/کفِ تاریخی (وقتی رنگِ سفارشی نیامده) */
  mark: string;
}

export type ChartThemeId = "dark" | "night" | "light";

/** تم‌ها — شناسه → پالت. dark دقیقاً مقادیرِ پیش از تم‌سازی است (سازگاریِ کامل) */
export const CHART_THEMES: Record<ChartThemeId, ChartPalette> = {
  dark: {
    bg: "#0e1116",
    grid: "#1e2430",
    text: "#8a93a2",
    textStrong: "#e6e9ef",
    up: "#2ebd85",
    down: "#f6465d",
    ma: "#f0b90b",
    lastPrice: "#ffffff88",
    lastPriceTag: "#2b3446",
    zoneSupport: "#22c55e",
    zoneResist: "#ef4444",
    zoneContext: "#e5c07b",
    mark: "#f0b429",
  },
  night: {
    bg: "#0b1026",
    grid: "#1c2a4a",
    text: "#7387b2",
    textStrong: "#dfe6ff",
    up: "#26d0a5",
    down: "#ff5f7a",
    ma: "#ffd166",
    lastPrice: "#ffffff8c",
    lastPriceTag: "#223156",
    zoneSupport: "#34d399",
    zoneResist: "#fb7185",
    zoneContext: "#94a3b8",
    mark: "#fbbf24",
  },
  light: {
    bg: "#ffffff",
    grid: "#e6e9ef",
    text: "#5c6673",
    textStrong: "#111827",
    up: "#0f9d68",
    down: "#e03e4e",
    ma: "#b7791f",
    lastPrice: "#11182788",
    lastPriceTag: "#eef1f6",
    zoneSupport: "#16a34a",
    zoneResist: "#dc2626",
    zoneContext: "#a16207",
    mark: "#b45309",
  },
};

/** برچسب‌های فارسیِ تم‌ها — برای دکمه‌های پنلِ تنظیمات */
export const CHART_THEME_LABELS: Record<ChartThemeId, string> = {
  dark: "🌑 تیره",
  night: "🌆 آبیِ شب",
  light: "☀️ روشن",
};

export function chartPalette(theme: string | undefined): ChartPalette {
  if (theme === "night" || theme === "light") return CHART_THEMES[theme];
  return CHART_THEMES.dark;
}

/** شناسهٔ امنِ تم از DB (متنِ آزاد) — ناشناخته = تیره */
export function chartThemeId(v: string | undefined): ChartThemeId {
  return v === "night" || v === "light" ? v : "dark";
}

/** برچسبِ امنِ تم برای دکمه‌های پنل — ناشناخته = برچسبِ تیره */
export function chartThemeLabel(v: string | undefined): string {
  return CHART_THEME_LABELS[chartThemeId(v)];
}
