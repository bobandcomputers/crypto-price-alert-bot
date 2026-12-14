/** کمکی‌های فرمت‌دهی فارسی */
/** قالب‌کننده‌های فارسی — برای هر تعدادِ رقمِ اعشار یک‌بار ساخته و نگه داری می‌شوند؛
 * دیگر هیچ قیمیِ طولانی‌ مثلِ ۲٬۳۵۹٫۹۴۸۸۴۹۱۳۳۷۹۹ بیرون نمی‌آید */
const faFmtCache = new Map<number, Intl.NumberFormat>();
function faFmt(digits: number): Intl.NumberFormat {
  let f = faFmtCache.get(digits);
  if (!f) {
    f = new Intl.NumberFormat("fa-IR", { maximumFractionDigits: digits, numberingSystem: "arabext" });
    faFmtCache.set(digits, f);
  }
  return f;
}

/** تبدیل رشته لاتین به رقم‌های فارسی (۰۱۲۳...) */
export function toFa(text: string): string {
  return text.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

/** تعداد رقم اعشار مناسبِ قیمت بر اساس بزرگی عدد */
export function priceDigits(v: number): number {
  const a = Math.abs(v);
  if (a >= 1000) return 2;
  if (a >= 100) return 2;
  if (a >= 1) return 3;
  if (a >= 0.01) return 4;
  if (a === 0) return 2;
  return 4; // برای اعداد خیلی کوچک از toPrecision استفاده می‌کنیم
}

/** قیمت به صورت رشته‌ی لاتین خوانا (برای چارت) */
export function priceEn(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (v !== 0 && Math.abs(v) < 0.01) {
    // حفظ دقت برای قیمت‌هایی مثل 0.00001234
    return v.toPrecision(4);
  }
  return v.toLocaleString("en-US", { maximumFractionDigits: priceDigits(v) });
}

/** قیمت به فارسی: ۱۰۶٬۲۵۰ */
export function priceFa(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (v !== 0 && Math.abs(v) < 0.01) {
    const s = Number(v.toPrecision(4)).toString();
    return toFa(s);
  }
  try {
    return faFmt(priceDigits(v)).format(v);
  } catch {
    return toFa(v.toLocaleString("en-US", { maximumFractionDigits: priceDigits(v) }));
  }
}

/** نشانگرِ جهت با رنگِ هم‌خوان: 🟩▲ صعودی / 🟥▼ نزولی — همه‌جا یک دست */
export function moveMark(v: number): string {
  return v >= 0 ? "🟩 ▲" : "🟥 ▼";
}

/** درصدِ کوتاه و یک‌دستِ پروژه: ۲٪ / ۲٫۴٪ / ۰٫۹۸٪ — حداکثر ۲ رقمِ اعشار */
export function pctShort(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  const r = Math.round(a * 100) / 100;
  const out = r === 0 && a > 0 ? Number(a.toPrecision(2)) : r; // تغییراتِ خیلی خرد نه به «۰٪» خلاصه شود
  return `${priceFa(out)}٪`;
}

/** درصد با علامتِ جهت: ▲۲٫۴٪ / ▼۱٫۱٪ */
export function pctFa(v: number): string {
  const arrow = v >= 0 ? "▲" : "▼";
  return `${arrow}${pctShort(v)}`;
}

/** ساعت تهران: پنج‌شنبه ۲۳:۴۵ */
const tehran = new Intl.DateTimeFormat("fa-IR", {
  timeZone: "Asia/Tehran",
  weekday: "long",
  hour: "2-digit",
  minute: "2-digit",
});

export function tehranClock(ts: number): string {
  return tehran.format(new Date(ts));
}

/** ۱۲ ساعت → «۱۲ ساعت» (برای مقادیر کسری مثل ۰٫۵ → «۳۰ دقیقه») */
export function faDuration(hours: number): string {
  if (hours >= 1) {
    const whole = Number.isInteger(hours) ? hours : Math.round(hours * 100) / 100;
    return `${priceFa(whole)} ساعت`;
  }
  const minutes = Math.round(hours * 60);
  return `${priceFa(minutes)} دقیقه`;
}

/** نام فارسی نوع میانگین متحرک همراه دوره: EMA(200) */
export function maLabel(paramType: string, period: number): string {
  return `${paramType.toUpperCase()}(${period})`;
}

/** نام فارسی تایم‌فریم‌های رایج بازار ایران */
export function tfFa(tf: string): string {
  return toFa(tf.replace("1d", "۱ روزه").replace("d", " روزه").replace("w", " هفته‌ای")) || tf;
}

// ---------- جهتِ راست‌به‌چپ: علامتِ نامرئی RLM برای خط‌های لاتین‌آغاز ----------

/** علامتِ راست‌به‌چپ (U+200F) — نامرئی؛ جهتِ پاراگرافِ فارسی را به تلگرام تثبیت می‌کند */
const RLM = "\u200F";

/** نویسه‌های نامرئی/جهتی و فاصله‌ها — در سنجشِ «نخستین نویسه‌ی قوی» رد می‌شوند */
const BIDI_INVISIBLE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const SKIP = /[\s\u00A0\u200B]/;

function isLtrStrong(ch: string): boolean {
  return /[A-Za-z0-9]/.test(ch);
}

function isRtlStrong(ch: string): boolean {
  return /[\u0600-\u06FF]/.test(ch);
}

/** خطِ صرفاً تصویری؟ «![...](...)» و بعدش هیچ — جهت برایش بی‌معناست */
function imageOnly(s: string): boolean {
  const rest = s.replace(/^\s*!\[[^\]]*\]\([^)]*\)\s*/, "");
  return rest.length === 0;
}

/** آیا این قطعه با نخستینِ قویِ چپ‌به‌راست آغاز می‌شود و به علامت RLM نیاز دارد؟ */
function needsRlm(s: string): boolean {
  if (imageOnly(s)) return false;
  for (const ch of s) {
    if (SKIP.test(ch) || BIDI_INVISIBLE.test(ch)) continue;
    if (isRtlStrong(ch)) return false; // نخستینِ قوی راست‌به‌چپ است — سالم
    if (isLtrStrong(ch)) return true; // نخستینِ قوی چپ‌به‌راست است — علامت لازم
    // نشانه‌های خنثی (٪، $، ●، ⏰، *، ! …) ادامه بده
  }
  return false;
}

/** افزودنِ علامت در صورتِ لزوم */
function fixChunk(s: string): string {
  return needsRlm(s) ? RLM + s : s;
}

/** تقسیمِ خطِ جدول به سلول‌ها با احترام به کدهای بک‌تیک (لوله‌ی داخلِ کد نشکافد) */
function splitCells(line: string): string[] {
  const cells: string[] = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "`") inCode = !inCode;
    if (ch === "|" && !inCode) {
      cells.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

/** سنجشِ یک خط: اگر جدولی بود، سلول‌ها جدا؛ وگرنه کلِ خط */
function fixLine(line: string): string {
  // خطِ نشانه‌گذاریِ Rich — با < شروع می‌شود؛ جهتِ دیداری ندارد و پیشوندِ RLM
  // ممکن است تجزیه‌ی تگِ سروری (مثل <details>) را خراب کند. دست‌نخورده می‌ماند.
  if (/^\s*</.test(line)) return line;
  if (/^\s*\|.*\|\s*$/.test(line)) {
    const cells = splitCells(line);
    return cells.map(fixChunk).join("|");
  }
  return fixChunk(line);
}

/**
 * اصلاحِ جهتِ همه‌ی خط‌ها و سلول‌های جدولِ یک پیام.
 * هر پیامِ خروجیِ ربات فقط یک‌بار از این می‌گذرد (در چوکِ‌پوینت‌های ارسال).
 * پیام بدین‌زبانِ اشتباهِ «EMA سقف را در ۴h رد کرد» درستِ چینش می‌شود، نه معکوس.
 */
export function rtlFix(md: string): string {
  return md.split("\n").map(fixLine).join("\n");
}
