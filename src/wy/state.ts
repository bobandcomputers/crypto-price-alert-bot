/**
 * پایداریِ موتورِ فازبندیِ حجمی روی D1 — الگوی sr/state.ts:
 *  • wy_state: وضعیتِ ماشین (جعبه/فاز/شواهد) برای هر (نماد، تایم‌فریم)
 *  • wy_events: صفِ رویداد با کلیدِ آشتیِ انحصاری (k, chat_id) — ضدِ دوباره‌پیام
 *    بعد از ری‌استارت؛ خاموشیِ کاربر با status=2 ثبتِ نهایی می‌شود تا
 *    روشن‌کردنِ دوباره، بک‌لاگِ قدیمی را سرریز نکند.
 *  • wy_progress: نوبت‌دهیِ راند و دروازهٔ فاصلهٔ اجرا
 * جداول در نخستین استفاده ساخته می‌شوند — مایگریشنِ SQL لازم نیست.
 */
import type { Env } from "../types.ts";
import { allowedSql, ownerId } from "../access.ts";
import type { WyState } from "./core.ts";

// ---------- طرحِ جداول (یک‌بار در حیاتِ isolate) ----------

let schemaReady: Promise<void> | null = null;

function schemaOnce(env: Env): Promise<void> {
  schemaReady ??= (async () => {
    await env.DB.batch([
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS wy_state (
          k TEXT PRIMARY KEY,
          sym TEXT NOT NULL,
          tf TEXT NOT NULL,
          v TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`
      ),
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS wy_events (
          k TEXT NOT NULL,
          chat_id INTEGER NOT NULL,
          md TEXT NOT NULL DEFAULT '',
          status INTEGER NOT NULL DEFAULT 0,
          tries INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (k, chat_id)
        )`
      ),
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS wy_progress (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        )`
      ),
      env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_wy_state_sym ON wy_state (sym, tf)`),
    ]);
  })().catch((e) => {
    console.error("wy schema failed:", e instanceof Error ? e.message : e);
    schemaReady = null;
  }) as Promise<void>;
  return schemaReady;
}

// ---------- وضعیتِ ماشین ----------

const stateKey = (sym: string, tf: string) => `${sym}|${tf}`;

export async function loadWyState(env: Env, sym: string, tf: string): Promise<WyState | null> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT v FROM wy_state WHERE k = ?1").bind(stateKey(sym, tf)).first<{ v: string }>();
    return r ? (JSON.parse(r.v) as WyState) : null;
  } catch (err) {
    console.error("wy state load failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function saveWyState(env: Env, sym: string, tf: string, st: WyState): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare(
      "INSERT INTO wy_state (k, sym, tf, v, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at"
    )
      .bind(stateKey(sym, tf), sym, tf, JSON.stringify(st), Date.now())
      .run();
  } catch (err) {
    console.error("wy state save failed:", err instanceof Error ? err.message : err);
  }
}

// ---------- صفِ رویدادها ----------

export interface WyPendingEvent {
  k: string;
  chatId: number;
  md: string;
  tries: number;
}

/** صف کردنِ رویداد برای یک گپ — کلیدِ (k, chat_id) تکراری دوباره نمی‌رود */
export async function enqueueWyEvent(env: Env, k: string, chatId: number, md: string): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO wy_events (k, chat_id, md, status, tries, created_at) VALUES (?1, ?2, ?3, 0, 0, ?4)")
      .bind(k, chatId, md, Date.now())
      .run();
  } catch (err) {
    console.error("wy enqueue failed:", err instanceof Error ? err.message : err);
  }
}

/** خاموشیِ کاربر — ثبتِ نهاییِ بی‌ارسال؛ روشن‌کردنِ دوباره بک‌لاگ را سرریز نمی‌کند */
export async function suppressWyEvent(env: Env, k: string, chatId: number): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO wy_events (k, chat_id, md, status, tries, created_at) VALUES (?1, ?2, '', 2, 0, ?3)")
      .bind(k, chatId, Date.now())
      .run();
  } catch (err) {
    console.error("wy suppress failed:", err instanceof Error ? err.message : err);
  }
}

export async function pendingWyEvents(env: Env, limit = 12): Promise<WyPendingEvent[]> {
  await schemaOnce(env);
  try {
    const rows = await env.DB.prepare(
      `SELECT k, chat_id, md, tries FROM wy_events WHERE status = 0 AND tries < 3 AND ${allowedSql("chat_id", "?2")} ORDER BY created_at LIMIT ?1`
    )
      .bind(limit, ownerId(env))
      .all<{ k: string; chat_id: number; md: string; tries: number }>();
    return (rows.results ?? []).map((r) => ({ k: r.k, chatId: r.chat_id, md: r.md, tries: r.tries }));
  } catch (err) {
    console.error("wy pending failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

export async function markWyDelivered(env: Env, k: string, chatId: number, ok: boolean): Promise<void> {
  await schemaOnce(env);
  try {
    if (ok) {
      await env.DB.prepare("UPDATE wy_events SET status = 1 WHERE k = ?1 AND chat_id = ?2").bind(k, chatId).run();
    } else {
      await env.DB.prepare("UPDATE wy_events SET tries = tries + 1 WHERE k = ?1 AND chat_id = ?2 AND tries < 2").bind(k, chatId).run();
    }
  } catch (err) {
    console.error("wy mark failed:", err instanceof Error ? err.message : err);
  }
}

/** این رویداد قبلاً به سرنوشتِ نهایی رسیده؟ — ضدِ تولیدِ دوباره */
export async function isWyDelivered(env: Env, k: string): Promise<boolean> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT status FROM wy_events WHERE k = ?1 LIMIT 1").bind(k).first<{ status: number }>();
    return r != null && r.status !== 0;
  } catch (err) {
    console.error("wy isDelivered failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

// ---------- نوبت‌دهی و دروازهٔ کرن — همان الگوی cons/state.ts ----------

export async function wyNextRound(env: Env, maxRound: number): Promise<number> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT v FROM wy_progress WHERE k = ?1").bind("round").first<{ v: string }>();
    const cur = r ? Number(r.v) || 0 : 0;
    await env.DB.prepare("INSERT OR REPLACE INTO wy_progress (k, v) VALUES (?1, ?2)")
      .bind("round", String((cur + 1) % Math.max(1, maxRound)))
      .run();
    return cur % Math.max(1, maxRound);
  } catch (err) {
    console.error("wy round failed:", err instanceof Error ? err.message : err);
    return 0;
  }
}

export async function wyGateReady(env: Env, gateSec: number): Promise<boolean> {
  await schemaOnce(env);
  try {
    const now = Date.now();
    const r = await env.DB.prepare("SELECT v FROM wy_progress WHERE k = ?1").bind("lastRun").first<{ v: string }>();
    const last = r ? Number(r.v) || 0 : 0;
    if (now - last < gateSec * 1000) return false;
    await env.DB.prepare("INSERT OR REPLACE INTO wy_progress (k, v) VALUES (?1, ?2)").bind("lastRun", String(now)).run();
    return true;
  } catch (err) {
    console.error("wy gate failed:", err instanceof Error ? err.message : err);
    return true; // خطا مانعِ کاررسانی نشود
  }
}
