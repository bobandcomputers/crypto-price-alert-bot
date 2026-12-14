/** تستِ فریم‌ورکِ ویزارد — ساختارِ جریان‌ها و پارس‌های ورودی (بدون شبکه): npx tsx scripts/test-wizard.ts */
import { WIZ_FLOWS, wizStepMd, type WizState } from "../src/wizard.ts";
import { pickLevTier } from "../src/leverage.ts";
import { typeAllows, type NotifyPrefs } from "../src/notify.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.error(`  ❌ ${name}`); }
}

// D1 ساختگی — فقط برای مسیرِ «دورهٔ دلخواه → نوعِ پیش‌فرضِ تنظیمات»
const stubDb = {
  prepare: () => ({
    bind: () => ({ first: async () => null, run: async () => ({}) }),
    first: async () => null,
    run: async () => ({}),
  }),
  batch: async () => [],
};
const caller = { env: { DB: stubDb } as never, tgId: 1 };

console.log("— ساختارِ جریان‌ها —");
check("هفت جریان ثبت شده: ma, palert, cons, chart, sr, risk, lev", ["ma", "palert", "cons", "chart", "sr", "risk", "lev"].every((f) => WIZ_FLOWS[f]));
for (const [id, flow] of Object.entries(WIZ_FLOWS)) {
  const reachable = flow.order.every((s) => flow.steps[s]) && Object.values(flow.steps).every((d) => d.next("x", {}) === "done" || flow.steps[d.next("x", {})] || d.next("x", {}) === "done");
  check(`جریانِ ${id}: همهٔ گام‌ها تعریف‌شده و nextها معتبر`, reachable);
}

console.log("— پارسِ ورودیِ گام‌ها —");
{
  const ma = WIZ_FLOWS.ma!.steps.ma!;
  check("پارسِ شکلِ دکمه: «ema:50»", (await ma.parse(caller, "ema:50", {})).ok === true);
  check("پارسِ تایپِ آزاد: «ema 50»", (await ma.parse(caller, "ema 50", {})).ok === true);
  check("پارسِ تایپِ فشرده: «sma200»", (await ma.parse(caller, "sma200", {})).ok === true);
  check("ورودیِ خراب رد می‌شود: «xyz»", (await ma.parse(caller, "xyz", {})).ok === false);
  const manual = WIZ_FLOWS.ma!.steps.ma_manual!;
  const num = await manual.parse(caller, "66", {});
  check("دورهٔ دلخواه: «66» → نوعِ پیش‌فرض (با env خالی، خطا نه — needs settings)", num.ok === false || (num.ok === true && /^ema:66$|^sma:66$/.test(num.value)));
  const emaForm = await manual.parse(caller, "ema 33", {});
  check("دورهٔ دلخواه با نوع صریح: «ema 33»", emaForm.ok === true && emaForm.ok && emaForm.value === "ema:33");
}
{
  const val = WIZ_FLOWS.palert!.steps.val!;
  const pct = await val.parse(caller, "7%", {});
  check("هشدار قیمت: «7%» → درصدی", pct.ok === true && pct.ok && pct.value === "7%");
  const pctFa = await val.parse(caller, "۵٪", {});
  check("هشدار قیمت: «۵٪» فارسی → درصدی یا ردِ تمیز (لاتین‌سازی در bot انجام می‌شود)", pctFa.ok === false || (pctFa.ok && pctFa.value.endsWith("%")));
  const abs = await val.parse(caller, "65000", {});
  check("هشدار قیمت: «65000» → قیمتِ دقیق", abs.ok === true && abs.ok && abs.value === "65000");
  check("هشدار قیمت: «abc» رد", (await val.parse(caller, "abc", {})).ok === false);
}
{
  const kind = WIZ_FLOWS.palert!.steps.kind!;
  const up = await kind.parse(caller, "above", {});
  check("نوع: «above» → above", up.ok === true && up.ok && up.value === "above");
  const below = await kind.parse(caller, "پایین", {});
  check("نوع: «پایین» → below", below.ok === true && below.ok && below.value === "below");
  const rin = await kind.parse(caller, "ورود", {});
  check("نوع: «ورود» → in", rin.ok === true && rin.ok && rin.value === "in");
  const rout = await kind.parse(caller, "خروج", {});
  check("نوع: «خروج» → out", rout.ok === true && rout.ok && rout.value === "out");
  // شاخه‌بندی: بازه به range_lo می‌رود، بالا/پایین به val
  check("شاخه: بازه ← range_lo", kind.next("in", {}) === "range_lo");
  check("شاخه: بالا ← val", kind.next("above", {}) === "val");
  check("مسیرِ بازه: lo ← hi ← done", WIZ_FLOWS.palert!.steps.range_lo!.next("x", {}) === "range_hi" && WIZ_FLOWS.palert!.steps.range_hi!.next("x", {}) === "done");
  const lo = WIZ_FLOWS.palert!.steps.range_lo!;
  check("کفِ بازه: «60000» → ok", (await lo.parse(caller, "60000", {})).ok === true);
  check("کفِ بازه: «abc» رد", (await lo.parse(caller, "abc", {})).ok === false);
}
{
  const pct = WIZ_FLOWS.cons!.steps.pct!;
  check("عرضِ رنج: «4» → ok", (await pct.parse(caller, "4", {})).ok === true);
  check("عرضِ رنج: «99» رد", (await pct.parse(caller, "99", {})).ok === false);
  const atr = await pct.parse(caller, "atr:2", {});
  check("عرضِ رنج: «atr:2» → حالتِ ATR", atr.ok === true && atr.ok && atr.value === "atr:2");
  check("عرضِ رنج: «atr:20» رد", (await pct.parse(caller, "atr:20", {})).ok === false);
  const hours = WIZ_FLOWS.cons!.steps.hours!;
  check("مدت: «24» → ok", (await hours.parse(caller, "24", {})).ok === true);
  check("مدت: «0» رد", (await hours.parse(caller, "0", {})).ok === false);
}
{
  const tf = WIZ_FLOWS.chart!.steps.tf!;
  check("چارت: «default» → پیش‌فرض", (await tf.parse(caller, "default", {})).ok === true);
  check("چارت: «4h» → ok", (await tf.parse(caller, "4h", {})).ok === true);
  check("چارت: «9x» رد", (await tf.parse(caller, "9x", {})).ok === false);
}
{
  const view = WIZ_FLOWS.sr!.steps.view!;
  check("S/R: «srp» → نقشه", (await view.parse(caller, "srp", {})).ok === true);
  const where = await view.parse(caller, "موقعیت", {});
  check("S/R: «موقعیت» → where", where.ok === true && where.ok && where.value === "where");
}
{
  const dist = WIZ_FLOWS.risk!.steps.dist!;
  const pct = await dist.parse(caller, "2%", {});
  check("حجم: «2%» → درصدی", pct.ok === true && pct.ok && pct.value === "2%");
  const abs = await dist.parse(caller, "500", {});
  check("حجم: «500» → فاصلهٔ قیمتی", abs.ok === true && abs.ok && abs.value === "500");
  check("حجم: «abc» رد", (await dist.parse(caller, "abc", {})).ok === false);
  const risk = WIZ_FLOWS.risk!.steps.risk!;
  const r = await risk.parse(caller, "50", {});
  check("حجم: ریسک «50» → ok", r.ok === true && r.ok && r.value === "50");
  check("حجم: ریسک «0» رد", (await risk.parse(caller, "0", {})).ok === false);
}
{
  // قواعدِ اهرم — پله‌ها، کفِ ۱×، سقفِ ۲۰×
  check("اهرم: raw=8.4 → پلهٔ ۱۰", pickLevTier(8.4) === 10);
  check("اهرم: raw=1 → پلهٔ ۱", pickLevTier(1) === 1);
  check("اهرم: raw=0.7 → پلهٔ ۱ (کف)", pickLevTier(0.7) === 1);
  check("اهرم: raw=20 → پلهٔ ۲۰ (سقف)", pickLevTier(20) === 20);
  check("اهرم: raw=30 → null (بالای سقف)", pickLevTier(30) === null);
  check("اهرم: raw=0 → null", pickLevTier(0) === null);
  const size = WIZ_FLOWS.lev!.steps.size!;
  check("اهرم: حجم «0.0333» → ok", (await size.parse(caller, "0.0333", {})).ok === true);
  check("اهرم: حجم «abc» رد", (await size.parse(caller, "abc", {})).ok === false);
  const margin = WIZ_FLOWS.lev!.steps.margin!;
  check("اهرم: مارجین «250» → ok", (await margin.parse(caller, "250", {})).ok === true);
}

console.log("— رندرِ گام‌ها —");
{
  const st: WizState = { k: "wiz", flow: "ma", step: "tf", a: { sym: "BTC" } };
  const md = wizStepMd(st);
  check("گامِ ۲ نشانِ پیشرفت دارد", md.includes("تا این‌جا") && md.includes("BTC"));
  check("دکمهٔ انصراف دارد", md.includes("wiz:cancel"));
  const st4: WizState = { k: "wiz", flow: "ma", step: "kind", a: { sym: "BTC", tf: "4h", ma: "ema:50" } };
  const md4 = wizStepMd(st4);
  check("گامِ ۴ (نوع هشدار) دکمه‌های touch/volx دارد", md4.includes("wiz:ma:kind:touch") && md4.includes("wiz:ma:kind:volx"));
  const stUnknown: WizState = { k: "wiz", flow: "nope", step: "sym", a: {} };
  check("جریانِ ناشناخته → پیامِ منقضی", wizStepMd(stUnknown).length > 0);
}

console.log("— تیترِ هر ویزارد اسمِ فیچرِ خودش را دارد —");
{
  // رگرسیونِ تیترِ هاردکدِ «هشدارِ میانگین متحرک» — هر جریان باید عنوانِ خودش را نشان دهد
  const cases: Array<[string, string, string, string]> = [
    ["ma", "sym", "هشدارِ میانگین متحرک", "از ۴"],
    ["palert", "kind", "هشدارِ قیمت", "از ۴"],
    ["cons", "pct", "کانسولیدیشن", "از ۳"],
    ["chart", "tf", "نمودار و قیمت", "از ۲"],
    ["sr", "view", "نواحی S/R", "از ۲"],
  ];
  for (const [flow, step, mustHave, mustHaveTotal] of cases) {
    const md = wizStepMd({ k: "wiz", flow, step, a: {} });
    check(`تیترِ ویزاردِ ${flow} شامل «${mustHave}» و «${mustHaveTotal}» است`, md.includes(mustHave) && md.includes(mustHaveTotal));
  }
  const consMd = wizStepMd({ k: "wiz", flow: "cons", step: "sym", a: {} });
  check("تیترِ ویزاردِ cons «میانگین متحرک» را نمی‌گوید", !consMd.includes("میانگین متحرک"));
}

console.log("— کنترلِ هشدارها (typeAllows) —");
{
  const allOn: NotifyPrefs = {
    price: true, cons: true, maCross: true, maTouch: true, maVol: true, consEnter: true, consBreak: true,
    wyAccum: true, wyDist: true, pattern: true,
  };
  check("همه روشن: هر نوعی باز است", typeAllows(allOn, "price") && typeAllows(allOn, "consolidation") && typeAllows(allOn, "ma", "touch") && typeAllows(allOn, "ma", "cross_volume") && typeAllows(allOn, "ma"));
  const off: NotifyPrefs = { ...allOn, price: false, cons: false, maCross: false, maTouch: false, maVol: false };
  check("قیمت خاموش → بسته", !typeAllows(off, "price"));
  check("تثبیت خاموش → بسته", !typeAllows(off, "consolidation"));
  check("کراس خاموش → بسته", !typeAllows(off, "ma"));
  check("تماس خاموش → بسته", !typeAllows(off, "ma", "touch"));
  check("شکست پرحجم خاموش → بسته", !typeAllows(off, "ma", "cross_volume"));
  const autoOff: NotifyPrefs = { ...allOn, consEnter: false, consBreak: false };
  // کلیدهای خودکار در cons/engine گیت می‌شوند — typeAllows فقط انواعِ هشدارِ دستی را می‌بیند
  check("کراسِ دستی مستقل از کلیدهای خودکار باز می‌ماند", typeAllows(autoOff, "ma") && typeAllows(autoOff, "price"));
  check("پیش‌فرضِ ناشناخته باز است (هشدارهای آینده قربانی نشوند)", typeAllows(allOn, "unknown_future_type"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
