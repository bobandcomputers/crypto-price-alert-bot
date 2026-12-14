import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { database } from "./fixture-db.ts";
import { setAccess } from "../src/access.ts";
import { aiStatus } from "../src/ai/status.ts";
import { runScoutTick } from "../src/ai/engine.ts";
import { history, memory } from "../src/ai/journal.ts";
import { FIVE, MINUTE, QUARTER } from "../src/ai/market.ts";
import { cardMessage, followMessage, scoutSummary } from "../src/ai/messages.ts";
import { IDEA_TTL, riskReward, type Scenario } from "../src/ai/rules.ts";
import { cacheCooldown, liveIdeasAll, scoutSetEnabled, scoutSymbolAdd, scoutSymbolRemove } from "../src/db.ts";
import { makeSender } from "../src/alerts/dispatch.ts";
import type { Env } from "../src/types.ts";

const start = Date.UTC(2026, 10, 10, 10);
const plan: Scenario = {
  direction: "long", setup: "pullback_structure", minutes: 5,
  trigger: 101, stop: 99, t1: 107, t2: 110, reason: "برگشت از حمایت و رشد حجم خرید",
};
const view = { summary: "حمایت حفظ شد. مقاومت بعدی ۱۰۷ است.", scenarios: [plan] };
const flat = { summary: "سطح قبلی از دست رفت. فعلاً صبر کن.", scenarios: [] };

type Candle = { close: number; high?: number; low?: number; volume?: number; buyFraction?: number };
const periods: Record<string, number> = { "1m": MINUTE, "5m": FIVE, "1H": 60 * MINUTE, "1Dutc": 1440 * MINUTE };

async function replay(t: TestContext, ids = [1]) {
  const { sql, DB } = database(t);
  let now = start - MINUTE;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "setTimeout", (run: () => void, delay: number) => {
    now += delay;
    run();
  });
  const candles = new Map<number, Candle>();
  const messages: { id: number; body: string }[] = [];
  const contexts: {
    market: { m15: { ohlcv: number[][] }; cvd_change_90m: number | null };
    previous_review: { summary: string } | null;
    monitor: string[];
    follow_ups: string[];
  }[] = [];
  const calls: string[] = [];
  const state = {
    result: view as unknown, ask: 101.3, bid: 101.2, quoteAge: 0, failedChat: 0, down: false,
    unconfirmed: false, tapeLag: false, modelDown: false, fallbackDown: false, fallbackCalls: 0,
    bearish: false, rateLimited: false, staleHistory: false, apiDown: false,
    cronDelay: 5_000, intercept: (_url: URL): Response | undefined => undefined,
  };
  const answer = () => ({ choices: [{ message: { content: JSON.stringify(state.result) } }] });
  const env = {
    DB, TELEGRAM_OWNER_ID: "1", NUMES_API_KEY: "fixture", AI: { async run() {
      state.fallbackCalls++;
      if (state.fallbackDown) throw new Error("timeout");
      return answer();
    } },
  } as unknown as Env;
  for (const id of ids) {
    if (id !== 1) await setAccess(env, 1, id, true);
    await scoutSetEnabled(env, id, true);
    await scoutSymbolAdd(env, id, "BTC");
  }
  const candle = (end: number): Candle => candles.get((end - start) / MINUTE) ?? { close: 100 };
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const params = url.searchParams;
    const bar = params.get("bar") ?? "";
    calls.push(bar || url.pathname.split("/").at(-1)!);
    const error = state.intercept(url);
    if (error) return error;
    if (url.hostname === "api.numes.ai") {
      const body = JSON.parse(String(init.body));
      contexts.push(JSON.parse(body.messages[1].content));
      if (state.modelDown) throw new Error("timeout");
      return Response.json(answer());
    }
    assert.ok(["openapi.okx.com", "www.okx.com"].includes(url.hostname));
    assert.equal(params.get("instId"), "BTC-USDT-SWAP");
    if (state.apiDown && url.hostname === "openapi.okx.com") return new Response(null, { status: 503 });
    if (state.down) return new Response(null, { status: 503 });
    const ok = (data: unknown[]) => Response.json({ code: "0", data });
    if (url.pathname.endsWith("/ticker")) {
      return ok([{ ts: String(now - state.quoteAge), askPx: String(state.ask), bidPx: String(state.bid) }]);
    }
    const count = Number(params.get("limit"));
    if (url.pathname.endsWith("/taker-volume-contract")) {
      return ok(Array.from({ length: count }, (_, i) => {
        const open = Math.floor(now / FIVE) * FIVE - i * FIVE;
        const k = candle(open + FIVE);
        const volume = (k.volume ?? 100) * (state.tapeLag && i === 1 ? 0.4 : 1);
        const buys = volume * (k.buyFraction ?? (state.bearish ? 0.3 : 0.7));
        return [open, volume - buys, buys].map(String);
      }));
    }
    const historical = url.pathname.endsWith("/history-candles");
    if (!historical) {
      assert.equal(url.pathname, "/api/v5/market/candles");
      if (state.rateLimited) return new Response(null, { status: 429 });
    }
    const step = periods[bar];
    return ok(Array.from({ length: count }, (_, i) => {
      const open = historical ? Number(params.get("after")) - (i + 1 + Number(state.staleHistory)) * step :
        Math.floor(now / step) * step - i * step;
      const trend = state.bearish ? -1 : 1;
      const k: Candle = bar === "1H" ? { close: 100 - i * trend * 0.05 } :
        bar === "1Dutc" ? { close: 100 - 10 * trend } : candle(open + step);
      const closed = historical || (i > 0 && !(state.unconfirmed && bar === "5m" && i === 1));
      return [open, k.close, k.high ?? k.close + 1, k.low ?? k.close - 1, k.close,
        closed ? k.volume ?? 100 : 0, 0, 0, closed ? 1 : 0].map(String);
    }));
  });
  const send = async (id: number, body: string) => {
    if (state.failedChat === id) throw new Error("Telegram unavailable");
    messages.push({ id, body });
  };
  async function tick(minute: number, copies = 1) {
    const scheduled = start + minute * MINUTE;
    now = scheduled + state.cronDelay;
    await Promise.all(Array.from({ length: copies }, () => runScoutTick(env, scheduled, send)));
  }
  const rows = () => history(env, "BTC", now);
  const latest = async (kind: "check" | "review" = "check") => (await rows()).find(r => r.kind === kind);
  const statuses = () => sql.prepare("SELECT status FROM trade_ideas ORDER BY id").all().map(r => r.status);
  return { tick, sql, env, messages, contexts, candles, state, calls, rows, latest, statuses,
    advance: (ms: number) => { now += ms; } };
}

const crossing = { close: 101.2, volume: 200 };

test("revocation during tracking retires only the removed user's card and prevents further delivery", async t => {
  const r = await replay(t, [1, 2]);
  await r.tick(0);
  r.candles.set(5, crossing);
  await r.tick(5);
  await setAccess(r.env, 1, 2, false);
  r.candles.set(10, { close: 107.2 });
  await r.tick(10);
  assert.deepEqual(r.messages.map(m => m.id), [1, 2, 1]);
  assert.deepEqual(r.statuses(), ["t1_hit", "expired"]);
});

test("an existing subscription alone cannot trigger market or model requests", async t => {
  const r = await replay(t);
  r.env.TELEGRAM_OWNER_ID = "99";
  await r.tick(0);
  assert.equal(r.calls.length, 0);
  assert.equal(r.state.fallbackCalls, 0);
  await setAccess(r.env, 99, 1, true);
  await r.tick(1);
  assert.equal(r.calls.length, 0);
  await r.tick(15);
  assert.equal(r.contexts.length, 1);
});

test("the next provider sees the earlier review and the same monitor history, and an empty review retires the plan", async t => {
  const r = await replay(t);
  r.env.AI_PROVIDERS = [
    { name: "A", baseURL: "https://a.invalid/v1", models: ["arbitrary/a"], apiKeySecret: "A_API_KEY" },
    { name: "B", baseURL: "https://api.numes.ai/api/v1", models: ["arbitrary/b"], apiKeySecret: "NUMES_API_KEY" },
  ];
  r.env.A_API_KEY = "fixture";
  let first = true;
  r.state.intercept = url => {
    if (url.hostname !== "a.invalid") return;
    if (!first) return new Response(null, { status: 429, headers: { "Retry-After": "1800" } });
    first = false;
    return Response.json({ choices: [{ message: { content: JSON.stringify(view) } }] });
  };
  await r.tick(0);
  await r.tick(5);
  r.state.result = flat;
  await r.tick(15);
  assert.equal(r.contexts[0].previous_review?.summary, view.summary);
  assert.deepEqual(r.contexts[0].monitor, ["waiting", "waiting"]);
  assert.equal((await r.latest("review"))?.outcome, "no_setup");
  assert.equal(r.state.fallbackCalls, 0);
  assert.match((await aiStatus(r.env)).join("\n"), /۲ تحلیل موفق، ۱ مورد/);
  r.candles.set(20, crossing);
  await r.tick(20);
  assert.equal(r.messages.length, 0);
});

test("small price increments remain distinct on the plan, entry card and breakeven notice", async t => {
  const r = await replay(t);
  const doge = { ...plan, trigger: 0.07502, stop: 0.07496, t1: 0.0752, t2: 0.07537 };
  const entry = 0.07503;
  const expires = start + IDEA_TTL;
  const analysis = { ...view, scenarios: [doge], rejected: [] };
  r.sql.prepare("INSERT INTO scout_journal VALUES ('DOGE','review',?,?,'armed','',?)")
    .run(start - QUARTER, start - QUARTER, JSON.stringify(analysis));
  const summary = await scoutSummary(r.env, ["DOGE"]);
  assert.match(summary, /۰٫۰۷۵۰۲/);
  assert.match(summary, /۰٫۰۷۴۹۶/);
  const card = cardMessage("DOGE", { plan: doge, close: entry, atr: 0.00026 }, entry, 2.42857, start, expires);
  for (const price of ["۰٫۰۷۵۰۲", "۰٫۰۷۵۰۳", "۰٫۰۷۴۹۶", "۰٫۰۷۵۲", "۰٫۰۷۵۳۷"]) assert.ok(card.includes(price));
  const follow = followMessage({ ...doge, entry, expires_at: expires, symbol: "DOGE", status: "entered", id: 1,
    tg_id: 1, rr: 2.42857, created_at: start, updated_at: start }, "t1_hit", doge.t1, start + FIVE);
  assert.match(follow, /۰٫۰۷۵۰۳/);
});

test("one review per coin and one confirmed card per subscriber under concurrent ticks", async t => {
  const r = await replay(t, [1, 2]);
  await r.tick(0, 3);
  await r.tick(1);
  assert.equal((await r.latest("review"))?.outcome, "armed");
  assert.equal(r.contexts.length, 1);
  assert.equal(r.contexts[0].previous_review, null);
  assert.equal(r.contexts[0].market.m15.ohlcv.at(-1)![4], 300);
  assert.equal(r.calls.filter(c => c === "5m").length, 1);
  assert.equal(r.messages.length, 0);
  r.candles.set(5, { close: 100, high: 103, low: 98 });
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "waiting");
  r.candles.set(10, crossing);
  await r.tick(10, 3);
  await r.tick(11);
  assert.equal((await r.latest())?.outcome, "sent");
  assert.deepEqual(r.messages.map(m => m.id).sort(), [1, 2]);
  assert.match(r.messages[0].body, /۱۰۱٫۳/);
  assert.match(r.messages[0].body, /۲.۴۸R/);
  assert.equal(r.calls.filter(c => c === "ticker").length, 1);
  assert.deepEqual(r.statuses(), ["entered", "entered"]);
  r.candles.set(15, { close: 107.3 });
  await r.tick(15, 2);
  assert.deepEqual(r.statuses(), ["t1_hit", "t1_hit"]);
  assert.equal(r.messages.length, 4);
  assert.match(r.messages[2].body, /نصف/);
  assert.deepEqual(r.contexts[1].follow_ups, ["t1_hit"]);
  await scoutSetEnabled(r.env, 1, false);
  await scoutSymbolRemove(r.env, 2, "BTC");
  r.candles.set(20, { close: 101.3 });
  await r.tick(20);
  assert.deepEqual(r.statuses(), ["breakeven", "breakeven"]);
  assert.equal(r.messages.length, 6);
  assert.equal((await liveIdeasAll(r.env)).length, 0);
});

test("quarter-hour confirms the earlier 15m plan before replacement and supplies monitor history", async t => {
  const r = await replay(t);
  r.state.result = { ...view, scenarios: [{ ...plan, minutes: 15 }] };
  await r.tick(0);
  r.candles.set(5, crossing);
  await r.tick(5);
  await r.tick(10);
  assert.equal(r.messages.length, 0);
  r.candles.set(15, crossing);
  r.state.result = flat;
  await r.tick(15);
  assert.equal(r.messages.length, 1);
  assert.equal(r.contexts[1].previous_review?.summary, view.summary);
  assert.deepEqual(r.contexts[1].monitor, ["waiting", "waiting", "sent"]);
  assert.equal((await r.latest("review"))?.outcome, "no_setup");
  assert.deepEqual(memory(await r.rows())?.analysis.scenarios, []);
  r.candles.set(20, { close: 107 });
  r.candles.set(25, { close: 110 });
  await r.tick(25);
  assert.deepEqual(r.statuses(), ["t2_hit"]);
  assert.equal(r.messages.length, 3);
});

test("revised levels replace old levels and a successful empty list cancels the plan", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.state.result = { ...view, scenarios: [{ ...plan, trigger: 101.6, t1: 108 }] };
  await r.tick(15);
  assert.equal(memory(await r.rows())?.analysis.scenarios[0].trigger, 101.6);
  r.candles.set(20, crossing);
  await r.tick(20);
  assert.equal((await r.latest())?.outcome, "waiting");
  r.state.result = flat;
  await r.tick(30);
  r.candles.set(35, { close: 101.7, volume: 200 });
  await r.tick(35);
  assert.equal((await r.latest())?.bar_at, start + 2 * QUARTER);
  assert.equal(r.messages.length, 0);
  assert.match(await scoutSummary(r.env, ["BTC"]), /فعلاً موقعیتی/);
});

test("a timeout keeps a valid plan only through its original lifetime", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.state.modelDown = r.state.fallbackDown = true;
  await r.tick(15);
  assert.equal((await r.latest("review"))?.outcome, "model_error");
  assert.equal(memory(await r.rows())?.reviewedAt, start);
  assert.match(await scoutSummary(r.env, ["BTC"]), /تحلیل مدل انجام نشد/);
  await r.tick(20);
  assert.equal((await r.latest())?.outcome, "waiting");
  r.candles.set(30, crossing);
  await r.tick(30);
  assert.equal((await r.latest())?.outcome, "expired");
  assert.equal(r.messages.length, 0);
});

test("failed providers use the fallback within its UTC limit, never turning errors into no_setup", async t => {
  const r = await replay(t);
  r.state.modelDown = true;
  r.sql.prepare("INSERT INTO scout_ai_usage VALUES (?,143)").run(Math.floor(start / 86_400_000));
  await r.tick(0, 2);
  assert.equal((await r.latest("review"))?.outcome, "armed");
  assert.match((await r.latest("review"))!.detail, /@cf\/google/);
  await r.tick(15);
  assert.equal(r.state.fallbackCalls, 1);
  assert.match((await r.latest("review"))!.detail, /daily fallback limit/);
  r.candles.set(20, crossing);
  await r.tick(20);
  assert.equal(r.messages.length, 1);
});

test("an unpublished close and incomplete tape are retried using the original candle", async t => {
  const r = await replay(t);
  r.state.unconfirmed = true;
  await r.tick(0);
  assert.equal((await r.latest("review"))?.outcome, "data_error");
  assert.equal(r.contexts.length, 0);
  r.state.unconfirmed = false;
  await r.tick(1);
  assert.equal((await r.latest("review"))?.outcome, "armed");
  r.candles.set(5, crossing);
  r.state.tapeLag = true;
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "missing_flow");
  assert.equal(r.messages.length, 0);
  r.state.tapeLag = false;
  await r.tick(6);
  assert.equal((await r.latest())?.outcome, "sent");
  assert.equal(r.messages.length, 1);
});

test("the analyst waits for the final taker totals at a quarter-hour close", async t => {
  const r = await replay(t);
  r.state.tapeLag = true;
  await r.tick(0);
  assert.equal((await r.latest("review"))?.outcome, "missing_flow");
  assert.equal(r.contexts.length, 0);
  r.state.tapeLag = false;
  await r.tick(1, 2);
  assert.equal(r.contexts.length, 1);
  assert.equal(r.contexts[0].market.cvd_change_90m, 720);
  assert.equal((await r.latest("review"))?.bar_at, start);
  await r.tick(15);
  assert.equal(JSON.parse((await r.latest("review"))!.detail).previous_at, start);
});

test("a tape retry can complete a review when OKX then limits both candle feeds", async t => {
  const r = await replay(t);
  r.state.cronDelay = 43_000;
  r.state.tapeLag = true;
  await r.tick(0);
  assert.equal((await r.latest("review"))?.outcome, "missing_flow");
  r.state.tapeLag = false;
  r.state.intercept = url => {
    if (url.searchParams.get("bar") === "5m") return new Response(null, { status: 429 });
  };
  await r.tick(1, 2);
  const row = (await r.latest("review"))!;
  assert.equal(row.outcome, "armed");
  assert.equal(JSON.parse(row.detail).feed.candles_cached, true);
  assert.equal(r.contexts.length, 1);
  assert.equal(r.contexts[0].market.cvd_change_90m, 720);
  assert.equal(r.calls.filter(c => c === "5m").length, 1);
  assert.equal(r.calls.filter(c => c === "taker-volume-contract").length, 2);
  r.candles.set(5, crossing);
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "data_error");
  assert.equal(r.messages.length, 0);
});

test("a retry refreshes incomplete tape before quoting and the next close needs new candles", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  r.state.tapeLag = true;
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "missing_flow");
  r.state.tapeLag = false;
  r.state.intercept = url => {
    if (url.searchParams.get("bar") === "5m") return new Response(null, { status: 429 });
  };
  await r.tick(6);
  assert.equal((await r.latest())?.outcome, "sent");
  assert.equal(r.messages.length, 1);
  assert.equal(r.calls.filter(c => c === "ticker").length, 1);
  assert.equal(r.calls.filter(c => c === "5m").length, 2);
  r.state.cronDelay = 1_000;
  r.candles.set(10, { close: 108 });
  await r.tick(10);
  assert.equal((await r.latest())?.outcome, "data_error");
  assert.equal(r.messages.length, 1);
  r.state.intercept = () => undefined;
  await r.tick(11);
  assert.deepEqual(r.statuses(), ["t1_hit"]);
});

for (const header of ["seconds", "date", "missing"]) {
  test(`a short OKX limit with ${header} Retry-After recovers on the same tick`, async t => {
    const r = await replay(t);
    await r.tick(0);
    r.candles.set(5, crossing);
    r.state.cronDelay = 43_000;
    const end = start + FIVE;
    const retryAt = end + r.state.cronDelay + (header === "missing" ? 4_000 : 6_000);
    const requests: number[] = [];
    r.state.intercept = url => {
      if (url.searchParams.get("bar") !== "5m") return;
      requests.push(Date.now());
      if (Date.now() < retryAt) return new Response(null, { status: 429,
        headers: header === "missing" ? {} : { "Retry-After": header === "date" ? new Date(retryAt).toUTCString() : "6" } });
    };
    await r.tick(5, 2);
    assert.equal((await r.latest())?.outcome, "sent");
    assert.equal(requests.length, 2);
    assert.ok(requests[1] >= retryAt && requests[1] < end + MINUTE);
    assert.equal(r.messages.length, 1);
  });
}

test("the second cron can confirm a 15m plan before a slow replacement review finishes", async t => {
  const r = await replay(t);
  r.state.result = { ...view, scenarios: [{ ...plan, minutes: 15 }] };
  await r.tick(0);
  r.candles.set(15, crossing);
  r.state.cronDelay = 43_000;
  r.state.result = flat;
  const end = start + QUARTER;
  r.state.intercept = url => {
    if (url.searchParams.get("bar") === "5m" && Date.now() < end + 107_000) {
      return new Response(null, { status: 429, headers: { "Retry-After": "4" } });
    }
    if (url.hostname === "api.numes.ai") {
      r.advance(10_000);
      return new Response(null, { status: 503 });
    }
  };
  await r.tick(15);
  assert.equal((await r.latest())?.outcome, "data_error");
  assert.equal(r.messages.length, 0);
  await r.tick(16, 2);
  const check = (await r.latest())!;
  const review = (await r.latest("review"))!;
  assert.equal(check.outcome, "sent");
  assert.equal(check.recorded_at - end, 107_000);
  assert.equal(review.recorded_at - end, 127_000);
  assert.equal(review.outcome, "no_setup");
  assert.deepEqual(JSON.parse(review.detail).monitor, ["sent"]);
  assert.equal(r.messages.length, 1);
});

test("an armed check can recover between cron ticks after both OKX candle feeds rate limit", async t => {
  const r = await replay(t);
  await r.tick(0);
  const end = start + FIVE;
  r.candles.set(5, crossing);
  r.state.cronDelay = 43_000;
  const requests: number[] = [];
  r.state.intercept = url => {
    if (url.searchParams.get("bar") !== "5m") return;
    const elapsed = Date.now() - end;
    requests.push(elapsed);
    if (elapsed === 43_000) return new Response(null, { status: 429, headers: { "Retry-After": "5" } });
    if (elapsed < 54_000 || elapsed > 100_000) {
      return Response.json({ code: "50011" }, { headers: { "Retry-After": "6" } });
    }
  };
  await r.tick(5, 2);
  await r.tick(6);
  assert.deepEqual(requests, [43_000, 48_000, 54_000]);
  assert.equal((await r.latest())?.recorded_at, end + 54_000);
  assert.equal(r.messages.length, 1);
});

test("a 15m confirmation can refresh just the last incomplete taker interval before the deadline", async t => {
  const r = await replay(t);
  r.state.result = { ...view, scenarios: [{ ...plan, minutes: 15 }] };
  await r.tick(0);
  r.candles.set(15, crossing);
  r.state.result = flat;
  r.state.cronDelay = 43_000;
  const end = start + QUARTER;
  r.calls.length = 0;
  r.state.intercept = url => {
    if (url.pathname.endsWith("taker-volume-contract")) r.state.tapeLag = Date.now() < end + 108_000;
    return undefined;
  };
  await r.tick(16, 2);
  assert.equal((await r.latest())?.outcome, "sent");
  assert.equal(r.messages.length, 1);
  assert.equal(r.calls.filter(c => c === "5m").length, 1);
  assert.equal(r.calls.filter(c => c === "taker-volume-contract").length, 2);
  const review = JSON.parse((await r.latest("review"))!.detail);
  assert.equal(review.flow, true);
  assert.ok(review.feed.tape_wait_ms >= 5_000);
  assert.deepEqual(review.monitor, ["sent"]);
});

test("neither a long cooldown nor an expiring entry allows a third candle request", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  r.state.cronDelay = 43_000;
  let wait = "45";
  r.state.intercept = url => {
    if (url.searchParams.get("bar") !== "5m") return;
    return new Response(null, { status: 429, headers: { "Retry-After": url.hostname === "openapi.okx.com" ? "7" : wait } });
  };
  r.calls.length = 0;
  await r.tick(5);
  assert.equal(r.calls.filter(c => c === "5m").length, 2);
  wait = "10";
  await r.tick(6);
  assert.equal(r.calls.filter(c => c === "5m").length, 4);
  assert.equal(r.messages.length, 0);
});

test("a last-minute tape recovery cannot deliver a card after two minutes", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  r.state.cronDelay = 43_000;
  let attempts = 0;
  r.state.intercept = url => {
    if (!url.pathname.endsWith("taker-volume-contract")) return;
    r.state.tapeLag = ++attempts === 1;
    if (!r.state.tapeLag) r.advance(13_000);
    return undefined;
  };
  await r.tick(6);
  assert.equal((await r.latest())?.outcome, "late");
  assert.equal(attempts, 2);
  assert.equal(r.messages.length, 0);
  assert.equal(r.calls.includes("ticker"), false);
});

test("a second symbol's longer cooldown also blocks an in-flight entry retry", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  const end = start + FIVE;
  const key = "okx:retry:market/candles";
  const requests: number[] = [];
  r.state.intercept = url => {
    if (url.searchParams.get("bar") !== "5m") return;
    requests.push(Date.now() - end);
    if (requests.length === 2) {
      // Another symbol was rate limited while this fallback was in flight.
      r.sql.prepare("INSERT INTO cache VALUES (?, ?, ?)").run(`mk:${key}`, String(end + 100_000), end + 100_000);
    }
    return new Response(null, { status: 429, headers: { "Retry-After": "5" } });
  };
  await r.tick(5);
  await cacheCooldown(r.env, key, end + 20_000);
  await r.tick(6);
  assert.deepEqual(requests, [5_000, 10_000]);
  assert.match((await r.latest())!.detail, /rate limited until/);
  assert.equal(r.messages.length, 0);
});

test("a long Retry-After defers the fallback and the missed entry stays closed", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  const end = start + FIVE;
  r.state.intercept = url => {
    if (url.hostname === "openapi.okx.com" && url.searchParams.get("bar") === "5m" && Date.now() < end + 125_000) {
      return new Response(null, { status: 429, headers: { "Retry-After": "120" } });
    }
  };
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "data_error");
  assert.ok(Date.now() < end + MINUTE);
  await r.tick(6);
  assert.equal(r.calls.filter(c => c === "5m").length, 2);
  await r.tick(7);
  assert.equal((await r.latest())?.outcome, "late");
  assert.deepEqual(r.messages, []);
});

test("a database claim finishing beyond two minutes cannot send a card or occupy a slot", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  r.state.cronDelay = 57_000;
  r.sql.function("slow_write", () => { r.advance(4_000); return 1; });
  r.sql.exec("CREATE TRIGGER delay_claim AFTER INSERT ON trade_ideas BEGIN SELECT slow_write(); END");
  await r.tick(6);
  assert.equal((await r.latest())?.outcome, "late");
  assert.deepEqual(r.messages, []);
  assert.deepEqual(await liveIdeasAll(r.env), []);
});

test("Telegram cannot start a plain-text retry after the entry deadline", async t => {
  const r = await replay(t, [1, 2, 3]);
  const plain: number[] = [];
  const send = makeSender({
    raw: { sendRichMessage: async () => { r.advance(3_000); throw new Error("failed"); } },
    sendMessage: async (id: number) => { plain.push(id); },
  } as unknown as Parameters<typeof makeSender>[0], r.env);
  await assert.rejects(send(1, "test", Date.now() + 2_000));
  await send(2, "test", Date.now() + 5_000);
  await send(3, "test");
  assert.deepEqual(plain, [2, 3]);
});

test("a rate-limited review and confirmation use the same OKX contract and exact candle cutoff", async t => {
  const r = await replay(t);
  r.state.rateLimited = true;
  await r.tick(1);
  assert.equal((await r.latest("review"))?.outcome, "armed");
  const feed = JSON.parse((await r.latest("review"))!.detail).feed;
  assert.equal(feed.candles, "www.okx.com");
  assert.equal(feed.tape, "openapi.okx.com");
  assert.ok(feed.candle_wait_ms >= 4_000 && feed.candle_wait_ms < 6_000);
  assert.equal(r.contexts.length, 1);
  r.candles.set(5, crossing);
  await r.tick(6);
  assert.equal(r.messages.length, 1);
  assert.equal((await r.latest())?.outcome, "sent");
});

test("OKX production data is preferred and its outage still requires a fresh quote from the same contract", async t => {
  const r = await replay(t);
  await r.tick(0);
  assert.deepEqual(JSON.parse((await r.latest("review"))!.detail).feed, { candles: "openapi.okx.com", tape: "openapi.okx.com" });
  r.state.apiDown = true;
  r.state.quoteAge = MINUTE;
  r.candles.set(5, crossing);
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "data_error");
  assert.match((await r.latest())!.detail, /stale quote/);
  assert.equal(r.messages.length, 0);
  r.state.quoteAge = 0;
  await r.tick(6);
  assert.equal(r.messages.length, 1);
  r.state.result = flat;
  await r.tick(15);
  const saved = JSON.parse((await r.latest("review"))!.detail);
  assert.deepEqual(saved.feed, { candles: "www.okx.com", tape: "www.okx.com" });
  assert.equal(saved.previous_at, start);
  assert.equal(saved.flow, true);
});

test("a stale historical response cannot replace missing live candles", async t => {
  const r = await replay(t);
  r.state.rateLimited = r.state.staleHistory = true;
  await r.tick(0);
  assert.equal((await r.latest("review"))?.outcome, "data_error");
  assert.match((await r.latest("review"))!.detail, /missing 5m close/);
  assert.equal(r.contexts.length, 0);
});

test("closed higher timeframes are reused only until the next interval boundary", async t => {
  const r = await replay(t);
  r.state.result = flat;
  await r.tick(0);
  await r.tick(15);
  assert.equal(r.calls.filter(c => c === "1H").length, 1);
  assert.equal(r.calls.filter(c => c === "5m").length, 2);
  await r.tick(60);
  assert.equal(r.calls.filter(c => c === "1H").length, 2);
  assert.equal(r.calls.filter(c => c === "1Dutc").length, 1);
  await r.tick(14 * 60);
  assert.equal(r.calls.filter(c => c === "1Dutc").length, 2);
  assert.equal(r.contexts.length, 4);
});

test("a lost 15m tape cannot create a no-setup verdict or a retroactive entry", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.state.tapeLag = true;
  r.state.result = flat;
  r.candles.set(15, crossing);
  for (const minute of [15, 16, 17, 18, 19]) await r.tick(minute);
  assert.equal((await r.latest("review"))?.outcome, "missing_flow");
  assert.equal(r.contexts.length, 1);
  assert.equal(memory(await r.rows())?.reviewedAt, start);
  r.state.tapeLag = false;
  r.candles.set(20, crossing);
  await r.tick(20);
  assert.equal((await r.latest())?.outcome, "passed");
  assert.equal(r.messages.length, 0);
});

test("a previous close through the stop cancels the plan even if the cron missed that bar", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, { close: 98.9 });
  r.candles.set(10, crossing);
  await r.tick(10);
  assert.equal((await r.latest())?.outcome, "invalidated");
  assert.equal(r.messages.length, 0);
});

test("a canceled 15m plan stops polling, survives a failed review and is replaced only by a new analysis", async t => {
  const r = await replay(t);
  r.state.result = { ...view, scenarios: [{ ...plan, minutes: 15 }] };
  await r.tick(0);
  assert.match(await scoutSummary(r.env, ["BTC"]), /شرط ورود/);
  r.candles.set(5, { close: 98.9 });
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "invalidated");
  const before = r.calls.length;
  r.candles.set(10, crossing);
  await r.tick(10, 2);
  assert.equal(r.calls.length, before);
  r.state.down = true;
  await r.tick(15);
  const failed = await scoutSummary(r.env, ["BTC"]);
  assert.match(failed, /دادهٔ تازهٔ بازار/);
  assert.match(failed, /۱۰:۰۵ UTC · سناریو پیش از ورود لغو شد/);
  assert.doesNotMatch(failed, /در انتظار تأیید|شرط ورود/);
  r.state.down = false;
  r.state.result = view;
  await r.tick(16, 2);
  assert.deepEqual(r.contexts[1].monitor, ["invalidated"]);
  assert.equal(r.contexts[1].previous_review?.summary, view.summary);
  const fresh = await scoutSummary(r.env, ["BTC"]);
  assert.match(fresh, /در انتظار تأیید/);
  assert.doesNotMatch(fresh, /لغو شد/);
  r.candles.set(20, crossing);
  await r.tick(20);
  assert.equal(r.messages.length, 1);
  const sent = await scoutSummary(r.env, ["BTC"]);
  assert.match(sent, /شرط ورود تأیید شد/);
  assert.doesNotMatch(sent, /در انتظار تأیید|حد لغو/);
});

test("the panel remembers the first cancellation even with newer failed checks in the journal", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, { close: 98.9 });
  await r.tick(5);
  const canceled = await scoutSummary(r.env, ["BTC"]);
  assert.match(canceled, /۱۰:۰۵ UTC · سناریو پیش از ورود لغو شد/);
  assert.doesNotMatch(canceled, /در انتظار تأیید|شرط ورود/);
  r.advance(2 * FIVE);
  const insert = r.sql.prepare("INSERT INTO scout_journal VALUES ('BTC','check',?,?,?,'',NULL)");
  insert.run(start + 2 * FIVE, start + 2 * FIVE, "invalidated");
  insert.run(start + 3 * FIVE, start + 3 * FIVE, "data_error");
  const later = await scoutSummary(r.env, ["BTC"]);
  assert.match(later, /۱۰:۰۵ UTC · سناریو پیش از ورود لغو شد/);
  assert.doesNotMatch(later, /در انتظار تأیید|شرط ورود|حد لغو/);
});

test("a Persian review keeps the resistance level after a longer market explanation", async t => {
  const r = await replay(t);
  const summary = "قیمت با قدرت به سمت بالا حرکت کرده و EMA9 در تایم‌فریم ۱۵ دقیقه را با قدرت رو به بالا قطع کرده است. با این حال، قیمت همچنان زیر EMA9 چهارساعته و SMA200 روزانه قرار دارد که روند کلی را نزولی نگه می‌دارد. حمایت: 46416، مقاومت: 46885.";
  r.state.result = { ...flat, summary };
  await r.tick(0);
  assert.match(await scoutSummary(r.env, ["BTC"]), /مقاومت: ۴۶۸۸۵/);
  await r.tick(15);
  assert.equal(r.contexts[1].previous_review?.summary, summary);
});

test("no late entries after an outage, including a second close above the level", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  r.state.down = true;
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "data_error");
  r.state.down = false;
  await r.tick(8);
  assert.equal((await r.latest())?.outcome, "late");
  r.candles.set(10, crossing);
  await r.tick(10);
  assert.equal((await r.latest())?.outcome, "passed");
  assert.equal(r.messages.length, 0);
});

test("a valid short uses the bid, a stop wick is ignored and a stop close is terminal", async t => {
  const r = await replay(t);
  r.state.bearish = true;
  r.state.result = { ...view, scenarios: [{ ...plan, direction: "short", stop: 101, trigger: 99, t1: 93, t2: 90 }] };
  r.state.bid = 98.7;
  r.state.ask = 98.8;
  await r.tick(0);
  r.candles.set(5, { close: 98.8, volume: 200 });
  await r.tick(5);
  assert.equal((await liveIdeasAll(r.env))[0].entry, 98.7);
  assert.match(r.messages[0].body, /فروش/);
  r.candles.set(10, { close: 100, high: 102 });
  await r.tick(10);
  assert.deepEqual(r.statuses(), ["entered"]);
  r.candles.set(15, { close: 101.1 });
  await r.tick(15);
  assert.deepEqual(r.statuses(), ["stopped"]);
  assert.equal(r.messages.length, 2);
});

test("invalid targets and contrary direction count as rejected, malformed reviews as failed", async t => {
  const r = await replay(t);
  assert.equal(riskReward({ ...plan, t1: 95, t2: null }, 101, 2), "reward_risk");
  assert.equal(riskReward({ ...plan, t2: 106 }, 101, 2), "target_order");
  assert.equal(riskReward({ ...plan, t1: 105 }, 101, 2), 2);
  assert.equal(riskReward({ ...plan, t1: 105 }, 101.01, 2), "reward_risk");
  r.state.result = { ...view, scenarios: [{ ...plan, setup: "breakdown_close" },
    { ...plan, direction: "short", trigger: 99, stop: 101, t1: 93, t2: null }] };
  await r.tick(0);
  assert.equal((await r.latest("review"))?.outcome, "rejected");
  assert.deepEqual(memory(await r.rows())?.analysis.rejected, ["direction", "trend"]);
  r.state.result = { summary: "ناقص" };
  await r.tick(15);
  assert.equal((await r.latest("review"))?.outcome, "model_error");
});

for (const [name, extras, ticker, result] of [
  ["weak volume", { volume: 40 }, {}, "volume"],
  ["opposing market orders", { buyFraction: 0.1 }, {}, "flow"],
  ["stale quote", {}, { quoteAge: MINUTE }, "data_error"],
  ["lost trigger", {}, { ask: 101, bid: 100.9 }, "moved"],
  ["live reward below 2R", {}, { ask: 101.8 }, "reward_risk"],
  ["crossed order book", {}, { bid: 102 }, "data_error"],
] as const) {
  test(`${name} blocks entry`, async t => {
    const r = await replay(t);
    await r.tick(0);
    r.candles.set(5, { ...crossing, ...extras });
    Object.assign(r.state, ticker);
    await r.tick(5);
    assert.equal((await r.latest())?.outcome, result);
    assert.equal(r.messages.length, 0);
  });
}

test("only the failed subscriber retries a card and follow-up", async t => {
  const r = await replay(t, [1, 2]);
  await r.tick(0);
  r.candles.set(5, crossing);
  r.state.failedChat = 2;
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "delivery_error");
  assert.equal((await liveIdeasAll(r.env)).length, 1);
  r.state.failedChat = 0;
  await r.tick(6);
  assert.deepEqual(r.messages.map(m => m.id), [1, 2]);
  r.candles.set(10, { close: 107.1 });
  r.state.failedChat = 1;
  await r.tick(10);
  assert.equal((await r.latest())?.outcome, "delivery_error");
  r.state.failedChat = 0;
  await r.tick(11);
  assert.deepEqual(r.messages.map(m => m.id), [1, 2, 2, 1]);
  assert.deepEqual(r.statuses(), ["t1_hit", "delivery_failed", "t1_hit"]);
});

test("a permanently unreachable chat cannot block a new signal for another subscriber", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  await r.tick(5);
  await setAccess(r.env, 1, 2, true);
  await scoutSymbolAdd(r.env, 2, "BTC");
  await scoutSetEnabled(r.env, 2, true);
  await r.tick(15);
  r.state.failedChat = 1;
  r.candles.set(20, { close: 98 });
  await r.tick(20);
  await r.tick(30);
  r.candles.set(35, crossing);
  await r.tick(35);
  assert.deepEqual(r.messages.map(m => m.id), [1, 2]);
});

test("an expired card releases its slot even when follow-up delivery keeps failing", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  await r.tick(5);
  r.state.failedChat = 1;
  r.candles.set(10, { close: 98 });
  await r.tick(10);
  await r.tick(5 + IDEA_TTL / MINUTE);
  assert.equal((await liveIdeasAll(r.env)).length, 0);
});

test("a single target closes the idea and no further stop is sent", async t => {
  const r = await replay(t);
  r.state.result = { ...view, scenarios: [{ ...plan, t2: null }] };
  await r.tick(0);
  r.candles.set(5, crossing);
  await r.tick(5);
  r.candles.set(10, { close: 107 });
  await r.tick(10);
  r.candles.set(15, { close: 98 });
  await r.tick(15);
  assert.deepEqual(r.statuses(), ["completed"]);
  assert.equal(r.messages.length, 2);
  assert.match(r.messages[1].body, /هدف نهایی/);
});

test("a valid breakout requires a real range and close past its edge", async t => {
  const r = await replay(t);
  r.state.result = { ...view, scenarios: [{ ...plan, setup: "breakout_close" }] };
  await r.tick(0);
  r.candles.set(5, crossing);
  await r.tick(5);
  assert.equal((await r.latest())?.outcome, "range");
  r.candles.set(15, { close: 100, low: 97 });
  await r.tick(30);
  r.candles.set(40, crossing);
  await r.tick(40);
  assert.equal((await r.latest())?.outcome, "sent");
  assert.equal(r.messages.length, 1);
});

test("a confirmed idea stops being tracked at the two-hour limit", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.candles.set(5, crossing);
  await r.tick(5);
  await r.tick(5 + IDEA_TTL / MINUTE);
  assert.deepEqual(r.statuses(), ["expired"]);
  assert.equal(r.messages.length, 1);
});

test("a subscriber who joined after the close cannot receive that bar's delayed confirmation", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.state.tapeLag = true;
  r.candles.set(5, crossing);
  await r.tick(5);
  await setAccess(r.env, 1, 2, true);
  await scoutSetEnabled(r.env, 2, true);
  await scoutSymbolAdd(r.env, 2, "BTC");
  r.state.tapeLag = false;
  await r.tick(6);
  assert.deepEqual(r.messages.map(m => m.id), [1]);
});

test("a review saved after the trigger close cannot claim the earlier crossing", async t => {
  const r = await replay(t);
  await r.tick(0);
  r.sql.prepare("UPDATE scout_journal SET recorded_at=? WHERE kind='review'").run(start + FIVE + 1);
  r.candles.set(5, crossing);
  await r.tick(6);
  assert.equal(r.messages.length, 0);
  assert.equal((await r.latest())?.outcome, "late");
});
