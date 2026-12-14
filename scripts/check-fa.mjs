#!/usr/bin/env node
/**
 * check-fa — لایه‌ی تضمین کیفیتِ متن‌های فارسی داخل کد (فقط رشته‌ها، نه کامنت‌ها)
 *
 * پنج لایه:
 *   1. املای حروف: «تایید» → باید «تأیید» باشد؛ حروف عربی ي/ك → باید ی/ک فارسی باشند
 *   2. کنترل‌کاراکترها: U+200D (ZWJ) ممنوع (به‌جای آن U+200C/ZWNJ)؛ فاصله‌ی دوبل ممنوع
 *   3. گیومه: « باید جفتِ بسته داشته باشد
 *   4. واژه‌نامه‌ی ممنوعه — از docs/PERSIAN_STRINGS.md (فهرست نهایی تغییرات واژگانی):
 *      بمحض، در رفت (حذف واچ‌لیست)، راه افتاد، برگردیم به منو، سکون، مبنای ساخت،
 *      قیمتِ الان، برعکس‌شدن، کراسِ صعودی/نزولی، کفِ بازگشتی، WATCH —، دیوارِ واقعی،
 *      باطل، نمره، تاچِ، داری می‌سازم
 *   5. پوشش RTL: rtlFix باید در گلوگاه‌های ارسال (Rich/دکمه/رویداد) به‌کار برود
 *
 * استثناها: src/parsers.ts (توکن‌های ورودیِ کاربر: واچ/تاچ/...) و کامنت‌ها.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const ROOT = path.resolve(new URL("..", import.meta.url).pathname, "src");
const ARABIC_YEH = "\u064A";
const ARABIC_KAF = "\u0643";
const ZWJ = "\u200D";

const BANNED = [
  [/بمحض/, "«بمحض» → «به‌محض» یا «هر وقت…»"],
  [/واچ‌لیست .*در رفت|از واچ‌لیست در رفت/, "«در رفت» → «حذف شد»"],
  [/راه (افتاد|انداختم)/, "«راه افتاد» → «ساخته شد»"],
  [/برگردیم به منو/, "«برگردیم به منو» → «منوی اصلی»"],
  [/سکون/, "«سکون» → «محدودهٔ نوسان» / «تثبیت»"],
  [/مبنای ساخت/, "«مبنای ساخت» → «قیمت فعلی هنگام ساخت»"],
  [/قیمتِ الان|قیمت الان/, "«قیمت الان» → «قیمت فعلی»"],
  [/برعکس‌شدن/, "«برعکس‌شدن» → «تغییر نقش»"],
  [/کراسِ صعودی|کراسِ نزولی/, "«کراسِ صعودی/نزولی» → «عبور به بالا/پایین»"],
  [/کفِ بازگشتی/, "«کفِ بازگشتی» → «احتمال تبدیل به حمایت»"],
  [/WATCH\s*—/, "«WATCH —» → «نزدیک‌شدن به ناحیه»"],
  [/دیوارِ واقعی/, "«دیوارِ واقعی» → «هم‌پوشانی = اهمیت بیشتر»"],
  [/باطل/, "«باطل» → «نامعتبر»"],
  [/نمره/, "«نمره» → «امتیاز»"],
  [/تاچِ/, "«تاچِ» → «تماس با» (توکن ورودیِ parsers استثناست)"],
  [/داری می‌سازم/, "«داری می‌سازم» → «در حال آماده‌سازی»"],
  [/تایید(?!.*تأیید)/, "«تایید» → «تأیید»"],
];

// گلوگاه‌هایی که rtlFix باید در آن‌ها اعمال شود — پیش از دیپلوی نباید این نگاشتها خراب شوند
const RTL_WIRING = [
  ["alerts/dispatch.ts", "makeSender", /rtlFix\(\s*markdown|rich_message:\s*\{\s*markdown:\s*rtlFix/],
  ["bot.ts", "replyRich/editRich", /markdown: rtlFix\(/],
  ["format.ts", "definition", /export function rtlFix/],
  ["richbtn.ts", "buttonRows", /rtlFix\(\s*b\.label\s*\)/],
  ...["ai", "cons", "sr", "wy", "patterns"].map(dir => [`${dir}/engine.ts`, "makeSender", /makeSender\(/]),
];

function walkDir(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, e.name);
    if (e.isDirectory()) walkDir(fp, acc);
    else if (e.name.endsWith(".ts")) acc.push(fp);
  }
  return acc;
}

const problems = [];
let checked = 0;

for (const file of walkDir(ROOT)) {
  const rel = path.relative(ROOT, file).replaceAll("\\", "/");
  if (rel === "parsers.ts") continue; // توکن‌های ورودیِ کاربر — خارج از دامنه
  const text = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

  const visit = (node) => {
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      /[\u0600-\u06FF]/.test(node.text)
    ) {
      checked++;
      const s = node.text;
      const { line, character } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      const at = `${rel}:${line + 1}:${character + 1}`;
      const fail = (why) => problems.push(`${at}  ${why}\n      «${s.slice(0, 120)}»`);

      if (s.includes("تایید")) fail("املای حروف: «تایید» → «تأیید»");
      if (s.includes(ARABIC_YEH)) fail("حرف عربی ي (U+064A) → ی (U+06CC)");
      if (s.includes(ARABIC_KAF)) fail("حرف عربی ك (U+0643) → ک (U+06A9)");
      if (s.includes(ZWJ)) fail("U+200D/ZWJ ممنوع — نیم‌فاصله درست U+200C/ZWNJ است");
      if (/(?:\S) {3,}(?:\S)/.test(s)) fail("فاصله‌ی دوبل/چندگانه");
      // گیومه فقط برای رشته‌های کامل — قطعه‌های قالب (Head/Middle/Tail) ممکن است « و » را در مرزِ خود به اشتراک بگذارند
      const completeLiteral = ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
      if (completeLiteral) {
        const opens = (s.match(/«/g) || []).length;
        const closes = (s.match(/»/g) || []).length;
        const arrowOnly = opens === 1 && closes === 0 && s.trim().startsWith("«"); // دکمه‌ی بازگشتِ پیکانی
        if (opens !== closes && !arrowOnly) fail(`گیومه نامتوازن (${opens} باز، ${closes} بسته)`);
      }
      for (const [re, why] of BANNED) if (re.test(s)) fail(`واژه‌نامه در section «${why}»`);
    }
    node.forEachChild(visit);
  };
  visit(sf);
}

// لایه‌ی ۵ — سیم‌کشی rtlFix
const rtlMissing = [];
for (const [file, what, re] of RTL_WIRING) {
  const fp = path.join(ROOT, file);
  if (!fs.existsSync(fp)) { rtlMissing.push(`${file} پیدا نشد`); continue; }
  if (!re.test(fs.readFileSync(fp, "utf8"))) rtlMissing.push(`${file} (${what}): rtlFix اعمال نشده`);
}

// گزارش — به فایل، و خلاصه به stdout
const report = [
  `# گزارش check-fa — ${new Date().toISOString()}`,
  `رشته‌های بررسی‌شده: ${checked}`,
  `مشکل: ${problems.length}`,
  `سیم‌کشی rtlFix: ${rtlMissing.length === 0 ? "کامل" : rtlMissing.join("؛ ")}`,
  ``,
  ...problems,
  ...(rtlMissing.length ? ["", "# rtlFix", ...rtlMissing] : []),
].join("\n");
const finalPath = path.join(ROOT, "..", "check-fa-last-report.txt");
fs.writeFileSync(finalPath, report);
if (problems.length || rtlMissing.length) {
  console.error(`check-fa: ${problems.length} مشکل، ${rtlMissing.length} سیم‌کشیِ گمشده — جزئیات: ${finalPath}`);
  console.error(problems.slice(0, 10).join("\n"));
  process.exit(1);
}
console.log(`check-fa: ${checked} رشته مرتب و سیم‌کشیِ rtlFix کامل (گزارش: check-fa-last-report.txt)`);
