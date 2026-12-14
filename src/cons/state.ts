/**
 * پایداریِ کانسولیدیشنِ خودکار روی D1 — وضعیتِ «داخلِ جعبه» برای هر
 * (کاربر، نماد، تایم‌فریم) + نشانگرِ نوبت‌دهی و دروازهٔ کرن.
 * الگو از sr/state.ts — جداول در نخستین استفاده ساخته می‌شوند؛ مایگریشن لازم نیست.
 */
import type { Env } from "../types.ts";

// ---------- طرحِ جداول (یک‌بار در حیاتِ isolate ساخته می‌شود) ----------

let schemaReady: Promise<void> | null = null;

function schemaOnce(env: Env): Promise<void> {
  schemaReady ??= (async () => {
    await env.DB.batch([
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS cons_state (
          k TEXT PRIMARY KEY,
          in_box INTEGER NOT NULL DEFAULT 0,
          box_low REAL,
          box_high REAL,
          last_event_at INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        )`
      ),
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS cons_progress (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        )`
      ),
    ]);
  })().catch((e) => {
    console.error("cons schema failed:", e instanceof Error ? e.message : e);
    schemaReady = null;
  }) as Promise<void>;
  return schemaReady;
}

// ---------- وضعیتِ جعبه ----------

export interface ConsState {
  /** قیمت الان داخلِ جعبهٔ باریک است */
  in_box: boolean;
  box_low: number | null;
  box_high: number | null;
  /** آخرین بار که برای این کلید اعلانِ واقعی فرستادیم — سدِ ضدِ هراس‌افکنی */
  last_event_at: number;
}

const stateKey = (tgId: number, symbol: string, tf: string) => `${tgId}|${symbol}|${tf}`;

export async function getConsState(env: Env, tgId: number, symbol: string, tf: string): Promise<ConsState | null> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT in_box, box_low, box_high, last_event_at FROM cons_state WHERE k = ?1")
      .bind(stateKey(tgId, symbol, tf))
      .first<{ in_box: number; box_low: number | null; box_high: number | null; last_event_at: number }>();
    if (!r) return null;
    return { in_box: r.in_box === 1, box_low: r.box_low, box_high: r.box_high, last_event_at: r.last_event_at };
  } catch (err) {
    console.error("cons state load failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function putConsState(env: Env, tgId: number, symbol: string, tf: string, s: ConsState): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare(
      "INSERT INTO cons_state (k, in_box, box_low, box_high, last_event_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
        "ON CONFLICT(k) DO UPDATE SET in_box = excluded.in_box, box_low = excluded.box_low, box_high = excluded.box_high, last_event_at = excluded.last_event_at, updated_at = excluded.updated_at"
    )
      .bind(stateKey(tgId, symbol, tf), s.in_box ? 1 : 0, s.box_low, s.box_high, s.last_event_at, Date.now())
      .run();
  } catch (err) {
    console.error("cons state save failed:", err instanceof Error ? err.message : err);
  }
}

// ---------- کانسولیدیشن‌های فعالِ یک کاربر ----------

export interface ActiveConsolidation {
  symbol: string;
  tf: string;
  box_low: number;
  box_high: number;
  updated_at: number;
}

/**
 * کوین‌هایی که رصدِ خودکارِ همین کاربر الان «داخلِ جعبه» می‌بیند.
 * فقط ردیف‌های تازه (۳۰ دقیقهٔ اخیر) — ردیفِ in_box هر ارزیابی تازه می‌شود،
 * پس کهنه‌شدن یعنی رصد دیگر سراغش نرفته (حذف از واچ‌لیست/تغییر تایم‌فریم/خاموشی).
 */
export async function activeConsolidationsOf(env: Env, tgId: number): Promise<ActiveConsolidation[]> {
  await schemaOnce(env);
  try {
    const rows = await env.DB.prepare(
      "SELECT k, box_low, box_high, updated_at FROM cons_state WHERE k LIKE ?1 AND in_box = 1 AND updated_at > ?2"
    )
      .bind(`${tgId}|%`, Date.now() - 30 * 60_000)
      .all<{ k: string; box_low: number | null; box_high: number | null; updated_at: number }>();
    const out: ActiveConsolidation[] = [];
    for (const r of rows.results ?? []) {
      const [, symbol, tf] = r.k.split("|");
      if (!symbol || !tf || r.box_low == null || r.box_high == null) continue;
      out.push({ symbol, tf, box_low: r.box_low, box_high: r.box_high, updated_at: r.updated_at });
    }
    return out;
  } catch (err) {
    console.error("cons active load failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

// ---------- نوبت‌دهی و دروازهٔ کرن — همان الگوی sr/state.ts ----------

export async function consNextRound(env: Env, maxRound: number): Promise<number> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT v FROM cons_progress WHERE k = ?1").bind("round").first<{ v: string }>();
    const cur = r ? Number(r.v) || 0 : 0;
    await env.DB.prepare("INSERT OR REPLACE INTO cons_progress (k, v) VALUES (?1, ?2)")
      .bind("round", String((cur + 1) % Math.max(1, maxRound)))
      .run();
    return cur % Math.max(1, maxRound);
  } catch (err) {
    console.error("cons round failed:", err instanceof Error ? err.message : err);
    return 0;
  }
}

/** دروازهٔ فاصلهٔ اجرا — اسکنِ کانسولیدیشن هر «gateSec» ثانیه یک‌بار؛ فشارِ کمتر بر صرافی */
export async function consGateReady(env: Env, gateSec: number): Promise<boolean> {
  await schemaOnce(env);
  try {
    const now = Date.now();
    const r = await env.DB.prepare("SELECT v FROM cons_progress WHERE k = ?1").bind("lastRun").first<{ v: string }>();
    const last = r ? Number(r.v) || 0 : 0;
    if (now - last < gateSec * 1000) return false;
    await env.DB.prepare("INSERT OR REPLACE INTO cons_progress (k, v) VALUES (?1, ?2)").bind("lastRun", String(now)).run();
    return true;
  } catch (err) {
    console.error("cons gate failed:", err instanceof Error ? err.message : err);
    return true; // خطا مانعِ کاررسانی نشود
  }
}
