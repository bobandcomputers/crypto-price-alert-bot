/**
 * پایداریِ موتورِ الگوهای کندل روی D1 — الگوی wy/state.ts:
 *  • pt_state: نشانگرِ کندلِ پردازش‌شده برای هر (نماد، تایم‌فریم)
 *  • pt_events: صفِ رویداد با کلیدِ آشتیِ انحصاری (k, chat_id) — ضدِ دوباره‌پیام
 *    بعد از ری‌استارت؛ خاموشیِ کاربر با status=2 ثبتِ نهایی می‌شود تا
 *    روشن‌کردنِ دوباره، بک‌لاگِ قدیمی را سرریز نکند.
 *  • pt_progress: نوبت‌دهیِ راند و دروازهٔ فاصلهٔ اجرا
 * جداول در نخستین استفاده ساخته می‌شوند — مایگریشنِ SQL لازم نیست.
 */
import type { Env } from "../types.ts";
import { allowedSql, ownerId } from "../access.ts";
import type { PtState } from "./core.ts";

// ---------- طرحِ جداول (یک‌بار در حیاتِ isolate) ----------

let schemaReady: Promise<void> | null = null;

function schemaOnce(env: Env): Promise<void> {
  schemaReady ??= (async () => {
    await env.DB.batch([
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS pt_state (
          k TEXT PRIMARY KEY,
          sym TEXT NOT NULL,
          tf TEXT NOT NULL,
          v TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`
      ),
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS pt_events (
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
        `CREATE TABLE IF NOT EXISTS pt_progress (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        )`
      ),
      env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_pt_state_sym ON pt_state (sym, tf)`),
    ]);
  })().catch((e) => {
    console.error("pt schema failed:", e instanceof Error ? e.message : e);
    schemaReady = null;
  }) as Promise<void>;
  return schemaReady;
}

// ---------- وضعیتِ ماشین ----------

const stateKey = (sym: string, tf: string) => `${sym}|${tf}`;

export async function loadPtState(env: Env, sym: string, tf: string): Promise<PtState | null> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT v FROM pt_state WHERE k = ?1").bind(stateKey(sym, tf)).first<{ v: string }>();
    return r ? (JSON.parse(r.v) as PtState) : null;
  } catch (err) {
    console.error("pt state load failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function savePtState(env: Env, sym: string, tf: string, st: PtState): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare(
      "INSERT INTO pt_state (k, sym, tf, v, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at"
    )
      .bind(stateKey(sym, tf), sym, tf, JSON.stringify(st), Date.now())
      .run();
  } catch (err) {
    console.error("pt state save failed:", err instanceof Error ? err.message : err);
  }
}

// ---------- صفِ رویدادها ----------

export interface PtPendingEvent {
  k: string;
  chatId: number;
  md: string;
  tries: number;
}

/** صف کردنِ رویداد برای یک گپ — کلیدِ (k, chat_id) تکراری دوباره نمی‌رود */
export async function enqueuePtEvent(env: Env, k: string, chatId: number, md: string): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO pt_events (k, chat_id, md, status, tries, created_at) VALUES (?1, ?2, ?3, 0, 0, ?4)")
      .bind(k, chatId, md, Date.now())
      .run();
  } catch (err) {
    console.error("pt enqueue failed:", err instanceof Error ? err.message : err);
  }
}

/** خاموشیِ کاربر — ثبتِ نهاییِ بی‌ارسال؛ روشن‌کردنِ دوباره بک‌لاگ را سرریز نمی‌کند */
export async function suppressPtEvent(env: Env, k: string, chatId: number): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO pt_events (k, chat_id, md, status, tries, created_at) VALUES (?1, ?2, '', 2, 0, ?3)")
      .bind(k, chatId, Date.now())
      .run();
  } catch (err) {
    console.error("pt suppress failed:", err instanceof Error ? err.message : err);
  }
}

export async function pendingPtEvents(env: Env, limit = 12): Promise<PtPendingEvent[]> {
  await schemaOnce(env);
  try {
    const rows = await env.DB.prepare(
      `SELECT k, chat_id, md, tries FROM pt_events WHERE status = 0 AND tries < 3 AND ${allowedSql("chat_id", "?2")} ORDER BY created_at LIMIT ?1`
    )
      .bind(limit, ownerId(env))
      .all<{ k: string; chat_id: number; md: string; tries: number }>();
    return (rows.results ?? []).map((r) => ({ k: r.k, chatId: r.chat_id, md: r.md, tries: r.tries }));
  } catch (err) {
    console.error("pt pending failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

export async function markPtDelivered(env: Env, k: string, chatId: number, ok: boolean): Promise<void> {
  await schemaOnce(env);
  try {
    if (ok) {
      await env.DB.prepare("UPDATE pt_events SET status = 1 WHERE k = ?1 AND chat_id = ?2").bind(k, chatId).run();
    } else {
      await env.DB.prepare("UPDATE pt_events SET tries = tries + 1 WHERE k = ?1 AND chat_id = ?2 AND tries < 2").bind(k, chatId).run();
    }
  } catch (err) {
    console.error("pt mark failed:", err instanceof Error ? err.message : err);
  }
}

/** این رویداد قبلاً به سرنوشتِ نهایی رسیده؟ — ضدِ تولیدِ دوباره */
export async function isPtDelivered(env: Env, k: string): Promise<boolean> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT status FROM pt_events WHERE k = ?1 LIMIT 1").bind(k).first<{ status: number }>();
    return r != null && r.status !== 0;
  } catch (err) {
    console.error("pt isDelivered failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

// ---------- نوبت‌دهی و دروازهٔ کرن — همان الگوی wy/state.ts ----------

export async function ptNextRound(env: Env, maxRound: number): Promise<number> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT v FROM pt_progress WHERE k = ?1").bind("round").first<{ v: string }>();
    const cur = r ? Number(r.v) || 0 : 0;
    await env.DB.prepare("INSERT OR REPLACE INTO pt_progress (k, v) VALUES (?1, ?2)")
      .bind("round", String((cur + 1) % Math.max(1, maxRound)))
      .run();
    return cur % Math.max(1, maxRound);
  } catch (err) {
    console.error("pt round failed:", err instanceof Error ? err.message : err);
    return 0;
  }
}

export async function ptGateReady(env: Env, gateSec: number): Promise<boolean> {
  await schemaOnce(env);
  try {
    const now = Date.now();
    const r = await env.DB.prepare("SELECT v FROM pt_progress WHERE k = ?1").bind("lastRun").first<{ v: string }>();
    const last = r ? Number(r.v) || 0 : 0;
    if (now - last < gateSec * 1000) return false;
    await env.DB.prepare("INSERT OR REPLACE INTO pt_progress (k, v) VALUES (?1, ?2)").bind("lastRun", String(now)).run();
    return true;
  } catch (err) {
    console.error("pt gate failed:", err instanceof Error ? err.message : err);
    return true; // خطا مانعِ کاررسانی نشود
  }
}
