/**
 * هسته‌ی سنجشِ حمایت/مقاومت — توابعِ خالص و بدونِ دسترسی‌به‌شبکه.
 * باورِ پایه: کندلِ «بسته‌شده» تنها منبعِ ماست؛ هیچ رویدادی از کندلِ ناتمام ساخته نمی‌شود.
 */
import type { Kline } from "../market/kucoin.ts";

// ---------- انواع ----------

export type SrRole = "support" | "resistance";
export type SrLifecycle =
  | "confirmed" // فعال و معتبر
  | "broken" // یکی دو نفری شکسته شده؛ هنوز نقشِ نو تایید نشده
  | "pending_reversal" // بازگشت به منطقه برای ریتست در جریان است
  | "role_reversed" // نقشِ نو به‌طورِ ساختیافته تایید شد
  | "invalidated"; // با دلیلِ ساختاری باطل شد

export interface SrReaction {
  t: number; // زمانِ آخرینِ کندلِ برخورد
  mag: number; // اندازه‌ی حرکتِ پس از برخورد بر حسبِ ATR
  volRatio: number; // حجمِ کندلِ برخورد به میانگینِ حجم
}

export interface SrZone {
  zone_id: string;
  symbol: string;
  tf: string;
  lower: number;
  upper: number;
  center: number;
  role: SrRole; // نقشِ کنونی
  prior_role: SrRole | null; // نقشِ پیشین (بعد از برعکس‌شدن حفظ می‌شود)
  lifecycle: SrLifecycle;
  broken_dir: "below" | "above" | null;
  reactions: SrReaction[];
  /** رفضِ ریتستِ نقشِ نو — برای ROLE_REVERSAL_REJECTED */
  reversal_rejected_at: number | null;
  /** اپوک برای ثبتِ دوباره‌پذیرِ APPROACHING/TOUCHED: خروج از محدوده + ورود دوباره = اپوی جدید */
  epoch: number;
  /** نشانگرِ پردازشِ کندل — رویدادها فقط از کندل‌های «بعد از» این زمان؛ هیچ بازپخشیِ تاریخ ممنوع */
  last_processed_candle: number;
  /** آخری که منطقه «نگاه» شده — برای محاسبه‌ی recency */
  last_activity_at: number;
}

/**
 * نقشِ «عملی» منطقه — تا وقتی برعکس‌شدنِ نقش تایید نشده، منطقهٔ شکسته سدِ آن‌سو است:
 * حمایتی که زیرش شکسته = مقاومتِ بالاسری؛ مقاومتی که بالایش شکسته = حمایتِ بازگشتی.
 * بعد از تاییدِ برعکس‌شدن، broken_dir پاک می‌شود و همین تابع roleِ نو را برمی‌گرداند — هم‌جا یک حقیقت.
 */
export function effectiveRole(z: Pick<SrZone, "role" | "broken_dir">): SrRole {
  if (z.broken_dir === "below") return "resistance";
  if (z.broken_dir === "above") return "support";
  return z.role;
}

export interface SrParams {
  pivotLeft: number; // ۴
  pivotRight: number; // ۴
  clusterAtr: number; // ۰٫۵ — فاصله‌ی خوشه‌بندی
  halfAtr: number; // ۰٫۲ نصفِ عرضِ منطقه
  breakAtr: number; // ۰٫۲ بافرِ شکست
  proxAtr: number; // ۰٫۵ آستانه‌ی نزدیک‌بودن
  minReactions: number; // ۲ برخوردِ مستقل برای اعتبار منطقه
  reactionMinMove: number; // ۰٫۷۵ حرکتِ بعد از برخورد (بر حسبِ ATR) برای شمارشِ «مخل»
  reactionWindow: number; // ۱۲ — کندل‌هایی پس از خروج که حرکت دیده شود
  gaussFar: number; // ۲ — فواصلِ دورتر از این × ATR اپوک را تازه می‌کند
}

export const SR_PARAMS: SrParams = {
  // تصمیمِ ثبت‌شده: ATR اشتراکی است — همه‌ی نمادها از همین پیش‌فرض‌ها استفاده می‌کنند؛
  // تنظیمِ per-alert فقط اگر بعداً کاربر صریحاً بخواهد.
  pivotLeft: 4,
  pivotRight: 4,
  clusterAtr: 0.5,
  halfAtr: 0.2,
  breakAtr: 0.2,
  proxAtr: 0.5,
  minReactions: 2,
  reactionMinMove: 0.75,
  reactionWindow: 12,
  gaussFar: 2,
};

// ---------- ATR وایلدر ----------

export function wilderAtr(cks: Kline[], period = 14): { atr: number; series: number[] } {
  if (cks.length < period + 1) return { atr: NaN, series: [] };
  let prevClose = cks[0].close;
  const series: number[] = [];
  let sum = 0;
  for (let i = 1; i <= period; i++) {
    const c = cks[i];
    sum += Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    prevClose = c.close;
  }
  let atr = sum / period;
  series.push(atr);
  for (let i = period + 1; i < cks.length; i++) {
    const c = cks[i];
    const tr = Math.max(c.high - c.low, Math.abs(c.high - prevClose), Math.abs(c.low - prevClose));
    atr = (atr * (period - 1) + tr) / period;
    series.push(atr);
    prevClose = c.close;
  }
  return { atr, series };
}

// ---------- سوئینگ‌های ۴/۴ ----------

export interface Pivot {
  t: number;
  price: number;
  kind: SrRole; // high → مقاومت، low → حمایت
  /** زمانِ تایید — چهار کندلِ سمتِ راست بسته شدند */
  confirmedAt: number;
}

export function swingPivots(cks: Kline[], p: SrParams): Pivot[] {
  const out: Pivot[] = [];
  const L = p.pivotLeft, R = p.pivotRight;
  for (let i = L; i < cks.length - R; i++) {
    // هر دو سو نشانه‌روی — سوئینگِ تاییدشده فقط با بسته‌شدنِ کندل‌های راست معنا می‌گیرد
    const c = cks[i];
    let isHigh = true, isLow = true;
    for (let j = i - L; j <= i + R; j++) {
      if (j === i) continue;
      if (cks[j].high >= c.high) isHigh = false;
      if (cks[j].low <= c.low) isLow = false;
    }
    if (isHigh) out.push({ t: c.openTime, price: c.high, kind: "resistance", confirmedAt: cks[i + R].closeTime });
    if (isLow) out.push({ t: c.openTime, price: c.low, kind: "support", confirmedAt: cks[i + R].closeTime });
  }
  return out;
}

// ---------- خوشه‌بندیِ پیوت‌ها به «منطقه» ----------

function zoneIdOf(side: string, center: number): string {
  const seed = center >= 1 ? Math.round(center * 100) / 100 : Math.round(center * 10000) / 10000;
  return `z-${side}-${String(seed).replace(".", "_")}`;
}

export function clusterPivots(pivots: Pivot[], atr: number, p: SrParams, symbol: string, tf: string): SrZone[] {
  const dist = p.clusterAtr * atr;
  const half = p.halfAtr * atr;
  const sorted = pivots.slice().sort((a, b) => a.price - b.price);
  const zones: SrZone[] = [];
  let cluster: Pivot[] = [];
  const flush = () => {
    if (cluster.length === 0 || !Number.isFinite(atr) || atr <= 0) { cluster = []; return; }
    const center = cluster.reduce((s, q) => s + q.price, 0) / cluster.length;
    const highs = cluster.filter((q) => q.kind === "resistance").length;
    const lows = cluster.length - highs;
    const role: SrRole = highs >= lows ? "resistance" : "support";
    zones.push({
      zone_id: zoneIdOf(role, center),
      symbol,
      tf,
      lower: center - half,
      upper: center + half,
      center,
      role,
      prior_role: null,
      lifecycle: cluster.length >= p.minReactions ? "confirmed" : "confirmed", // ندارِ برخورد بعداً از کندل‌ها می‌آید
      broken_dir: null,
      reactions: [],
      reversal_rejected_at: null,
      epoch: 0,
      last_processed_candle: 0,
      last_activity_at: Math.max(...cluster.map((q) => q.confirmedAt)),
    });
    cluster = [];
  };
  for (const q of sorted) {
    if (cluster.length > 0 && q.price - cluster[cluster.length - 1].price > dist) flush();
    cluster.push(q);
  }
  flush();
  return zones;
}

// ---------- برخوردها (مستقل، نه هر کندلِ تماس) ----------

const inZone = (z: SrZone, c: Kline): boolean => c.low <= z.upper && c.high >= z.lower;

/**
 * شمارشِ برخوردهای مستقل: کندل‌های متوالی که به یک منطقه می‌خورند «یک» برخوردند؛
 * برخورد گرو وقتی پایه می‌شود که بعد از خروج، حرکتِ موئثرِ ≥ reactionMinMove×ATR دیده شود.
 */
export function fillReactions(z: SrZone, cks: Kline[], atr: number, p: SrParams): void {
  if (!Number.isFinite(atr) || atr <= 0 || cks.length === 0) return;
  const avgVol = cks.slice(-20).reduce((s, c) => s + c.volume, 0) / 20 || 0;
  let inRun = false;
  let runLastIdx = -1;
  const done: SrReaction[] = z.reactions; // برخوردهای پیشین حفظ می‌شوند — شمارشِ دوباره ممنوع
  const hasAt = (t: number) => done.some((r) => Math.abs(r.t - t) < 60_000);
  for (let i = 0; i < cks.length; i++) {
    if (inRun) {
      if (inZone(z, cks[i])) {
        runLastIdx = i; // ادامه‌ی همان تعاملِ پیوسته — برخوردِ جدا حساب نمی‌شود
        continue;
      }
      const mag = reactionMagnitude(z, cks, runLastIdx, atr, p);
      if (mag >= p.reactionMinMove) {
        const t = cks[runLastIdx].openTime;
        if (!hasAt(t)) done.push({ t, mag, volRatio: cks[runLastIdx].volume / (avgVol || 1) });
      }
      inRun = false;
    } else if (inZone(z, cks[i])) {
      inRun = true;
      runLastIdx = i;
    }
  }
  z.reactions = done.slice(-8); // حافظه‌ی محدود — آخرین ۸ برخورد کافی است
  z.last_activity_at = Math.max(z.last_activity_at, ...done.map((r) => r.t));
}

function reactionMagnitude(z: SrZone, cks: Kline[], fromIdx: number, atr: number, p: SrParams): number {
  if (atr <= 0) return 0;
  const end = Math.min(cks.length, fromIdx + 2 + p.reactionWindow);
  let best = 0;
  for (let i = fromIdx + 1; i < end; i++) {
    const c = cks[i];
    // مقاومت: فروریختن رو به پایین | حمایت: جهش رو به بالا — دورتر شدن از خودِ منطقه
    const d = z.role === "resistance" ? z.lower - c.low : c.high - z.upper;
    if (d > best) best = d;
    if (inZone(z, c)) break; // برگشت به منطقه — حرکت تمام شد
  }
  return best / atr;
}

// ---------- چرخه‌ی حالت: شکست / ریتست / برعکس‌شدنِ نقش ----------

export interface ZoneEvent {
  type: string; // نام رویداد (مثال: ZONE_BROKEN)
  zone: SrZone;
  candleTime: number; // زمانِ کندلِ تاییدِ رویداد
  price: number; // قیمتِ کندلِ تایید
  note: string; // توضیحِ کوتاهِ فارسی
}

/** گذرِ یک کندل از وضعیت‌های منطقه — فقط با کندلِ بسته‌شده صدا زده می‌شود */
export function evalZoneCandles(prev: SrZone, cks: Kline[], atr: number, p: SrParams): { zone: SrZone; events: ZoneEvent[] } {
  const z: SrZone = JSON.parse(JSON.stringify(prev)); // حافظه‌ی نقشِ پیشین باید بماند
  const events: ZoneEvent[] = [];
  if (cks.length === 0 || !Number.isFinite(atr) || atr <= 0) return { zone: z, events };
  // مهاجرتِ بی‌سروصدا: منطقه‌های قدیمی بدون نشانگر، از همین «الان» شروع می‌کنند
  z.last_processed_candle ??= cks[cks.length - 1].openTime;
  const breakBuf = p.breakAtr * atr;

  for (const c of cks) {
    if (c.openTime <= z.last_processed_candle) continue; // قبلاً پردازش شده — بازپخشِ تاریخ ممنوع
    if (z.lifecycle === "invalidated") break;
    z.last_processed_candle = c.openTime;
    const closeBelow = c.close < z.lower - breakBuf;
    const closeAbove = c.close > z.upper + breakBuf;

    if (z.lifecycle === "confirmed") {
      if (z.role === "support" && closeBelow) {
        z.lifecycle = "broken";
        z.broken_dir = "below";
        events.push({ type: "ZONE_BROKEN", zone: z, candleTime: c.openTime, price: c.close, note: "بسته‌شدن کندل زیر ناحیهٔ حمایت — شکست به پایین تأیید شد" });
        events.push({ type: "ROLE_REVERSAL_PENDING", zone: z, candleTime: c.openTime, price: c.close, note: "حمایت شکسته شد؛ ریتست برای بررسی تبدیل آن به مقاومت در انتظار است" });
      } else if (z.role === "resistance" && closeAbove) {
        z.lifecycle = "broken";
        z.broken_dir = "above";
        events.push({ type: "ZONE_BROKEN", zone: z, candleTime: c.openTime, price: c.close, note: "بسته‌شدن کندل بالای ناحیهٔ مقاومت — شکست به بالا تأیید شد" });
        events.push({ type: "ROLE_REVERSAL_PENDING", zone: z, candleTime: c.openTime, price: c.close, note: "مقاومت شکسته شد؛ ریتست برای بررسی تبدیل آن به حمایت در انتظار است" });
      }
    } else if (z.lifecycle === "broken" || z.lifecycle === "pending_reversal") {
      const dir = z.broken_dir ?? "below";
      const backInside = inZone(z, c);
      if (dir === "below") {
        // حمایت شکسته زیر؛ لزومِ برگشتِ از پایین به منطقه
        if (z.lifecycle === "broken" && (backInside || c.close > z.lower)) z.lifecycle = "pending_reversal";
        else if (z.lifecycle === "pending_reversal") {
          if (closeBelow) {
            // ریتست از پایین رد شد — قیمت به منطقه خورد و پایین‌تر بسته شد؛ همین ردشدن، قطعیتِ مقاومتِ نو است
            z.lifecycle = "role_reversed";
            z.prior_role = "support";
            z.role = "resistance";
            z.broken_dir = null;
            events.push({ type: "SUPPORT_TO_RESISTANCE_CONFIRMED", zone: z, candleTime: c.openTime, price: c.close, note: "ریتست از پایین ناموفق بود — قیمت ناحیه را لمس کرد و زیر آن بسته شد؛ حمایت قبلی اکنون نقش مقاومت دارد" });
          } else if (closeAbove) {
            // بازپس‌گیری — قیمت دوباره بالای منطقه بست؛ شکست رد شد و حمایت پابرجاست
            z.lifecycle = "confirmed";
            z.broken_dir = null;
            z.reversal_rejected_at = c.openTime;
            events.push({ type: "ROLE_REVERSAL_REJECTED", zone: z, candleTime: c.openTime, price: c.close, note: "شکست به پایین تأیید نشد — قیمت دوباره بالای ناحیهٔ حمایت بسته شد و حمایت پابرجا ماند" });
          }
        }
      } else {
        // مقاومتِ شکسته بالا؛ برگشت از بالا — آینه‌یِ کاملِ شاخه‌ی حمایت
        if (z.lifecycle === "broken" && (backInside || c.close < z.upper)) z.lifecycle = "pending_reversal";
        else if (z.lifecycle === "pending_reversal") {
          if (closeAbove) {
            // کف‌گیری — قیمت به منطقه خورد و بالای آن بست؛ همین ردشدن، قطعیتِ حمایتِ نو است
            z.lifecycle = "role_reversed";
            z.prior_role = "resistance";
            z.role = "support";
            z.broken_dir = null;
            events.push({ type: "RESISTANCE_TO_SUPPORT_CONFIRMED", zone: z, candleTime: c.openTime, price: c.close, note: "ریتست موفق بود — قیمت بالای ناحیه بسته شد و مقاومت قبلی اکنون نقش حمایت دارد." });
          } else if (closeBelow) {
            // نفوذ به عقب — قیمت زیرِ منطقه دوباره بست؛ شکست رد شد و مقاومت پابرجاست
            z.lifecycle = "confirmed";
            z.broken_dir = null;
            z.reversal_rejected_at = c.openTime;
            events.push({ type: "ROLE_REVERSAL_REJECTED", zone: z, candleTime: c.openTime, price: c.close, note: "شکست به بالا ناموفق بود — قیمت به ناحیه برگشت و زیر آن بسته شد؛ مقاومت قبلی همچنان پابرجاست." });
          }
        }
      }
    }
  }
  z.last_activity_at = Math.max(z.last_activity_at, ...events.map((e) => e.candleTime));
  return { zone: z, events };
}

// ---------- نمره‌دهی وزنی (۰..۱۰۰) ----------

export interface ZoneScore {
  total: number; // ۰..۱۰۰
  parts: { reactions: number; magnitude: number; recency: number; confluence: number; volume: number };
}

export function scoreZone(z: SrZone, extraTfs: number): ZoneScore {
  const reactC = Math.min(z.reactions.length, 6) / 6; // تا ۶ برخورد سیر می‌شود
  const avgMag = z.reactions.length ? z.reactions.reduce((s, r) => s + Math.min(r.mag / 2, 1), 0) / z.reactions.length : 0;
  const ageMs = Date.now() - Math.max(z.last_activity_at, 0);
  const recency = Math.max(0, 1 - ageMs / (45 * 24 * 3_600_000)); // ۴۵ روز میرایی‌خطی
  const conflu = Math.min(extraTfs, 2) / 2;
  const volValid = z.reactions.length > 0 && z.reactions.some((r) => r.volRatio > 0);
  const vol = volValid ? Math.min(Math.max(...z.reactions.map((r) => r.volRatio)) / 2, 1) : 0;
  const w = { reactions: 0.3, magnitude: 0.25, recency: 0.15, confluence: 0.2, volume: volValid ? 0.1 : 0 };
  const den = w.volume > 0 ? 1 : 0.9; // وزنِ حذف‌شده نرمال می‌شود
  const total = (
    reactC * w.reactions +
    avgMag * w.magnitude +
    recency * w.recency +
    conflu * w.confluence +
    vol * w.volume
  ) / den * 100;
  return { total: Math.round(Math.min(100, Math.max(0, total))), parts: { reactions: reactC, magnitude: avgMag, recency, confluence: conflu, volume: vol } };
}

// ---------- «سطوحِ S/R» — ادغامِ نواحیِ هم‌پوشانِ همهٔ تایم‌فریم‌ها ----------

/**
 * سطحِ واحدِ S/R: زمانی که چند ناحیه از چند تایم‌فریم یک محدوده را ببینند،
 * هم‌پوشان‌ها یکی می‌شوند و «صحیح‌ترین» سطح همان است — رمزارز در همهٔ تایم‌فریم‌ها یک قیمت دارد.
 */
export interface SrLevel {
  lower: number;
  upper: number;
  center: number;
  role: SrRole; // نقشِ عملیِ اکثریتِ اعضا — شکسته‌ها هم با نقشِ عملی
  score: number; // امتیازِ قوی‌ترین عضو — هم‌خیابیِ چندتایم‌فریم، خودش داخلِ امتیاز است
  tf: string; // تایم‌فریمِ عضوِ قوی — تایم‌فریمِ رسمِ چارت بر پایهٔ همین
  reactions: number;
  members: number; // چند ناحیه از چند تایم‌فریم اینجا جمعند — هرچه بیشتر، سطح معتبرتر
}

export interface SrLevelSeed {
  lower: number;
  upper: number;
  center: number;
  role: SrRole;
  score: number;
  tf: string;
  reactions: number;
}

export const intervalOverlap = (a: Pick<SrLevelSeed, "lower" | "upper">, b: Pick<SrLevelSeed, "lower" | "upper">): boolean =>
  a.lower <= b.upper && b.lower <= a.upper;

/** ادغامِ حریصانهٔ ناحیه‌های هم‌پوشان (مرتب بر پایهٔ مرکز) به سطح‌های متمایز */
export function mergeLevelSeeds(seeds: SrLevelSeed[]): SrLevel[] {
  const sorted = seeds.slice().sort((a, b) => a.center - b.center);
  const out: SrLevel[] = [];
  const flush = (cur: SrLevelSeed[]): void => {
    if (cur.length === 0) return;
    const lower = Math.min(...cur.map((s) => s.lower));
    const upper = Math.max(...cur.map((s) => s.upper));
    const best = cur.reduce((a, b) => (b.score > a.score ? b : a));
    const sup = cur.filter((s) => s.role === "support").length;
    // مرکزِ وزنی — قوی‌ترین عضوها دربارهٔ جای واقعیِ سطح واژهٔ آخر را می‌گویند
    const w = cur.reduce((s, x) => s + Math.max(x.score, 1), 0) || 1;
    out.push({
      lower,
      upper,
      center: cur.reduce((s, x) => s + x.center * Math.max(x.score, 1), 0) / w,
      role: sup * 2 > cur.length ? "support" : "resistance",
      score: Math.max(...cur.map((s) => s.score)),
      tf: best.tf,
      reactions: Math.max(...cur.map((s) => s.reactions)),
      members: cur.length,
    });
  };
  let cur: SrLevelSeed[] = [];
  for (const s of sorted) {
    if (cur.length > 0) {
      const top = Math.max(...cur.map((x) => x.upper));
      if (s.lower > top) {
        flush(cur);
        cur = [];
      }
    }
    cur.push(s);
  }
  flush(cur);
  return out;
}
