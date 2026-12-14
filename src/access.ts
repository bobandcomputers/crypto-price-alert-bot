import { lat } from "./parsers.ts";
import type { Env } from "./types.ts";

export function telegramId(value: string | undefined): number {
  const text = lat(String(value ?? "").trim());
  const id = Number(text);
  return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(id) ? id : 0;
}

export function ownerId(env: Env): number {
  return telegramId(env.TELEGRAM_OWNER_ID);
}

// Use the same owner-scoped grants for scheduled work, queued deliveries and private messages.
export function allowedSql(column: "tg_id" | "w.tg_id" | "chat_id", owner = "?1") {
  return `(${owner} > 0 AND (${column} = ${owner} OR ${column} IN
    (SELECT tg_id FROM bot_access WHERE owner_id = ${owner}${column === "chat_id" ? " AND granted_at <= created_at" : ""})))`;
}

export async function canUse(env: Env, id: number): Promise<boolean> {
  const owner = ownerId(env);
  if (!owner || !Number.isSafeInteger(id) || id <= 0) return false;
  if (owner === id) return true;
  return !!await env.DB.prepare("SELECT 1 FROM bot_access WHERE owner_id = ?1 AND tg_id = ?2")
    .bind(owner, id).first();
}

export async function setAccess(env: Env, actor: number, id: number, grant: boolean) {
  if (!actor || actor !== ownerId(env) || !Number.isSafeInteger(id) || id <= 0 || id === actor) {
    throw new Error("invalid access change");
  }
  const now = Date.now();
  if (grant) {
    await env.DB.prepare("INSERT OR IGNORE INTO bot_access(owner_id,tg_id,granted_at) VALUES (?1,?2,?3)")
      .bind(actor, id, now).run();
  } else {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM bot_access WHERE owner_id=?1 AND tg_id=?2").bind(actor, id),
      env.DB.prepare("UPDATE scout_state SET enabled=0,updated_at=?2 WHERE tg_id=?1").bind(id, now),
      env.DB.prepare("UPDATE trade_ideas SET status='expired',updated_at=?2 WHERE tg_id=?1 AND status IN ('active','entered','t1_hit')").bind(id, now),
      env.DB.prepare("UPDATE alerts SET status='paused' WHERE tg_id=?1 AND status='active'").bind(id),
    ]);
  }
}
