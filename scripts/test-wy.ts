/**
 * تستِ هستهٔ فازبندیِ حجمی (بدونِ شبکه): npx tsx scripts/test-wy.ts
 * سناریوهای مصنوعی — همه بر پایهٔ کندل‌های بسته‌شده؛ شواهدِ حجمی، برچسب‌سازِ اصلی است.
 */
import {
  WY_PARAMS,
  advanceWy,
  classifyPhase,
  evaluateVolume,
  findPhaseBox,
  freshWyState,
  wilderAtr,
} from "../src/wy/core.ts";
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

/** رانِ پیش از جعبه — حجمِ کم تا جعبهٔ پذیرفته‌شده از رانِ همسایه آلوده نشود */
const leg = (from: number, to: number, n: number, v = 150): Kline[] => {
  const out: Kline[] = [];
  for (let i = 0; i < n; i++) {
    const a = from + ((to - from) * i) / n;
    const b = from + ((to - from) * (i + 1)) / n;
    out.push(mk(a, Math.max(a, b) + 0.3, Math.min(a, b) - 0.3, b, v));
  }
  return out;
};

/** جعبهٔ هم‌عرض با الگوی حجمیِ دلخواه: up = حجمِ کندل‌های سبز، down = قرمزها؛ یک‌سومِ پایانی می‌تواند خشک شود */
function box(n: number, mid: number, half: number, up: number, down: number, lateScale = 1): Kline[] {
  const out: Kline[] = [];
  const third = Math.max(1, Math.floor(n / 3));
  for (let i = 0; i < n; i++) {
    const green = i % 2 === 0;
    const o = green ? mid - half * 0.6 : mid + half * 0.6;
    const c = green ? mid + half * 0.5 : mid - half * 0.5;
    const v = (green ? up : down) * (i >= n - third ? lateScale : 1);
    out.push(mk(o, mid + half * 0.9, mid - half * 0.9, c, v));
  }
  return out;
}

const atrOf = (cks: Kline[]) => wilderAtr(cks, WY_PARAMS.atrPeriod).atr;

// سناریوهای پایه — بارها استفاده می‌شوند
const accumCks = [...leg(110, 100, 12), ...box(20, 100, 1.2, 1200, 800)];
const distCks = [...leg(100, 110, 12), ...box(20, 105, 1.2, 800, 1200)];

console.log("— دروازهٔ حجم: برچسب فقط با برتریِ حجم —");
{
  const atr = atrOf(accumCks);
  const b = findPhaseBox(accumCks, atr);
  check("جعبه روی دنبالهٔ تخت پیدا شد", b != null && b.low <= 99 && b.high >= 101);
  if (b) {
    const ev = evaluateVolume(b, accumCks, atr);
    check("برتریِ حجمِ سبز دیده می‌شود", ev.domRatio >= WY_PARAMS.volDomRatio);
    check("زمینه: پس از ریزش", ev.afterDecline);
    check("فاز: انباشت", classifyPhase(ev) === "accumulation");
  }
}
{
  const atr = atrOf(distCks);
  const b = findPhaseBox(distCks, atr);
  check("جعبهٔ سمتِ توزیع هم پیدا شد", b != null);
  if (b) {
    const ev = evaluateVolume(b, distCks, atr);
    check("برتریِ حجمِ قرمز", ev.domRatio <= 1 / WY_PARAMS.volDomRatio);
    check("زمینه: پس از رشد", ev.afterAdvance);
    check("فاز: توزیع", classifyPhase(ev) === "distribution");
  }
}
{
  const cks = [...leg(105, 100, 12), ...box(20, 100, 1.2, 1000, 1000)];
  const b = findPhaseBox(cks, atrOf(cks));
  check("حجمِ متعادل: هیچ برچسبی صادر نمی‌شود", b != null && classifyPhase(evaluateVolume(b!, cks, atrOf(cks))) === null);
}
{
  // برتریِ حجمِ تنها، بدونِ هیچ شاهدِ دیگر — هنوز برچسب نمی‌گیرد (دروازه + یک شاهد)
  const cks = [...leg(101, 100, 4), ...box(20, 100, 1.2, 1200, 800)];
  const b = findPhaseBox(cks, atrOf(cks));
  check("برتریِ حجمِ تنها (بدون زمینه/ساختار/خشکی): بی‌برچسب", b != null && classifyPhase(evaluateVolume(b!, cks, atrOf(cks))) === null);
}

console.log("— ماشینِ وضعیت: اکتساب، برچسب، ضدِ تکرار —");
{
  let st = freshWyState();
  const now = Date.now();
  let r = advanceWy(st, accumCks, atrOf(accumCks), { now });
  st = r.st;
  check("جعبه اکتساب شد", st.box != null && st.phase === "accumulation");
  check("برچسبِ احتمالِ انباشت صادر شد", r.events.some((e) => e.type === "PHASE_ACCUM_SUSPECTED"));
  check("نشانه‌گرِ کندل به آخر رسید", st.last_processed_candle === accumCks[accumCks.length - 1]!.openTime);

  // تیکِ دوم با همان کندل‌ها — دوباره‌پیامِ برچسب ممنوع
  r = advanceWy(st, accumCks, atrOf(accumCks), { now: now + 1000 });
  check("تکرارِ همان داده: برچسبِ جدید نمی‌آید", r.events.length === 0);
}

console.log("— اسپرینگ: فیک‌اوتِ کف با حجمِ رسا و برگشتِ کندل بعد —");
{
  const now = Date.now();
  let st = advanceWy(freshWyState(), accumCks, atrOf(accumCks), { now }).st;
  // کندلِ فیک‌اوت: کلوز زیر کف با حجمِ ~۴×، بعدِ آن برگشت به بالای کف
  const fakeBreak = mk(99.5, 99.5, 96.5, 96.8, 3600);
  const recover = mk(96.8, 100.4, 96.5, 100.2, 1200);
  const cks2 = [...accumCks, fakeBreak, recover];
  const r = advanceWy(st, cks2, atrOf(cks2), { now: now + 2000 });
  const spring = r.events.find((e) => e.type === "SPRING");
  check("اسپرینگ تأیید شد", spring != null);
  check("نسبتِ حجمِ فیک‌اوت رسا بود", spring != null && spring.volRatio >= WY_PARAMS.springVolMult);
  check("جعبه پس از اسپرینگ زنده ماند", r.st.box != null && r.st.phase === "accumulation");
}

console.log("— شکستِ واقعیِ کف: کلوزِ دومِ زیر کف — بدونِ اسپرینگ —");
{
  const now = Date.now();
  let st = advanceWy(freshWyState(), accumCks, atrOf(accumCks), { now }).st;
  const break1 = mk(99.5, 99.5, 96.5, 96.8, 3600);
  const break2 = mk(96.8, 97.0, 95.5, 95.8, 1200);
  const cks2 = [...accumCks, break1, break2];
  const r = advanceWy(st, cks2, atrOf(cks2), { now: now + 2000 });
  check("اسپرینگی صادر نشد", !r.events.some((e) => e.type === "SPRING"));
  check("فاز بسته شد (جعبهٔ مُرده)", r.st.box === null && r.st.phase === null && r.st.done_box != null);
}

console.log("— خروجِ پرحجم از انباشت (SOS) — و خروجِ بی‌حجمِ بی‌اعلان —");
{
  const now = Date.now();
  let st = advanceWy(freshWyState(), accumCks, atrOf(accumCks), { now }).st;
  const sos = mk(100, 104.5, 99.8, 104.2, 4000); // کلوز بالای سقف با حجمِ ~۴×
  const cks2 = [...accumCks, sos];
  const r = advanceWy(st, cks2, atrOf(cks2), { now: now + 2000 });
  check("ACCUM_SOS صادر شد", r.events.some((e) => e.type === "ACCUM_SOS"));
  check("فاز پس از خروج تمام شد", r.st.phase === null && r.st.done_box != null);
}
{
  const now = Date.now();
  let st = advanceWy(freshWyState(), accumCks, atrOf(accumCks), { now }).st;
  const weak1 = mk(101.5, 103.8, 101.3, 103.6, 1000); // کلوز بالای سقف، حجمِ ~۱×
  const weak2 = mk(103.6, 104.2, 103.3, 103.9, 1000); // پایداریِ بی‌حجم
  const cks2 = [...accumCks, weak1, weak2];
  const r = advanceWy(st, cks2, atrOf(cks2), { now: now + 2000 });
  check("شکستِ بی‌حجم: هیچ رویدادی صادر نشد", r.events.length === 0);
  check("فاز بی‌اعلان بسته شد", r.st.phase === null);
}

console.log("— آپ‌ثراست: فیک‌اوتِ سقف در جعبهٔ توزیع —");
{
  const now = Date.now();
  let st = advanceWy(freshWyState(), distCks, atrOf(distCks), { now }).st;
  check("جعبهٔ توزیع برچسب خورد", st.phase === "distribution");
  const fakeBreak = mk(105.5, 108.5, 105.3, 108.2, 3600); // کلوز بالای سقف با حجم
  const reject = mk(108.2, 108.3, 104.6, 104.9, 1200); // برگشت زیر سقف
  const cks2 = [...distCks, fakeBreak, reject];
  const r = advanceWy(st, cks2, atrOf(cks2), { now: now + 2000 });
  check("UPTHURST صادر شد", r.events.some((e) => e.type === "UPTHURST"));
  check("جعبه زنده ماند", r.st.box != null);
}

console.log("— سقفِ cooldown: برچسبِ فاز هر ۶ ساعت بیش از یک‌بار نمی‌آید —");
{
  const now = Date.now();
  let r = advanceWy(freshWyState(), accumCks, atrOf(accumCks), { now });
  // فاز را با SOS می‌بندیم و بلافاصله قیمت برمی‌گردد — cooldown هنوز جاری است
  const sos = mk(100, 104.5, 99.8, 104.2, 4000);
  const back = mk(104.2, 104.4, 100.2, 100.5, 1000);
  r = advanceWy(r.st, [...accumCks, sos, back], atrOf([...accumCks, sos, back]), { now: now + 1000 });
  check("در cooldown، برچسبِ دوم ساکت ماند", !r.events.some((e) => e.type === "PHASE_ACCUM_SUSPECTED"));
  // بعد از سپری‌شدن cooldown و شکل‌گرفتنِ جعبهٔ تازه با شاهدِ خشکیِ حجم، برچسب حقِ آمدن دارد
  const later = advanceWy(
    r.st,
    [...accumCks, sos, back, ...box(18, 100.4, 1.0, 1200, 800, 0.4)],
    atrOf([...accumCks, sos, back]),
    { now: now + WY_PARAMS.suspectedCooldownMs + 1000 }
  );
  check("بعد از cooldown، برچسب صادر شد", later.events.some((e) => e.type === "PHASE_ACCUM_SUSPECTED"));
}

console.log("— تاریخِ جعبهٔ نو بازپخش نمی‌شود —");
{
  const now = Date.now();
  let st = advanceWy(freshWyState(), accumCks, atrOf(accumCks), { now }).st;
  const r = advanceWy(st, accumCks, atrOf(accumCks), { now: now + 1000 });
  check("هیچ رویدادِ کندلی از تاریخِ گذشته نیامد", r.events.length === 0);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
