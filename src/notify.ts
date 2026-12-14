/**
 * کنترلِ هشدارها — کلیدِ روشن/خاموشِ هر نوعِ پیام برای هر کاربر.
 * معنای خاموشی: «پیامِ آن نوع نمی‌آید» —
 *  • هشدارهای دستیِ خاموش‌شده اصلاً فایر نمی‌گیرند (فعال می‌مانند؛ با روشن‌شدن دوباره از همان لحظه کار می‌کنند)
 *  • رصدِ خودکارِ کانسولیدیشن و فازبندیِ حجمی ادامه می‌یابد (وضعیت ثبت می‌شود) ولی پیام فرستاده نمی‌شود
 * میراث: کاربرانی که قبلاً «کانسولیدیشن خودکار» را از تنظیمات خاموش کرده بودند،
 * در نخستین ساختِ prefs زیرکلیدهای خودکارشان هم خامون seed می‌شود.
 */
import type { Env } from "./types.ts";
import { getSettings } from "./db.ts";

let schemaReady: Promise<void> | null = null;

function schemaOnce(env: Env): Promise<void> {
  schemaReady ??= (async () => {
    await env.DB.batch([
      env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS notify_prefs (
          tg_id INTEGER PRIMARY KEY,
          price INTEGER NOT NULL DEFAULT 1,
          cons INTEGER NOT NULL DEFAULT 1,
          ma_cross INTEGER NOT NULL DEFAULT 1,
          ma_touch INTEGER NOT NULL DEFAULT 1,
          ma_vol INTEGER NOT NULL DEFAULT 1,
          cons_enter INTEGER NOT NULL DEFAULT 1,
          cons_break INTEGER NOT NULL DEFAULT 1,
          wy_accum INTEGER NOT NULL DEFAULT 1,
          wy_dist INTEGER NOT NULL DEFAULT 1,
          pattern INTEGER NOT NULL DEFAULT 1,
          updated_at INTEGER NOT NULL
        )`
      ),
    ]);
    // مهاجرتِ ستون‌های فازبندیِ حجمی و الگوها — برای دیتابیس‌هایی که جدولشان پیشتر ساخته شده
    const hasWy = await env.DB.prepare(
      "SELECT 1 AS ok FROM pragma_table_info('notify_prefs') WHERE name = 'wy_accum'"
    )
      .first<{ ok: number }>();
    if (!hasWy) {
      await env.DB.batch([
        env.DB.prepare("ALTER TABLE notify_prefs ADD COLUMN wy_accum INTEGER NOT NULL DEFAULT 1"),
        env.DB.prepare("ALTER TABLE notify_prefs ADD COLUMN wy_dist INTEGER NOT NULL DEFAULT 1"),
      ]);
    }
    const hasPt = await env.DB.prepare(
      "SELECT 1 AS ok FROM pragma_table_info('notify_prefs') WHERE name = 'pattern'"
    )
      .first<{ ok: number }>();
    if (!hasPt) {
      await env.DB.batch([
        env.DB.prepare("ALTER TABLE notify_prefs ADD COLUMN pattern INTEGER NOT NULL DEFAULT 1"),
      ]);
    }
  })().catch((e) => {
    console.error("notify schema failed:", e instanceof Error ? e.message : e);
    schemaReady = null;
  }) as Promise<void>;
  return schemaReady;
}

export interface NotifyPrefs {
  price: boolean;
  cons: boolean;
  maCross: boolean;
  maTouch: boolean;
  maVol: boolean;
  consEnter: boolean;
  consBreak: boolean;
  /** فازبندیِ حجمی سمتِ انباشت: برچسبِ انباشت + اسپرینگ + خروجِ پرحجم به بالا */
  wyAccum: boolean;
  /** فازبندیِ حجمی سمتِ توزیع: برچسبِ توزیع + آپ‌ثراست + خروجِ پرحجم به پایین */
  wyDist: boolean;
  /** الگوهای کندل — تشخیصِ الگو + امتیازِ زمینه */
  pattern: boolean;
}

export type NotifyKey = keyof NotifyPrefs;

const ALL_ON: NotifyPrefs = {
  price: true,
  cons: true,
  maCross: true,
  maTouch: true,
  maVol: true,
  consEnter: true,
  consBreak: true,
  wyAccum: true,
  wyDist: true,
  pattern: true,
};

export async function loadNotifyPrefs(env: Env, tgId: number): Promise<NotifyPrefs> {
  await schemaOnce(env);
  // خاموشیِ سراسریِ دورهٔ آزمایشِ سیگنال اوتومات — یک دروازه، همهٔ انواعِ قدیمی ساکت
  if (env.LEGACY_MUTED === "1") {
    return {
      price: false,
      cons: false,
      maCross: false,
      maTouch: false,
      maVol: false,
      consEnter: false,
      consBreak: false,
      wyAccum: false,
      wyDist: false,
      pattern: false,
    };
  }
  try {
    const r = await env.DB.prepare(
      "SELECT price, cons, ma_cross, ma_touch, ma_vol, cons_enter, cons_break, wy_accum, wy_dist, pattern FROM notify_prefs WHERE tg_id = ?1"
    )
      .bind(tgId)
      .first<{
        price: number;
        cons: number;
        ma_cross: number;
        ma_touch: number;
        ma_vol: number;
        cons_enter: number;
        cons_break: number;
        wy_accum: number;
        wy_dist: number;
        pattern: number;
      }>();
    if (r) {
      return {
        price: r.price === 1,
        cons: r.cons === 1,
        maCross: r.ma_cross === 1,
        maTouch: r.ma_touch === 1,
        maVol: r.ma_vol === 1,
        consEnter: r.cons_enter === 1,
        consBreak: r.cons_break === 1,
        wyAccum: r.wy_accum === 1,
        wyDist: r.wy_dist === 1,
        pattern: r.pattern === 1,
      };
    }
    // نخستین بار — میراثِ کلیدِ «کانسولیدیشن خودکار» در تنظیمات
    let consAuto = 1;
    try {
      consAuto = (await getSettings(env, tgId)).cons_auto ? 1 : 0;
    } catch {
      /* تنظیمات نخواند — پیش‌فرض روشن */
    }
    const seeded: NotifyPrefs = { ...ALL_ON, consEnter: consAuto === 1, consBreak: consAuto === 1 };
    await saveNotifyPrefs(env, tgId, seeded);
    return seeded;
  } catch (err) {
    console.error("notify prefs load failed:", err instanceof Error ? err.message : err);
    return { ...ALL_ON }; // خطا نباید هشدارها را بی‌صدا کند
  }
}

export async function saveNotifyPrefs(env: Env, tgId: number, p: NotifyPrefs): Promise<void> {
  await schemaOnce(env);
  try {
    await env.DB.prepare(
      "INSERT OR REPLACE INTO notify_prefs (tg_id, price, cons, ma_cross, ma_touch, ma_vol, cons_enter, cons_break, wy_accum, wy_dist, pattern, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"
    )
      .bind(
        tgId,
        p.price ? 1 : 0,
        p.cons ? 1 : 0,
        p.maCross ? 1 : 0,
        p.maTouch ? 1 : 0,
        p.maVol ? 1 : 0,
        p.consEnter ? 1 : 0,
        p.consBreak ? 1 : 0,
        p.wyAccum ? 1 : 0,
        p.wyDist ? 1 : 0,
        p.pattern ? 1 : 0,
        Date.now()
      )
      .run();
  } catch (err) {
    console.error("notify prefs save failed:", err instanceof Error ? err.message : err);
  }
}

/** دروازهٔ scan — آیا این نوعِ هشدار برای این کاربر باز است؟ */
export function typeAllows(p: NotifyPrefs, type: string, mode?: string): boolean {
  if (type === "price") return p.price;
  if (type === "consolidation") return p.cons;
  if (type === "ma") {
    if (mode === "touch") return p.maTouch;
    if (mode === "cross_volume") return p.maVol;
    return p.maCross;
  }
  return true;
}
