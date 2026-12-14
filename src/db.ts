import type { Env } from "./types.ts";
import { DEFAULTS } from "./defaults.ts";
import { allowedSql, ownerId } from "./access.ts";

// ---------- کشِ داغ روی D1 (جایگزینِ KV — سقفِ رایگانِ نوشتنِ KV فقط ۱۰۰۰/روز بود) ----------
// D1 رایگان: ۱۰۰ هزار نوشتن در روز — برای کشِ تیکرها/کندل‌ها به‌قدرِ کافی است.

interface CacheRow {
  v: string;
}

let cacheSchemaReady: Promise<void> | null = null;

function cacheSchemaOnce(env: Env): Promise<void> {
  cacheSchemaReady ??= env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS cache (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL)"
  ).run().then(() => undefined);
  // خطا در ساختن را بلع می‌خوریم؛ get/put خودشان try/catch دارند
  return cacheSchemaReady.catch((e) => {
    console.error("cache schema failed:", e instanceof Error ? e.message : e);
    cacheSchemaReady = null;
  });
}

function cacheKeyLocal(key: string): string {
  // پیشوند تا اگر روزی یک جدولِ دیگر با کلیدهای مشابه آمد، تداخل نشود
  return `mk:${key}`;
}

/** خواندن از کشِ D1 — فقط ردیفی که هنوز تاریخش خطا نکرده */
export async function cacheGet<T>(env: Env, key: string): Promise<T | null> {
  try {
    await cacheSchemaOnce(env);
    const row = await env.DB.prepare("SELECT v FROM cache WHERE k = ?1 AND exp > ?2")
      .bind(cacheKeyLocal(key), Date.now())
      .first<CacheRow>();
    if (!row) return null;
    return JSON.parse(row.v) as T;
  } catch (err) {
    console.error("cache get failed:", err instanceof Error ? err.message : err);
    return null;
  }
}

/** نوشتن در کشِ D1 — TTL بر اساس میلی‌مِتثِ مطلق؛ ردیفِ همان کلید به‌روزرسانی می‌شود */
export async function cachePut(env: Env, key: string, value: unknown, ttlSec: number): Promise<void> {
  try {
    await cacheSchemaOnce(env);
    await env.DB.prepare(
      "INSERT INTO cache (k, v, exp) VALUES (?1, ?2, ?3) ON CONFLICT(k) DO UPDATE SET v = excluded.v, exp = excluded.exp"
    )
      .bind(cacheKeyLocal(key), JSON.stringify(value), Date.now() + ttlSec * 1000)
      .run();
  } catch (err) {
    console.error("cache put failed:", err instanceof Error ? err.message : err);
  }
}

// Concurrent symbols share an exchange cooldown. A later response can only extend it.
export async function cacheCooldown(env: Env, key: string, until: number): Promise<void> {
  await cacheSchemaOnce(env);
  await env.DB.prepare(
    `INSERT INTO cache (k, v, exp) VALUES (?1, ?2, ?3)
     ON CONFLICT(k) DO UPDATE SET v=excluded.v, exp=excluded.exp WHERE excluded.exp > cache.exp`
  ).bind(cacheKeyLocal(key), JSON.stringify(until), until).run();
}

// ---------- users ----------

export interface UserRow {
  tg_id: number;
  username: string | null;
  first_name: string | null;
}

export async function ensureUser(env: Env, u: { id: number; username?: string; first_name?: string }) {
  const db = env.DB;
  const existing = await db
    .prepare("SELECT tg_id FROM users WHERE tg_id = ?1")
    .bind(u.id)
    .first<number>();
  if (existing) return;
  await db
    .prepare("INSERT OR IGNORE INTO users (tg_id, username, first_name) VALUES (?1, ?2, ?3)")
    .bind(u.id, u.username ?? null, u.first_name ?? null)
    .run();
}

// ---------- settings ----------

export interface Settings {
  tf: string;
  consolid_pct: number;
  consolid_hours: number;
  ma_type: "ema" | "sma";
  ma_period: number;
  ma_tf: string;
  theme: string;
  /** نواحیِ S/R روی چارتِ /price — ۰ = خاموش، ۱ = روشن */
  sr_zones: number;
  /** کانسولیدیشنِ خودکارِ نمادهای واچ‌لیست — ۰ = خاموش، ۱ = روشن */
  cons_auto: number;
}

let settingsSchemaReady: Promise<void> | null = null;

/** نگهبانِ ستونِ تم — برای دیپلویهای قدیمی که مایگریشنِ 0002 رویشان ننشسته */
function settingsSchemaOnce(env: Env): Promise<void> {
  settingsSchemaReady ??= (async () => {
    try {
      const has = await env.DB.prepare(
        "SELECT 1 AS ok FROM pragma_table_info('settings') WHERE name = 'theme'"
      )
        .first<{ ok: number }>();
      if (!has) {
        await env.DB.prepare("ALTER TABLE settings ADD COLUMN theme TEXT NOT NULL DEFAULT 'dark'").run();
      }
      const hasSr = await env.DB.prepare(
        "SELECT 1 AS ok FROM pragma_table_info('settings') WHERE name = 'sr_zones'"
      )
        .first<{ ok: number }>();
      if (!hasSr) {
        await env.DB.prepare("ALTER TABLE settings ADD COLUMN sr_zones INTEGER NOT NULL DEFAULT 1").run();
      }
      const hasConsAuto = await env.DB.prepare(
        "SELECT 1 AS ok FROM pragma_table_info('settings') WHERE name = 'cons_auto'"
      )
        .first<{ ok: number }>();
      if (!hasConsAuto) {
        await env.DB.prepare("ALTER TABLE settings ADD COLUMN cons_auto INTEGER NOT NULL DEFAULT 1").run();
      }
    } catch (e) {
      console.error("settings schema migration failed:", e instanceof Error ? e.message : e);
    }
  })();
  return settingsSchemaReady;
}

export async function getSettings(env: Env, tgId: number): Promise<Settings> {
  await settingsSchemaOnce(env);
  const row = await env.DB.prepare(
    "SELECT tf, consolid_pct, consolid_hours, ma_type, ma_period, ma_tf, theme, sr_zones, cons_auto FROM settings WHERE tg_id = ?1"
  )
    .bind(tgId)
    .first<Settings>();
  if (!row) {
    // سینک نگه‌داشتن کپی با دیفالت‌ها — هر بار که دیفالت عوض شود سطر ساخته می‌شود
    await ensureSettings(env, tgId);
    return { ...DEFAULTS.settings };
  }
  return { ...DEFAULTS.settings, ...row };
}

async function ensureSettings(env: Env, tgId: number) {
  await settingsSchemaOnce(env);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO settings (tg_id, tf, consolid_pct, consolid_hours, ma_type, ma_period, ma_tf, theme, sr_zones, cons_auto) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)"
  )
    .bind(tgId, DEFAULTS.settings.tf, DEFAULTS.settings.consolid_pct, DEFAULTS.settings.consolid_hours, DEFAULTS.settings.ma_type, DEFAULTS.settings.ma_period, DEFAULTS.settings.ma_tf, DEFAULTS.settings.theme, DEFAULTS.settings.sr_zones, DEFAULTS.settings.cons_auto)
    .run();
}

export async function patchSettings(env: Env, tgId: number, patch: Partial<Settings>) {
  await ensureSettings(env, tgId);
  if (patch.tf !== undefined) {
    await env.DB.prepare("UPDATE settings SET tf = ?2 WHERE tg_id = ?1").bind(tgId, patch.tf).run();
  }
  if (patch.consolid_pct !== undefined) {
    await env.DB.prepare("UPDATE settings SET consolid_pct = ?2 WHERE tg_id = ?1").bind(tgId, patch.consolid_pct).run();
  }
  if (patch.consolid_hours !== undefined) {
    await env.DB.prepare("UPDATE settings SET consolid_hours = ?2 WHERE tg_id = ?1").bind(tgId, patch.consolid_hours).run();
  }
  if (patch.ma_type !== undefined) {
    await env.DB.prepare("UPDATE settings SET ma_type = ?2 WHERE tg_id = ?1").bind(tgId, patch.ma_type).run();
  }
  if (patch.ma_period !== undefined) {
    await env.DB.prepare("UPDATE settings SET ma_period = ?2 WHERE tg_id = ?1").bind(tgId, patch.ma_period).run();
  }
  if (patch.ma_tf !== undefined) {
    await env.DB.prepare("UPDATE settings SET ma_tf = ?2 WHERE tg_id = ?1").bind(tgId, patch.ma_tf).run();
  }
  if (patch.theme !== undefined) {
    await env.DB.prepare("UPDATE settings SET theme = ?2 WHERE tg_id = ?1").bind(tgId, patch.theme).run();
  }
  if (patch.sr_zones !== undefined) {
    await env.DB.prepare("UPDATE settings SET sr_zones = ?2 WHERE tg_id = ?1").bind(tgId, patch.sr_zones ? 1 : 0).run();
  }
  if (patch.cons_auto !== undefined) {
    await env.DB.prepare("UPDATE settings SET cons_auto = ?2 WHERE tg_id = ?1").bind(tgId, patch.cons_auto ? 1 : 0).run();
  }
}

// ---------- watchlist ----------

export async function watchlistOf(env: Env, tgId: number): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT symbol FROM watchlist WHERE tg_id = ?1 ORDER BY added_at"
  )
    .bind(tgId)
    .all<{ symbol: string }>();
  return (results ?? []).map((r) => r.symbol);
}

export async function watchlistAdd(env: Env, tgId: number, symbol: string) {
  await env.DB.prepare("INSERT OR IGNORE INTO watchlist (tg_id, symbol) VALUES (?1, ?2)")
    .bind(tgId, symbol)
    .run();
}

export async function watchlistRemove(env: Env, tgId: number, symbol: string) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM watchlist WHERE tg_id = ?1 AND symbol = ?2").bind(tgId, symbol),
  ]);
}

/** همهٔ نمادهای یکتای واچ‌لیستِ همهٔ کاربران — خوراکِ کانسولیدیشنِ خودکار */
export async function allWatchlistSymbols(env: Env): Promise<string[]> {
  const rows = await env.DB.prepare(`SELECT DISTINCT symbol FROM watchlist WHERE ${allowedSql("tg_id")}`)
    .bind(ownerId(env)).all<{ symbol: string }>();
  return (rows.results ?? []).map((r) => r.symbol).filter(Boolean);
}

// ---------- سیگنال اوتومات (scout) ----------

export type IdeaStatus = "active" | "entered" | "t1_hit" | "stopped" | "expired" | "invalidated" |
  "t2_hit" | "breakeven" | "completed" | "delivery_failed";

export interface TradeIdea {
  id: number;
  symbol: string;
  tg_id: number;
  direction: "long" | "short";
  entry: number;
  stop: number;
  t1: number;
  t2: number | null;
  rr: number;
  setup: string | null;
  reason: string | null;
  status: IdeaStatus;
  created_at: number;
  expires_at: number;
  updated_at: number;
}

export async function scoutEnabled(env: Env, tgId: number): Promise<boolean> {
  const row = await env.DB.prepare("SELECT enabled FROM scout_state WHERE tg_id = ?1")
    .bind(tgId)
    .first<{ enabled: number }>();
  return !!row?.enabled;
}

export async function scoutSetEnabled(env: Env, tgId: number, enabled: boolean) {
  await env.DB.prepare(
    `INSERT INTO scout_state (tg_id, enabled, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (tg_id) DO UPDATE SET enabled = ?2, updated_at = ?3`
  )
    .bind(tgId, enabled ? 1 : 0, Date.now())
    .run();
}

export async function scoutSymbolsOf(env: Env, tgId: number): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT symbol FROM scout_symbols WHERE tg_id = ?1 ORDER BY added_at"
  )
    .bind(tgId)
    .all<{ symbol: string }>();
  return (results ?? []).map((r) => r.symbol);
}

export async function scoutSymbolAdd(env: Env, tgId: number, symbol: string) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO scout_symbols (tg_id, symbol, added_at) VALUES (?1, ?2, ?3)"
  )
    .bind(tgId, symbol, Date.now())
    .run();
}

export async function scoutSymbolRemove(env: Env, tgId: number, symbol: string) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM scout_symbols WHERE tg_id = ?1 AND symbol = ?2").bind(tgId, symbol),
  ]);
}

/** جفت‌های (نماد، صاحبِ فعال) — خوراکِ موتور؛ فقط کاربرانی که روشن کرده‌اند */
export async function activeScoutPairs(env: Env) {
  const { results } = await env.DB.prepare(
    `SELECT s.symbol, st.tg_id, MAX(s.added_at, st.updated_at, COALESCE(a.granted_at,0)) AS since
     FROM scout_symbols s JOIN scout_state st ON st.tg_id = s.tg_id
     LEFT JOIN bot_access a ON a.owner_id=?1 AND a.tg_id=st.tg_id
     WHERE ?1>0 AND (st.tg_id=?1 OR a.tg_id IS NOT NULL) AND st.enabled = 1 ORDER BY s.symbol`
  ).bind(ownerId(env)).all<{ symbol: string; tg_id: number; since: number }>();
  return (results ?? []).filter((r) => r.symbol);
}

export async function claimIdea(
  env: Env,
  i: Omit<TradeIdea, "id" | "status" | "created_at" | "updated_at">,
  confirmedAt: number
): Promise<number> {
  const now = Date.now();
  const r = await env.DB.prepare(
    `INSERT INTO trade_ideas (symbol, tg_id, direction, entry, stop, t1, t2, rr, setup, reason, status, created_at, expires_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'entered', ?11, ?12, ?11
     FROM scout_symbols s JOIN scout_state st USING(tg_id)
      WHERE s.symbol=?1 AND s.tg_id=?2 AND st.enabled=1 AND MAX(s.added_at, st.updated_at) < ?13
        AND ?14>0 AND (?2=?14 OR EXISTS (SELECT 1 FROM bot_access WHERE owner_id=?14 AND tg_id=?2 AND granted_at < ?13))
       AND NOT EXISTS (SELECT 1 FROM trade_ideas WHERE symbol=?1 AND tg_id=?2
           AND (status IN ('active','entered','t1_hit') OR (created_at >= ?13 AND status != 'delivery_failed')))`
  )
    .bind(
      i.symbol, i.tg_id, i.direction, i.entry, i.stop, i.t1, i.t2 ?? null, i.rr,
      i.setup ?? null, i.reason ?? null, now, i.expires_at, confirmedAt, ownerId(env)
    )
    .run();
  return r.meta.changes ? r.meta.last_row_id : 0;
}

export async function updateIdeaStatus(env: Env, id: number, from: IdeaStatus, status: IdeaStatus, at: number): Promise<boolean> {
  const r = await env.DB.prepare(`UPDATE trade_ideas SET status = ?2, updated_at = ?3 WHERE id = ?1 AND status = ?4
    AND ${allowedSql("tg_id", "?5")}`)
    .bind(id, status, at, from, ownerId(env))
    .run();
  return (r.meta?.changes ?? 0) > 0;
}

export async function liveIdeasAll(env: Env): Promise<TradeIdea[]> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM trade_ideas WHERE status IN ('active','entered','t1_hit') AND ${allowedSql("tg_id")} ORDER BY id`
  ).bind(ownerId(env)).all<TradeIdea>();
  return results ?? [];
}

// ---------- alerts ----------

export type AlertType = "price" | "consolidation" | "ma";
export type AlertStatus = "active" | "fired" | "paused" | "canceled";

export interface AlertParams {
  /** برای هشدار درصدی: درصد نسبت به قیمت لحظه‌ی ساخت */
  pct?: number;
  /** قیمت مبنا در لحظه‌ی ساخت هشدار درصدی */
  basePrice?: number;
  maType?: "ema" | "sma";
  maPeriod?: number;
  /** تعداد کندل بسته‌شده‌ی متوالی بالای/پایین MA (پیش‌فرض ۱ = یک کندل کامل) */
  confirm?: number;
  /** حالتِ هشدارِ MA — کراس (پیش‌فرض)، تماسِ خط یا بریک‌اوتِ تأییدشده با حجم */
  mode?: "cross" | "touch" | "cross_volume";
  /** برای mode "cross_volume": نسبتِ حجمِ کندلِ شکست به میانگینِ حجم (پیش‌فرض ۲ — قانونِ کتاب جایش شاه) */
  volMult?: number;
  /** برای mode "cross_volume": پنجرهٔ میانگینِ حجم (پیش‌فرض ۲۰ کندل) */
  volWindow?: number;
  rangePct?: number;
  /** عرضِ بازه به‌جای درصد، به‌صورت مضربِ ATR همان تایم‌فریم (مقیاسِ خودِ نماد — مکتب ATR) */
  atrMult?: number;
  minHours?: number;
}

export interface AlertRow {
  id: number;
  tg_id: number;
  chat_id: number;
  type: AlertType;
  symbol: string;
  direction: string | null;
  target: number | null;
  target2: number | null;
  tf: string;
  params: AlertParams;
  group_tag: string | null;
  status: AlertStatus;
  created_at: string;
  fired_at: string | null;
}

function normalizeRow(r: Record<string, unknown>): AlertRow {
  return {
    ...r,
    params: JSON.parse((r.params as string) || "{}") as AlertParams,
  } as AlertRow;
}

export interface NewAlert {
  tg_id: number;
  chat_id: number;
  type: AlertType;
  symbol: string;
  direction: string | null;
  target: number | null;
  target2: number | null;
  tf: string;
  params: AlertParams;
  group_tag: string | null;
}

export async function createAlert(env: Env, a: NewAlert): Promise<number> {
  const res = await env.DB.prepare(
    `INSERT INTO alerts (tg_id, chat_id, type, symbol, direction, target, target2, tf, params, group_tag)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`
  )
    .bind(
      a.tg_id,
      a.chat_id,
      a.type,
      a.symbol,
      a.direction,
      a.target,
      a.target2,
      a.tf,
      JSON.stringify(a.params),
      a.group_tag
    )
    .run();
  return Number(res.meta.last_row_id);
}

export async function activeAlertsOf(env: Env, tgId: number, includePaused = true): Promise<AlertRow[]> {
  const pausedClause = includePaused ? "status IN ('active','paused')" : "status = 'active'";
  const { results } = await env.DB.prepare(
    `SELECT * FROM alerts WHERE tg_id = ?1 AND ${pausedClause} ORDER BY id`
  )
    .bind(tgId)
    .all<Record<string, unknown>>();
  return (results ?? []).map(normalizeRow);
}

export async function deleteAlert(env: Env, tgId: number, id: number): Promise<boolean> {
  const res = await env.DB.prepare("DELETE FROM alerts WHERE id = ?1 AND tg_id = ?2")
    .bind(id, tgId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function deleteAlertGroup(env: Env, tgId: number, groupTag: string): Promise<boolean> {
  const res = await env.DB.prepare("DELETE FROM alerts WHERE group_tag = ?1 AND tg_id = ?2")
    .bind(groupTag, tgId)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function setAlertStatus(env: Env, tgId: number, id: number, status: AlertStatus): Promise<boolean> {
  const res = await env.DB.prepare("UPDATE alerts SET status = ?3 WHERE id = ?1 AND tg_id = ?2")
    .bind(id, tgId, status)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

/** همه‌ی هشدارهای فعالِ یک نوع برای همه‌ی کاربران (برای کرون) */
export async function activeAlertsAll(env: Env): Promise<AlertRow[]> {
  const { results } = await env.DB.prepare(`SELECT * FROM alerts WHERE status = 'active' AND chat_id=tg_id AND ${allowedSql("tg_id")}`)
    .bind(ownerId(env)).all<Record<string, unknown>>();
  return (results ?? []).map(normalizeRow);
}

/**
 * فایر اتمیک: فقط اگر همچنان active باشد status را fired می‌کند.
 * اگر changes > 0 باشد یعنی این فراخوانی برنده شده و باید نوتیفیکشن بفرستد.
 */
export async function claimAlertFire(env: Env, id: number): Promise<boolean> {
  const res = await env.DB.prepare(
    `UPDATE alerts SET status = 'fired', fired_at = datetime('now') WHERE id = ?1 AND status = 'active'
     AND chat_id=tg_id AND ${allowedSql("tg_id", "?2")}`
  )
    .bind(id, ownerId(env))
    .run();
  return (res.meta.changes ?? 0) > 0;
}

/** یک هشدارِ متعلق به کاربر با id */
export async function getAlert(env: Env, tgId: number, id: number): Promise<AlertRow | null> {
  const res = await env.DB.prepare(
    "SELECT * FROM alerts WHERE id = ?1 AND tg_id = ?2"
  )
    .bind(id, tgId)
    .first<Record<string, unknown>>();
  return res ? normalizeRow(res) : null;
}

/** حذف هشدارهای قدیمیِ فایرشده/کنسل‌شده (تمیزکاری) */
export async function pruneOldAlerts(env: Env, days = 7) {
  await env.DB.prepare(
    "DELETE FROM alerts WHERE status IN ('fired','canceled') AND fired_at IS NOT NULL AND datetime(fired_at, '+' || ?2 || ' days') < datetime('now')"
  )
    .bind(days)
    .run();
}
