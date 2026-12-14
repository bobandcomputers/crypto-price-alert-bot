/**
 * پایداریِ موتور S/R روی D1 — منطقه‌ها، رویدادها (بدونِ تکرار از دوباره‌راه‌اندازیِ Worker)،
 * سقف‌های سقف‌سنجیِ ATH/ATL و نشانگرِ نوبت‌دهیِ کرن.
 * همه‌چیز در «همان» دیتابیسِ DB است — سقفِ رایگانِ D1 برای نوشتن ۱۰۰ هزار در روز است؛ خیلی سرِ رحمت.
 */
import type { Env } from "../types.ts";
import { allowedSql, ownerId } from "../access.ts";
import type { SrZone } from "./core.ts";

// ---------- طرحِ جداول (یک‌بار در حیاتِ isolate ساخته می‌شود) ----------

let schemaReady: Promise<void> | null = null;

function schemaOnce(env: Env): Promise<void> {
  schemaReady ??= (async () => {
    await env.DB.batch([
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS sr_zones (
          k TEXT PRIMARY KEY,
          sym TEXT NOT NULL,
          tf TEXT NOT NULL,
          v TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`
      ),
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS sr_events (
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
        `CREATE TABLE IF NOT EXISTS sr_prefs (
          tg_id INTEGER PRIMARY KEY,
          enabled INTEGER NOT NULL DEFAULT 1,
          types TEXT NOT NULL DEFAULT 'all',
          tfs TEXT NOT NULL DEFAULT 'all',
          updated_at INTEGER NOT NULL
        )`
      ),
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS sr_extremes (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`
      ),
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS sr_progress (
          k TEXT PRIMARY KEY,
          v TEXT NOT NULL
        )`
      ),
      env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_sr_zones_sym ON sr_zones (sym, tf)`),
    ]);
    // مهاجرتِ یک‌باره: ستونِ تایم‌فریم‌هایِ مجاز برای پایگاه‌هایِ پیشین
    const prefsV2 = await env.DB.prepare("SELECT v FROM sr_progress WHERE k = ?1").bind("prefsV2").first<{ v: string }>();
    if (!prefsV2) {
      try {
        const migrated = await env.DB.prepare("SELECT 1 FROM pragma_table_info('sr_prefs') WHERE name='tfs'").first();
        if (!migrated) await env.DB.prepare("ALTER TABLE sr_prefs ADD COLUMN tfs TEXT NOT NULL DEFAULT 'all'").run();
        await env.DB.prepare("INSERT OR REPLACE INTO sr_progress (k, v) VALUES ('prefsV2', '1')").run();
      } catch (e) {
        console.error("sr prefs migration (non-fatal):", e instanceof Error ? e.message : e);
      }
    }
    // مهاجرتِ یک‌باره: کلیدِ رویداد از (k) به (k, chat_id) — هر گپ ردیفِ خودش را دارد
    const migrated = await env.DB.prepare("SELECT v FROM sr_progress WHERE k = ?1").bind("eventsV2").first<{ v: string }>();
    if (!migrated) {
      try {
        await env.DB.batch([
          env.DB.prepare("ALTER TABLE sr_events RENAME TO sr_events_v1"),
          env.DB.prepare(
            `CREATE TABLE sr_events (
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
            "INSERT OR IGNORE INTO sr_events (k, chat_id, md, status, tries, created_at) SELECT k, chat_id, md, status, tries, created_at FROM sr_events_v1"
          ),
          env.DB.prepare("DROP TABLE sr_events_v1"),
          env.DB.prepare("INSERT OR REPLACE INTO sr_progress (k, v) VALUES ('eventsV2', '1')"),
        ]);
      } catch (e) {
        console.error("sr events migration (non-fatal):", e instanceof Error ? e.message : e);
      }
    }
  })().catch((e) => {
    console.error("sr schema failed:", e instanceof Error ? e.message : e);
    schemaReady = null;
  }) as Promise<void>;
  return schemaReady;
}

// ---------- منطقه‌ها ----------

export async function saveZones(env: Env, sym: string, tf: string, zones: SrZone[]): Promise<void> {
  await schemaOnce(env);
  const now = Date.now();
  const stmts = zones.map((z) =>
    env.DB.prepare(
      "INSERT INTO sr_zones (k, sym, tf, v, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at"
    )
      .bind(`${sym}|${tf}|${z.zone_id}`, sym, tf, JSON.stringify(z), now)
  );
  if (stmts.length > 0) await env.DB.batch(stmts);
  // حذفِ منطقه‌هایی که دیگر در خروجیِ تحلیل نیستند (منبعشان شده «ساختارِ برتر» یا پروندشان غلط از آب درآمد)
  const keep = new Set(zones.map((z) => `${sym}|${tf}|${z.zone_id}`));
  if (zones.length > 0) {
    const old = await env.DB.prepare(`SELECT k FROM sr_zones WHERE sym = ?1 AND tf = ?2`).bind(sym, tf).all<{ k: string }>();
    const stale = (old.results ?? []).map((r) => r.k).filter((k) => !keep.has(k));
    if (stale.length > 0) {
      await env.DB.batch(stale.map((k) => env.DB.prepare("DELETE FROM sr_zones WHERE k = ?1").bind(k)));
    }
  }
}

export async function loadZones(env: Env, sym: string, tf: string): Promise<SrZone[]> {
  await schemaOnce(env);
  try {
    const rows = await env.DB.prepare(`SELECT v FROM sr_zones WHERE sym = ?1 AND tf = ?2`).bind(sym, tf).all<{ v: string }>();
    return (rows.results ?? []).map((r) => JSON.parse(r.v) as SrZone).filter((z) => z && typeof z.center === "number");
  } catch (err) {
    console.error("sr loadZones failed:", err instanceof Error ? err.message : err);
    return [];
  }
}

// ---------- رویدادها (کلیدِ آشتیِ انحصاری — ضدِ دوباره‌پیام بعد از ری‌استارت) ----------

/**
 * رویدادها — ضدِ دوباره‌پیام بعد از ری‌استارتِ Worker:
 * هر (رویداد، گپ) یک ردیف؛ وضعیت ۰=صف، ۱=تحویل‌شده، ۲=خاموش‌شده به‌خواهشِ کاربر (بدونِ ارسال، بدونِ بک‌لاگ).
 */
export interface PendingEvent {
  k: string;
  chatId: number;
  md: string;
  tries: number;
}

/** صف کردنِ رویداد برای یک گپ — کلیدِ (k, chat_id) تکراری دوباره نمی‌رود */
export async function enqueueEvent(env: Env, k: string, chatId: number, md: string): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO sr_events (k, chat_id, md, status, tries, created_at) VALUES (?1, ?2, ?3, 0, 0, ?4)")
      .bind(k, chatId, md, Date.now())
      .run();
  } catch (err) {
    console.error("sr enqueue failed:", err instanceof Error ? err.message : err);
  }
}

/** خاموش‌کردنِ رویداد برای یک گپ — ثبتِ نهایی بدونِ ارسال؛ دوباره‌فعال‌کردن، بک‌لاگِ قدیمی را سرریز نمی‌کند */
export async function suppressEvent(env: Env, k: string, chatId: number): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare("INSERT OR IGNORE INTO sr_events (k, chat_id, md, status, tries, created_at) VALUES (?1, ?2, '', 2, 0, ?3)")
      .bind(k, chatId, Date.now())
      .run();
  } catch (err) {
    console.error("sr suppress failed:", err instanceof Error ? err.message : err);
  }
}

export async function pendingEvents(env: Env, limit = 20): Promise<PendingEvent[]> {
  await schemaOnce(env);
  const rows = await env.DB.prepare(
    `SELECT k, chat_id, md, tries FROM sr_events WHERE status = 0 AND tries < 3 AND ${allowedSql("chat_id", "?2")} ORDER BY created_at LIMIT ?1`
  )
    .bind(limit, ownerId(env))
    .all<{ k: string; chat_id: number; md: string; tries: number }>();
  return (rows.results ?? []).map((r) => ({ k: r.k, chatId: r.chat_id, md: r.md, tries: r.tries }));
}

export async function markDelivered(env: Env, k: string, chatId: number, ok: boolean): Promise<void> {
  await schemaOnce(env);
  try {
    if (ok) {
      await env.DB.prepare("UPDATE sr_events SET status = 1 WHERE k = ?1 AND chat_id = ?2").bind(k, chatId).run();
    } else {
      await env.DB.prepare("UPDATE sr_events SET tries = tries + 1 WHERE k = ?1 AND chat_id = ?2 AND tries < 2").bind(k, chatId).run();
    }
  } catch (err) {
    console.error("sr mark failed:", err instanceof Error ? err.message : err);
  }
}

/** این رویداد قبلاً به سرنوشتِ نهایی رسیده (تحویل یا خاموشیِ کاربر)؟ — ضدِ تولیدِ دوباره */
export async function isDelivered(env: Env, k: string): Promise<boolean> {
  await schemaOnce(env);
  const r = await env.DB.prepare("SELECT status FROM sr_events WHERE k = ?1 LIMIT 1").bind(k).first<{ status: number }>();
  return r != null && r.status !== 0;
}

// ---------- ترجیحاتِ سیگنالِ S/R هر کاربر ----------

export interface SrPrefs {
  /** کلِ موتورِ S/R روشن است؟ (پیش‌فرض: بله) */
  enabled: boolean;
  /** دسته‌های مجاز — "all" یا شناسه‌های دسته */
  types: string[] | "all";
  /** تایم‌فریم‌های مجاز برای قوانینِ منطقه‌ای — "all" یا فهرست (۱h/۴h/۱d/۱w) */
  tfs: string[] | "all";
}

export async function loadSrPrefs(env: Env, tgId: number): Promise<SrPrefs> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT enabled, types, tfs FROM sr_prefs WHERE tg_id = ?1").bind(tgId).first<{ enabled: number; types: string; tfs: string }>();
    if (!r) return { enabled: true, types: "all", tfs: "all" };
    return {
      enabled: r.enabled === 1,
      types: r.types === "all" || !r.types ? "all" : r.types.split(","),
      tfs: r.tfs === "all" || !r.tfs ? "all" : r.tfs.split(","),
    };
  } catch {
    return { enabled: true, types: "all", tfs: "all" };
  }
}

export async function saveSrPrefs(env: Env, tgId: number, prefs: SrPrefs): Promise<void> {
  await schemaOnce(env);
  await env.DB.prepare(
    "INSERT INTO sr_prefs (tg_id, enabled, types, tfs, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(tg_id) DO UPDATE SET enabled = excluded.enabled, types = excluded.types, tfs = excluded.tfs, updated_at = excluded.updated_at"
  )
    .bind(tgId, prefs.enabled ? 1 : 0, prefs.types === "all" ? "all" : prefs.types.join(","), prefs.tfs === "all" ? "all" : prefs.tfs.join(","), Date.now())
    .run();
}

// ---------- افرادِ زیرِ مشاهده‌ی یک نماد ----------

export async function watchlistSubscribers(env: Env, base: string): Promise<number[]> {
  const rows = await env.DB.prepare(`SELECT tg_id FROM watchlist WHERE symbol = ?1 AND ${allowedSql("tg_id", "?2")}`)
    .bind(base, ownerId(env)).all<{ tg_id: number }>();
  return (rows.results ?? []).map((r) => r.tg_id);
}

/** نمادهای واچ‌لیستِ فقطِ کاربرانی که S/Rشان روشن است — خوراکِ کرنِ تحلیل */
export async function allWatchSymbols(env: Env): Promise<string[]> {
  await schemaOnce(env);
  const rows = await env.DB.prepare(
    `SELECT DISTINCT w.symbol AS symbol FROM watchlist w WHERE ${allowedSql("w.tg_id")} AND NOT EXISTS (SELECT 1 FROM sr_prefs p WHERE p.tg_id = w.tg_id AND p.enabled = 0)`
  ).bind(ownerId(env)).all<{ symbol: string }>();
  return (rows.results ?? []).map((r) => r.symbol).filter(Boolean);
}

// ---------- سقف‌سنجیِ تاریخی: ATH/ATL با حافظه‌ی کامل ----------

export interface ExtremeRec {
  kind: "ath" | "atl";
  price: number;
  t: number; // زمانِ کندلِ منبع
  earliest: number; // نخستینِ کندلِ موجود — میزانِ پوششِ تاریخِ در دسترس را عیان می‌کند
}

export async function loadExtremes(env: Env, sym: string): Promise<Record<string, { rec: ExtremeRec; old: boolean }>> {
  await schemaOnce(env);
  const out: Record<string, { rec: ExtremeRec; old: boolean }> = {};
  try {
    const rows = await env.DB.prepare("SELECT k, v FROM sr_extremes WHERE k LIKE ?1").bind(`${sym}|%`).all<{ k: string; v: string }>();
    for (const r of rows.results ?? []) {
      const [, kind] = r.k.split("|");
      if (!kind) continue;
      const isOld = kind.includes("#old");
      out[isOld ? kind.slice(0, -4) : kind] = { rec: JSON.parse(r.v) as ExtremeRec, old: isOld };
    }
  } catch (err) {
    console.error("sr extremes load failed:", err instanceof Error ? err.message : err);
  }
  return out;
}

/** رکوردِ تازه جایگزینِ می‌شود ولی رکوردِ قبلی به‌عنوانِ «سقفِ تاریخیِ شاخص» باقی می‌ماند — حذفِ تاریخ ممنوع */
export async function saveExtreme(env: Env, sym: string, rec: ExtremeRec, prev: ExtremeRec | null): Promise<void> {
  await schemaOnce(env);
  try {
    if (prev) {
      await env.DB.prepare("INSERT OR REPLACE INTO sr_extremes (k, v, updated_at) VALUES (?1, ?2, ?3)")
        .bind(`${sym}|${rec.kind}#old`, JSON.stringify(prev), Date.now())
        .run();
    }
    await env.DB.prepare("INSERT OR REPLACE INTO sr_extremes (k, v, updated_at) VALUES (?1, ?2, ?3)")
      .bind(`${sym}|${rec.kind}`, JSON.stringify(rec), Date.now())
      .run();
  } catch (err) {
    console.error("sr extreme save failed:", err instanceof Error ? err.message : err);
  }
}

// ---------- نوبت‌دهیِ راند رابین برای کرن ----------

export async function nextRound(env: Env, maxRound: number): Promise<number> {
  await schemaOnce(env);
  try {
    const r = await env.DB.prepare("SELECT v FROM sr_progress WHERE k = ?1").bind("round").first<{ v: string }>();
    const cur = r ? Number(r.v) || 0 : 0;
    await env.DB.prepare("INSERT OR REPLACE INTO sr_progress (k, v) VALUES (?1, ?2)")
      .bind("round", String((cur + 1) % Math.max(1, maxRound)))
      .run();
    return cur % Math.max(1, maxRound);
  } catch (err) {
    console.error("sr round failed:", err instanceof Error ? err.message : err);
    return 0;
  }
}

/** دروازه‌ی فاصله‌ی اجرا — تحلیلِ S/R هر «gateSec» ثانیه یک‌بار؛ فشارِ کمتر بر صرافی */
export async function srGateReady(env: Env, gateSec: number): Promise<boolean> {
  await schemaOnce(env);
  try {
    const now = Date.now();
    const r = await env.DB.prepare("SELECT v FROM sr_progress WHERE k = ?1").bind("lastRun").first<{ v: string }>();
    const last = r ? Number(r.v) || 0 : 0;
    if (now - last < gateSec * 1000) return false;
    await env.DB.prepare("INSERT OR REPLACE INTO sr_progress (k, v) VALUES (?1, ?2)").bind("lastRun", String(now)).run();
    return true;
  } catch (err) {
    console.error("sr gate failed:", err instanceof Error ? err.message : err);
    return true; // خطا مانعِ کاررسانی نشود
  }
}
