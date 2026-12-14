/**
 * تستِ هستهٔ الگوهای کندل (بدونِ شبکه): npx tsx scripts/test-patterns.ts
 * سناریوهای مصنوعی — همه بر پایهٔ کندلِ بسته‌شده؛ اعلان فقط با امتیازِ کافی.
 */
import {
  PT_PARAMS,
  advancePt,
  freshPtState,
  wilderAtr,
} from "../src/patterns/core.ts";
import type { Kline } from "../src/market/kucoin.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.error(`  ❌ ${name}`);
  }
}

const H = 3600_000;
let clock = Date.now() - 400 * H;

/** کندلِ مصنوعی با زمانِ قطعیِ صعودی */
function mk(o: number, h: number, l: number, c: number, v: number): Kline {
  clock += H;
  return { openTime: clock, open: o, high: h, low: l, close: c, closeTime: clock + H - 1, volume: v };
}

/** ریزشِ عمیق با کندل‌های نزولیِ پرمدت — زمینهٔ الگوهای برگشتیِ صعودی */
const decline = (from: number, to: number, n: number, v = 150): Kline[] => {
  const out: Kline[] = [];
  const step = (to - from) / n;
  for (let i = 0; i < n; i++) {
    const o = from + step * i;
    const c = from + step * (i + 1);
    out.push(mk(o, o + 0.5, c - 0.5, c, v));
  }
  return out;
};

/** رشدِ عمیق — آینهٔ ریزش */
const rise = (from: number, to: number, n: number, v = 150): Kline[] => {
  const out: Kline[] = [];
  const step = (to - from) / n;
  for (let i = 0; i < n; i++) {
    const o = from + step * i;
    const c = from + step * (i + 1);
    out.push(mk(o, c + 0.5, o - 0.5, c, v));
  }
  return out;
};

/** زیگزاگِ کوچکِ بی‌روند — کندل‌های یک‌درمیانِ سبز/قرمز با بدنهٔ ۰٫۴ */
const calm = (n: number, start: number, v = 150): Kline[] => {
  const out: Kline[] = [];
  let price = start;
  for (let i = 0; i < n; i++) {
    const o = price;
    const c = i % 2 === 0 ? o + 0.4 : o - 0.4;
    out.push(mk(o, Math.max(o, c) + 0.3, Math.min(o, c) - 0.3, c, v));
    price = c;
  }
  return out;
};

function atrOf(cks: Kline[]): number {
  const { atr } = wilderAtr(cks, PT_PARAMS.atrPeriod);
  return atr;
}

// ---------- ۱) انگلفینگ صعودی پس از ریزش + حجمِ رسا ----------

{
  const cks = [...decline(140, 100, 20), ...calm(4, 100)];
  // پیش‌فرض: کندلِ قبلی (آرامِ چهارم) نزولی است — بدنهٔ [۱۰۰٫۰، ۱۰۰٫۴]
  const prev = cks[cks.length - 1]!;
  check("کندلِ قبلی نزولی است (پیش‌شرطِ انگلفینگ)", prev.close < prev.open);
  const pattern = mk(99.5, 100.8, 99.0, 100.8, 400); // بدنه [۹۹٫۵، ۱۰۰٫۸] کل بدنهٔ قبلی رو می‌پوشاند
  cks.push(pattern);
  const atr = atrOf(cks);
  const { st, event } = advancePt(freshPtState(), cks, atr);
  check("انگلفینگ صعودی شناسایی شد", event?.type === "BULL_ENGULF");
  check("حجمِ رسا تأیید شد", event?.volOk === true);
  check("زمینهٔ ریزش تأیید شد", event?.legOk === true);
  check("امتیاز ۳ از ۴ (بدون ناحیه)", event?.score === 3);
  check("نشانگر جلو رفت", st.last_processed_candle === pattern.openTime);
}

// ---------- ۲) الگو با حجمِ کم و بدونِ زمینه — امتیاز ۱ → اعلان نه ----------

{
  const cks = [...decline(140, 100, 20), ...calm(10, 100)];
  cks.push(mk(99.5, 100.8, 99.0, 100.8, 160));
  const atr = atrOf(cks);
  const { event } = advancePt(freshPtState(), cks, atr);
  check("انگلفینگِ بی‌تأیید (حجم کم + بی‌زمینه) → اعلان نه", event === null);
}

// ---------- ۳) انگلفینگ نزولی پس از رشد ----------

{
  const cks = [...rise(100, 140, 20), ...calm(3, 140)];
  // کندلِ قبلی سبز است — بدنهٔ [۱۴۰٫۰، ۱۴۰٫۴]
  const pattern = mk(140.6, 140.9, 99.5 + 40, 99.6 + 40, 400); // بدنهٔ نزولی [۱۳۹٫۶، ۱۴۰٫۶]
  cks.push(pattern);
  const atr = atrOf(cks);
  const { event } = advancePt(freshPtState(), cks, atr);
  check("انگلفینگ نزولی شناسایی شد", event?.type === "BEAR_ENGULF");
  check("زمینهٔ رشد تأیید شد", event?.legOk === true);
}

// ---------- ۴) چکش پس از ریزش + شوتینگ استار پس از رشد ----------

{
  const cks = [...decline(140, 100, 20), ...calm(4, 100)];
  // چکش: بدنهٔ صعودی ۱٫۰، سایهٔ پایینی ۳٫۰، سرِ ۰٫۴ — بدنه از پایینِ کندلِ قبلی بالاتر (انگلفینگ نمی‌شود)
  cks.push(mk(100.6, 102.0, 97.6, 101.6, 400));
  const atr = atrOf(cks);
  const { event } = advancePt(freshPtState(), cks, atr);
  check("چکش شناسایی شد", event?.type === "HAMMER");
  check("چکشِ پس از ریزش، زمینه تأیید شد", event?.legOk === true);

  const cks2 = [...rise(80, 100, 20), ...calm(3, 100)];
  // شوتینگ استار: بدنهٔ نزولی ۱٫۰، سایهٔ بالایی ۴٫۰ — پایینِ بدنه از بدنهٔ قبلی بالاتر
  cks2.push(mk(101.6, 105.6, 100.2, 100.6, 400));
  const atr2 = atrOf(cks2);
  const { event: e2 } = advancePt(freshPtState(), cks2, atr2);
  check("شوتینگ استار شناسایی شد", e2?.type === "SHOOT_STAR");
  check("شوتینگ استار پس از رشد، زمینه تأیید شد", e2?.legOk === true);
}

// ---------- ۵) ناحیهٔ S/R به‌عنوان تأییدِ چهارم — تنها تأییدِ زمینه ----------

{
  // زمینهٔ روندِ بی‌جهت (۱۰ کندلِ آرام) + حجمِ معمولی — بدونِ ناحیه اعلان نمی‌شود
  const cks = [...decline(140, 100, 20), ...calm(10, 100)];
  cks.push(mk(99.5, 100.8, 99.0, 100.8, 160));
  const atr = atrOf(cks);
  const zone = { role: "support" as const, low: 96, high: 99 };
  const { event } = advancePt(freshPtState(), cks, atr, PT_PARAMS, zone);
  check("الگو + ناحیه = امتیاز ۲ → اعلان", event != null && event.score === 2);
  check("نقشِ ناحیه ثبت شد", event?.zoneRole === "support");
  check("ناحیه در رویداد، مرزهای درست دارد", event?.zoneLow === 96 && event?.zoneHigh === 99);

  // همان کندل بدونِ ناحیه — امتیاز ۱، اعلان نه
  const cks2 = [...decline(140, 100, 20), ...calm(10, 100)];
  cks2.push(mk(99.5, 100.8, 99.0, 100.8, 160));
  const atr2 = atrOf(cks2);
  const { event: e2 } = advancePt(freshPtState(), cks2, atr2);
  check("همان الگو بدونِ ناحیه → اعلان نه", e2 === null);
}

// ---------- ۶) کندلِ بی‌الگو و کندلِ تکراری ----------

{
  const cks = [...decline(140, 100, 20), ...calm(4, 100)];
  const atr = atrOf(cks);
  const { st, event } = advancePt(freshPtState(), cks, atr);
  check("کندلِ عادی → هیچ رویدادی", event === null);
  check("نشانگر با وجود بی‌الگو جلو رفت", st.last_processed_candle === cks[cks.length - 1]!.openTime);

  // بازپخشِ همان داده — هیچ رویدادِ جدیدی از کندلِ گذشته نمی‌آید
  const replay = advancePt(st, cks, atr);
  check("تکرارِ همان داده: اعلانِ دوباره نه", replay.event === null);
  check("تکرارِ همان داده: نشانگر جلو نرفت", replay.st.last_processed_candle === st.last_processed_candle);
}

// ---------- ۷) اولویتِ انگلفینگ بر سایه‌ای — حداکثر یک الگو برای هر کندل ----------

{
  const cks = [...decline(140, 100, 20), ...calm(4, 100)];
  // کندلی که هم انگلفینگ صعودی است هم چکش‌گونه — فقط BULL_ENGULF
  cks.push(mk(99.5, 102.5, 92.5, 101.5, 400));
  const atr = atrOf(cks);
  const { event } = advancePt(freshPtState(), cks, atr);
  check("انگلفینگ اولویت دارد", event?.type === "BULL_ENGULF");
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
