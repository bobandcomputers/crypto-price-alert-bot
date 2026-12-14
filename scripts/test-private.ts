import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Bot } from "grammy";
import { canUse, setAccess } from "../src/access.ts";
import { registerPrivate } from "../src/private.ts";
import { makeSender } from "../src/alerts/dispatch.ts";
import { activeAlertsAll, allWatchlistSymbols, claimAlertFire, createAlert, watchlistAdd } from "../src/db.ts";
import { allWatchSymbols, enqueueEvent, pendingEvents, watchlistSubscribers } from "../src/sr/state.ts";
import { enqueueWyEvent, pendingWyEvents } from "../src/wy/state.ts";
import { enqueuePtEvent, pendingPtEvents } from "../src/patterns/state.ts";
import type { Env } from "../src/types.ts";
import { database } from "./fixture-db.ts";

function telegram(t: TestContext) {
  const { DB, sql } = database(t);
  const env = { DB, TELEGRAM_OWNER_ID: "10" } as Env;
  const bot = new Bot("fixture");
  const seen: number[] = [];
  const sent: { text?: string; reply_markup?: { keyboard: { request_users?: { request_id: number } }[][] } }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    if (method === "getMe") return { ok: true, result: { id: 101, first_name: "Test", username: "fixture_bot", is_bot: true } } as never;
    sent.push(payload as typeof sent[number]);
    return { ok: true, result: true } as never;
  });
  registerPrivate(bot, env);
  bot.use(ctx => { seen.push(ctx.from!.id); });
  let n = 0;
  async function update(id: number, value: string | { request_id: number; users: { user_id: number }[] }, chat = id) {
    if (!bot.isInited()) await bot.init();
    const from = { id, is_bot: false, first_name: "Test" };
    const message = { message_id: ++n, date: 0, from, chat: { id: chat, type: chat < 0 ? "group" : "private" } };
    const action = typeof value === "string" ? { text: value, entities: value.startsWith("/") ?
      [{ type: "bot_command", offset: 0, length: value.split(" ")[0].length }] : [] } : { users_shared: value };
    const data = value === "callback" ? { callback_query: { id: String(n), from, message, data: "hub:scout", chat_instance: "test" } } :
      { message: { ...message, ...action } };
    await bot.handleUpdate({ update_id: n, ...data } as never);
  }
  return { env, sql, seen, sent, update };
}

test("missing or malformed owner locks every command and callback except private setup", async t => {
  const { env, update, seen, sent, sql } = telegram(t);
  for (const owner of [undefined, "-10", "10.5", "1e1", "10,11", "9007199254740992"]) {
    env.TELEGRAM_OWNER_ID = owner;
    await update(10, "/allow 20");
    await update(10, "/aistatus");
    await update(10, "callback");
    await update(10, "/myid");
    assert.match(sent.at(-1)?.text ?? "", /\n10$/);
  }
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM bot_access").get()!.n, 0);
  assert.deepEqual(seen, []);
  assert.ok(sent.every(msg => !msg.text?.includes("Workers AI")));
});

test("owner picker grants and revokes private access, while users cannot delegate or see AI status", async t => {
  const { env, update, seen, sent } = telegram(t);
  await update(10, "/allow", -99);
  await update(10, "/myid", -99);
  await update(10, "/allow 20", 20);
  await update(20, "callback", -99);
  assert.equal(sent.length, 0);
  await update(10, "/allow");
  const grant = sent.at(-1)!.reply_markup!.keyboard[0][0].request_users!.request_id;
  await update(20, { request_id: grant, users: [{ user_id: 20 }] });
  await update(10, { request_id: 9999, users: [{ user_id: 20 }] });
  assert.equal(await canUse(env, 20), false);
  await update(10, { request_id: grant, users: [{ user_id: 20 }] });
  await update(20, "/start");
  await update(20, "callback");
  await update(20, "/allow 30");
  await update(20, { request_id: grant, users: [{ user_id: 30 }] });
  await update(20, "/aistatus");
  assert.doesNotMatch(sent.at(-1)!.text!, /Workers AI/);
  assert.equal(await canUse(env, 30), false);
  await update(10, "/allowed");
  assert.match(sent.at(-1)!.text!, /20/);
  await update(10, "/aistatus");
  assert.match(sent.at(-1)!.text!, /Workers AI/);
  await update(10, "/revoke");
  const revoke = sent.at(-1)!.reply_markup!.keyboard[0][0].request_users!.request_id;
  await update(10, { request_id: revoke, users: [{ user_id: 20 }] });
  await update(20, "/price BTC");
  await update(20, "callback");
  assert.deepEqual(seen, [20, 20]);
  assert.equal(await canUse(env, 20), false);
});

test("numeric grants support Persian digits and stay scoped to the granting owner", async t => {
  const { env, update } = telegram(t);
  await update(10, "/allow@fixture_bot ۲۰");
  await update(10, "/allow 20 30");
  await update(10, "/revoke 10");
  assert.equal(await canUse(env, 10), true);
  assert.equal(await canUse(env, 20), true);
  assert.equal(await canUse(env, 30), false);
  env.TELEGRAM_OWNER_ID = "40";
  assert.equal(await canUse(env, 20), false);
  await assert.rejects(setAccess(env, 10, 50, true));
  await update(40, "/allow 30");
  await update(40, "/revoke 30");
  assert.equal(await canUse(env, 30), false);
});

test("legacy subscriptions, atomic claims and all three delivery queues honor owner grants and re-grant dates", async t => {
  const { env } = telegram(t);
  let now = 100_000;
  t.mock.method(Date, "now", () => now);
  const alert = (id: number, chat = id) => createAlert(env, { tg_id: id, chat_id: chat, symbol: "BTC", type: "price",
    direction: "above", target: 100, target2: null, tf: "1h", params: {}, group_tag: null });
  const group = await alert(10, -99);
  const stranger = await alert(30);
  const owner = await alert(10);
  const guest = await alert(20);
  await setAccess(env, 10, 20, true);
  for (const id of [10, 20, 30]) {
    await watchlistAdd(env, id, id === 30 ? "SOL" : "BTC");
    for (const queue of [enqueueEvent, enqueueWyEvent, enqueuePtEvent]) await queue(env, "event", id, "message");
  }
  assert.deepEqual(await allWatchlistSymbols(env), ["BTC"]);
  assert.deepEqual(await allWatchSymbols(env), ["BTC"]);
  assert.deepEqual((await watchlistSubscribers(env, "BTC")).sort(), [10, 20]);
  assert.deepEqual((await activeAlertsAll(env)).map(a => a.id).sort(), [owner, guest]);
  assert.equal(await claimAlertFire(env, group), false);
  assert.equal(await claimAlertFire(env, stranger), false);
  const queues = [pendingEvents, pendingWyEvents, pendingPtEvents];
  for (const queue of queues) assert.deepEqual((await queue(env)).map(e => e.chatId).sort(), [10, 20]);
  now++;
  await setAccess(env, 10, 20, false);
  assert.equal(await claimAlertFire(env, guest), false);
  assert.equal(await claimAlertFire(env, owner), true);
  for (const queue of queues) assert.deepEqual((await queue(env)).map(e => e.chatId), [10]);
  now++;
  await setAccess(env, 10, 20, true);
  for (const queue of queues) assert.deepEqual((await queue(env)).map(e => e.chatId), [10]);
});

test("a revocation between a rich message and its retry blocks both text and chart delivery", async t => {
  const { env } = telegram(t);
  const calls: string[] = [];
  const send = makeSender({
    raw: { sendRichMessage: async () => {
      calls.push("rich");
      await setAccess(env, 10, 20, false);
      throw new Error("rich failed");
    } },
    sendMessage: async () => { calls.push("plain"); },
    sendPhoto: async () => { calls.push("photo"); },
  } as unknown as Parameters<typeof makeSender>[0], env);
  const chart = { png: new Uint8Array(8), filename: "fixture.png" };
  for (const media of [undefined, chart]) {
    await setAccess(env, 10, 20, true);
    await assert.rejects(send(20, "message", undefined, media), /rich failed/);
    await assert.rejects(send(20, "message"), /access revoked/);
  }
  assert.deepEqual(calls, ["rich", "rich"]);
  await send(10, "message", undefined, chart);
  assert.equal(calls.at(-1), "photo");
});
