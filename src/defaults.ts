/** مقادیر پیش‌فرض که در همه‌جا مرجع هستند */
export const DEFAULTS = {  /** تایم‌فریم پیش‌فرضِ هشدار و چارت */
  settings: {
    tf: "4h",
    consolid_pct: 4,
    consolid_hours: 12,
    ma_type: "ema" as "ema" | "sma",
    ma_period: 200,
    ma_tf: "4h",
    theme: "dark",
    /** نواحیِ S/R روی چارتِ /price — ۰ = خاموش، ۱ = روشن */
    sr_zones: 1,
    /** کانسولیدیشنِ خودکارِ واچ‌لیست — ۰ = خاموش، ۱ = روشن */
    cons_auto: 1,
  },
  /** چارتِ /price : تعداد کندل رسم‌شده و خط MA روی چارت */
  chart: {
    candles: 100,
    maPeriod: 200,
  },
  /** سقف نرخ ارسال نوتیفیکیشن در کرون (پیام در ثانیه) */
  notifyPerSecond: 18,
  /** بازه‌ی عمر کش‌ها (ثانیه) — حداقل KV تلگرام/کلادفلر ۶۰ است */
  ttl: {
    ticker: 60,
    stats24: 60,
    // ۱۸۰ ثانیه: زیر طوفانِ 429 هزینه‌ی هر fetch کندل زیاد است؛
    // برای تایم‌فریم‌های ۴ساعت+ کهنه‌شدنِ ۳ دقیقه‌ای مشکلی ندارد.
    klines: 180,
    symbol: 86_400,
  },
} as const;

const TF_HOURS: Record<string, number> = {
  "5m": 1 / 12,
  "15m": 0.25,
  "30m": 0.5,
  "1h": 1,
  "2h": 2,
  "3h": 3,
  "4h": 4,
  "6h": 6,
  "8h": 8,
  "12h": 12,
  "1d": 24,
  "3d": 72,
  "1w": 168,
};

export const USER_TIMEFRAMES = ["1h", "2h", "4h", "6h", "12h", "1d"] as const;

export function tfHours(tf: string): number {
  return TF_HOURS[tf] ?? 4;
}

export function isTf(tf: string): boolean {
  return tf in TF_HOURS;
}
