/** تست ماشینِ وضعیتِ کانسولیدیشنِ خودکار با D1 ساختگی (بدون شبکه): npx tsx scripts/test-cons-machine.ts */
import { advanceConsState } from "../src/cons/engine.ts";
import { getConsState } from "../src/cons/state.ts";
import { evalConsolidation } from "../src/detectors/consolidation.ts";
import type { Kline } from "../src/market/kucoin.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.error(`  ❌ ${name}`); }
}

// ---------- D1 ساختگی — فقط سطح SQLِ موردِ استفادهٔ cons/state.ts ----------

type Rec = Record<string, unknown>;
function stmt(sql: string, params: unknown[] = []) {
  const state = (stmt as unknown as { _state: Map<string, Rec> })._state;
  const progress = (stmt as unknown as { _progress: Map<string, string> })._progress;
  const q = () => {
    if (sql.includes("FROM cons_state")) {
      const r = state.get(String(params[0]));
      return r ? { ...r } : null;
    }
    if (sql.includes("FROM cons_progress")) {
      const v = progress.get(String(params[0]));
      return v !== undefined ? { v } : null;
    }
    return null;
  };
  const w = () => {
    if (sql.includes("INSERT INTO cons_state")) {
      state.set(String(params[0]), {
        in_box: Number(params[1]),
        box_low: params[2] as number | null,
        box_high: params[3] as number | null,
        last_event_at: Number(params[4]),
        updated_at: Number(params[5] ?? 0),
      });
    } else if (sql.includes("cons_progress")) {
      progress.set(String(params[0]), String(params[1]));
    }
    return { success: true };
  };
  return {
    bind: (...args: unknown[]) => stmt(sql, args),
    first: async <T>() => q() as T | null,
    run: async () => w(),
    all: async <T>() => {
      // پرس‌وجوی «کانسولیدیشن‌های فعال» — پیشوندِ LIKE + in_box + تازگی را همان‌طور که SQL واقعی می‌کند اعمال کن
      if (sql.includes("FROM cons_state")) {
        const prefix = String(params[0]).replace(/[%_]/g, "");
        const minT = Number(params[1]);
        const results = [...state.entries()]
          .filter(([k, r]) => k.startsWith(prefix) && Number(r.in_box) === 1 && Number(r.updated_at) > minT)
          .map(([k, r]) => ({ k, box_low: r.box_low, box_high: r.box_high, updated_at: r.updated_at }));
        return { results } as { results: T[] };
      }
      return { results: [] as Rec[] } as { results: T[] };
    },
  };
}
// حافظهٔ مشترک بین همهٔ prepareها — روی خودِ تابعِ stmt می‌نشیند
(stmt as unknown as { _state: Map<string, Rec> })._state = new Map();
(stmt as unknown as { _progress: Map<string, string> })._progress = new Map();
const fakeDb = {
  prepare: (sql: string) => stmt(sql),
  batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
    for (const s of stmts) await s.run();
    return [];
  },
};
const env = { DB: fakeDb, CACHE: {}, BOT_TOKEN: "test", WEBHOOK_SECRET: "x", TELEGRAM_OWNER_ID: "7" } as never;

// Api ساختگی — اعلان‌های ارسالی جمع می‌شوند
const sent: Array<{ chat_id: number; markdown: string }> = [];
const api = {
  raw: { sendRichMessage: async (a: { chat_id: number; rich_message: { markdown: string } }) => { sent.push({ chat_id: a.chat_id, markdown: a.rich_message.markdown }); } },
  sendMessage: async () => {},
} as never;

const TG = 7;
const hit = (price = 100) => ({ low: 99, high: 101, widthPct: 2, windowHours: 12, price });

// کندل‌های ساختگی برای شاخهٔ بریک‌اوت (کلوز + حجم) — جعبهٔ مرجع ۹۹–۱۰۱
const H = 3600_000;
function mkKs(closes: number[], vols?: number[]) {
  return closes.map((c, i) => ({
    openTime: Date.now() - (closes.length - i) * 4 * H,
    open: c, high: c * 1.002, low: c * 0.998, close: c,
    closeTime: Date.now() - (closes.length - i - 1) * 4 * H - 1,
    volume: vols?.[i] ?? 1000,
  }));
}
const flatKs = () => mkKs(Array(30).fill(100)); // کلوز داخل جعبه
const breakUpKs = (vol = 5000) => mkKs([...Array(28).fill(100), 100, 104], [...Array(28).fill(1000), 1000, vol]);
const breakDownKs = (vol = 4000) => mkKs([...Array(28).fill(100), 100, 97], [...Array(28).fill(1000), 1000, vol]);

console.log("— synthetic row + detector —");
{
  const H = 3600_000;
  const flat: Kline[] = Array.from({ length: 6 }, (_, i) => ({
    openTime: Date.now() - (6 - i) * 4 * H,
    open: 100, high: 100.5, low: 99.5, close: 100,
    closeTime: Date.now() - (6 - i - 1) * 4 * H - 1,
    volume: 1000,
  }));
  const h = evalConsolidation({ type: "consolidation", tf: "4h", params: { minHours: 12, rangePct: 4 } } as never, flat, 100);
  check("ردیفِ سنتی بدونِ ردیفِ واقعی هم جواب می‌دهد", h !== null && h!.low <= 99.5 && h!.high >= 100.5);
}

console.log("— state machine —");
// ۱) اولین hit → اعلانِ ورود
await advanceConsState(env, api, TG, "BTC", "4h", hit(), flatKs());
check("ورود به جعبه: یک اعلان فرستاده شد", sent.length === 1);
let st = await getConsState(env as never, TG, "BTC", "4h");
check("وضعیت: داخل جعبه با مرزهای ۹۹–۱۰۱", st?.in_box === true && st?.box_low === 99 && st?.box_high === 101);

// ۲) hit تکراری → اعلان جدید نه
await advanceConsState(env, api, TG, "BTC", "4h", hit(), flatKs());
check("hit تکراری: اعلان تکرار نشد", sent.length === 1);

// ۳) جعبه را «سرد» می‌کنیم (آخرین اعلان ۷ ساعت پیش) و بعد بریک‌اوت به بالا — کلوزِ ۱۰۴ + حجمِ ۵×
{
  const { putConsState } = await import("../src/cons/state.ts");
  await putConsState(env as never, TG, "BTC", "4h", { in_box: true, box_low: 99, box_high: 101, last_event_at: Date.now() - 7 * 3600_000 });
}
await advanceConsState(env, api, TG, "BTC", "4h", null, breakUpKs());
check("بریک‌اوت با کلوز+حجم: اعلان دوم فرستاده شد", sent.length === 2);
st = await getConsState(env as never, TG, "BTC", "4h");
check("وضعیت: خارج از جعبه، مرزها پاک شدند", st?.in_box === false && st?.box_low === null);

// ۴) ورود مجدد داخلِ cooldown → ساکت، فقط state تازه
await advanceConsState(env, api, TG, "BTC", "4h", hit(), flatKs());
check("ورود مجدد فوری: سدِ cooldown اعلان را نگه داشت", sent.length === 2);
st = await getConsState(env as never, TG, "BTC", "4h");
check("وضعیت: جعبهٔ جدید ثبت شد", st?.in_box === true && st?.box_low === 99 && st?.box_high === 101);

// ۵) بریک‌اوتِ فوری هم ساکت می‌ماند
await advanceConsState(env, api, TG, "BTC", "4h", null, breakUpKs());
check("بریک‌اوت فوری: سدِ cooldown", sent.length === 2);

// ۶) بعد از سپری‌شدن cooldown، ورود دوباره اعلان دارد
await (async () => {
  const { putConsState } = await import("../src/cons/state.ts");
  await putConsState(env as never, TG, "BTC", "4h", { in_box: false, box_low: null, box_high: null, last_event_at: Date.now() - 7 * 3600_000 });
})();
await advanceConsState(env, api, TG, "BTC", "4h", hit(), flatKs());
check("ورود بعد از cooldown: اعلان سوم فرستاده شد", sent.length === 3);

// ۷) کلوزِ کندل داخل جعبه (حتی اگر لحظه‌ای بیرون رفته بود) = شکستِ ناموفق — نه اعلان نه تغییر وضعیت
await advanceConsState(env, api, TG, "BTC", "4h", null, flatKs());
check("کلوزِ داخل جعبه: اعلان نه، وضعیت داخلِ جعبه ماند", sent.length === 3 && (await getConsState(env as never, TG, "BTC", "4h"))?.in_box === true);

// ۸) کلوزِ بیرون ولی بدونِ حجم (۱×) = شکستِ تأییدنشده — وضعیت جعبه می‌ماند
await advanceConsState(env, api, TG, "BTC", "4h", null, breakUpKs(1000));
check("شکستِ بی‌حجم: اعلان نه و وضعیت جعبه ماند", sent.length === 3 && (await getConsState(env as never, TG, "BTC", "4h"))?.in_box === true);

// ۹) بریک‌اوت به پایین با جعبهٔ سردشده
{
  const { putConsState } = await import("../src/cons/state.ts");
  await putConsState(env as never, TG, "BTC", "4h", { in_box: true, box_low: 99, box_high: 101, last_event_at: Date.now() - 7 * 3600_000 });
}
await advanceConsState(env, api, TG, "BTC", "4h", null, breakDownKs());
check("بریک‌اوت به پایین: اعلان چهارم فرستاده شد", sent.length === 4);
check("همهٔ اعلان‌ها به همین چت رفتند", sent.every((s) => s.chat_id === TG));

console.log("— پرس‌وجوی کانسولیدیشن‌های فعال —");
{
  const { activeConsolidationsOf, putConsState } = await import("../src/cons/state.ts");
  const db = (env as { DB: { prepare: (s: string) => { bind: (...a: unknown[]) => { run: () => Promise<unknown> } } } }).DB;
  await putConsState(env as never, TG, "BTC", "4h", { in_box: true, box_low: 99, box_high: 101, last_event_at: Date.now() });
  // ردیفِ کهنه (۴۵ دقیقه پیش) — باید از خروجی حذف شود
  await db.prepare("INSERT INTO cons_state (k, in_box, box_low, box_high, last_event_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6)")
    .bind(`${TG}|OLD|1h`, 1, 5, 6, 0, Date.now() - 45 * 60_000).run();
  // ردیفِ تازهٔ بیرون از جعبه — هم حذف شود
  await putConsState(env as never, TG, "SOL", "4h", { in_box: false, box_low: null, box_high: null, last_event_at: Date.now() });
  const act = await activeConsolidationsOf(env as never, TG);
  check("فقط ردیف‌های تازهٔ in_box برمی‌گردند", act.length === 1 && act[0]!.symbol === "BTC" && act[0]!.tf === "4h" && act[0]!.box_low === 99 && act[0]!.box_high === 101);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
