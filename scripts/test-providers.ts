import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { analyze } from "../src/ai/analyst.ts";
import { aiStatus } from "../src/ai/status.ts";
import { review } from "../src/ai/rules.ts";
import { DAY } from "../src/ai/providers.ts";
import { database } from "./fixture-db.ts";
import type { Env } from "../src/types.ts";

const primary = { name: "primary", baseURL: "https://a.invalid/custom/v1/", apiKeySecret: "FIRST_API_KEY",
  models: ["vendor/model:v1"], priority: 1 };
const backup = { name: "backup", baseURL: "https://b.invalid/api", apiKeySecret: "SECOND_API_KEY",
  models: ["backup model"], priority: 2 };
const flat = { summary: "شرایط ورود فراهم نیست.", scenarios: [] };
const output = JSON.stringify(flat);
const context = { market: { instrument: "BTC-USDT-SWAP" }, previous_review: flat, monitor: ["waiting"] };
const ok = (headers?: HeadersInit) => Response.json({ choices: [{ message: { content: output } }] }, { headers });
const error = (status: number, message: string, headers?: HeadersInit) => Response.json({ error: { message } }, { status, headers });
const candle = { open: 100, close: 100, high: 101, low: 99, volume: 100, openTime: 0, closeTime: 1 };
const validate = (raw: unknown) => review(raw, { five: [candle], fifteen: Array(20).fill(candle), flow: new Map(),
  feed: { candles: "fixture", tape: "fixture" } }, { dailySma200: 90, h4Ema9: 95, h4Close: 100 });

function setup(t: TestContext, entries: unknown[] = [backup, primary]) {
  const { sql, DB } = database(t);
  const env: Env = { DB, CACHE: {} as KVNamespace, BOT_TOKEN: "fixture", WEBHOOK_SECRET: "fixture",
    FIRST_API_KEY: "first-fixture", SECOND_API_KEY: "second-fixture", AI_PROVIDERS: JSON.stringify(entries) };
  const calls: { url: string; auth: string | null; body: Record<string, unknown> }[] = [];
  let now = Date.UTC(2026, 0, 30, 12);
  t.mock.method(Date, "now", () => now);
  const answers: (Response | Error | Promise<Response>)[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, auth: new Headers(init.headers).get("authorization"), body: JSON.parse(String(init.body)) });
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer ?? ok();
  });
  return { env, sql, calls, answers, run: () => analyze(env, context, validate),
    advance: (ms: number) => { now += ms; }, status: async () => (await aiStatus(env)).join("\n") };
}

test("one key supports a custom endpoint and a reasoning model, and remembers its working parameters", async t => {
  const r = setup(t);
  delete r.env.AI_PROVIDERS;
  r.env.OPENAI_BASE_URL = "https://provider.invalid/api/v1/chat/completions/";
  r.env.OPENAI_API_KEY = "custom-fixture";
  r.env.OPENAI_MODEL = "team/model:free";
  r.answers.push(error(400, "max_tokens unsupported"), Response.json({ choices: [{ message: {
    content: [{ type: "text", text: `<think>reasoning</think>\n\`\`\`json\n${output}\n\`\`\`` }],
  } }] }));
  const answer = await r.run();
  assert.equal(answer.analysis.summary, flat.summary);
  assert.equal(answer.failover, false);
  assert.equal(r.calls[0].url, r.env.OPENAI_BASE_URL.slice(0, -1));
  assert.equal(r.calls[0].auth, "Bearer custom-fixture");
  assert.equal(r.calls[0].body.model, r.env.OPENAI_MODEL);
  assert.ok(r.calls[1].body.max_completion_tokens);
  assert.ok(!Object.hasOwn(r.calls[1].body, "temperature"));
  await r.run();
  assert.deepEqual(r.calls[1].body, r.calls[2].body);
  assert.equal(r.sql.prepare("SELECT calls FROM ai_provider_usage").get()!.calls, 3);
});

test("auto detects Responses, uses text output and stops after a valid empty review", async t => {
  const r = setup(t);
  r.answers.push(error(404, "use /responses"), Response.json({ status: "completed", output: [
    { type: "reasoning" }, { type: "message", content: [{ type: "output_text", text: output }] },
  ] }));
  assert.equal((await r.run()).provider, "primary");
  assert.deepEqual(r.calls.map(c => c.url), ["https://a.invalid/custom/v1/chat/completions", "https://a.invalid/custom/v1/responses"]);
  assert.equal(r.calls[1].body.input, JSON.stringify(context));
  assert.equal(r.calls[1].body.store, false);
  r.answers.push(Response.json({ output_text: output }));
  await r.run();
  assert.deepEqual(r.calls[1], r.calls[2]);
});

test("auto recovers from a cached Responses endpoint and avoids cycling between unsupported APIs", async t => {
  const r = setup(t);
  r.answers.push(error(400, "not a chat model"), Response.json({ output_text: output }));
  assert.equal((await r.run()).provider, "primary");
  r.answers.push(error(405, "use chat completions"), ok());
  assert.equal((await r.run()).provider, "primary");
  r.answers.push(error(404, "unknown route"), error(404, "unknown route"));
  assert.equal((await r.run()).provider, "backup");
  assert.deepEqual(r.calls.map(c => c.url.split("/").at(-1)),
    ["completions", "responses", "responses", "completions", "completions", "responses", "completions"]);
});

test("incomplete and refused Responses messages cannot retire a saved plan as an empty review", async t => {
  const r = setup(t, [{ ...primary, api: "responses", models: ["a", "b"] }, backup]);
  for (const part of [{ status: "incomplete" }, { content: [{ type: "refusal" }] }]) {
    r.answers.push(Response.json({ output_text: output, output: [{ type: "message", ...part }] }));
  }
  assert.equal((await r.run()).provider, "backup");
  assert.equal(r.calls.length, 3);
});

test("model errors move to the next model, invalid or incomplete reviews never become no_setup", async t => {
  const r = setup(t, [{ ...primary, models: ["unknown", "short", "malformed", "refusal", "working"] }, backup]);
  r.answers.push(error(404, "model_not_found"),
    Response.json({ choices: [{ finish_reason: "length", message: { content: output } }] }),
    Response.json({ choices: [{ message: { content: '{"scenarios":[]}' } }] }),
    Response.json({ choices: [{ message: { refusal: "refused", content: output } }] }));
  const result = await r.run();
  assert.equal(result.model, "working");
  assert.equal(result.failover, true);
  assert.equal(result.failures.length, 4);
  await r.run();
  assert.equal(r.calls.length, 6);
  assert.equal(r.calls[5].body.model, "working");
  r.advance(3_600_000);
  assert.equal((await r.run()).model, "unknown");
});

test("a valid proposal rejected by the 2R check ends the review without switching", async t => {
  const r = setup(t);
  const plan = { direction: "long", setup: "pullback_structure", minutes: 5, trigger: 101, stop: 99, t1: 102, t2: null, reason: "حمایت حفظ شد." };
  r.answers.push(Response.json({ choices: [{ message: { content: JSON.stringify({ ...flat, scenarios: [plan] }) } }] }));
  assert.deepEqual((await r.run()).analysis.rejected, ["reward_risk"]);
  assert.equal(r.calls.length, 1);
});

test("429 pauses every model until the later reset and returns to priority order automatically", async t => {
  const r = setup(t, [backup, { ...primary, models: ["one", "two"] }]);
  r.answers.push(error(429, "slow down", { "Retry-After": "30", "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "1m5s" }));
  assert.equal((await r.run()).provider, "backup");
  assert.match(await r.status(), /ماندهٔ گزارش‌شده ۰/);
  r.advance(64000);
  assert.equal((await r.run()).provider, "backup");
  r.advance(1000);
  assert.equal((await r.run()).provider, "primary");
  assert.deepEqual(r.calls.map(c => c.auth), ["Bearer first-fixture", "Bearer second-fixture", "Bearer second-fixture", "Bearer first-fixture"]);
  assert.deepEqual(r.calls[0].body.messages, r.calls[1].body.messages);
});

test("zero remaining on a successful response pauses the next review, including after a restart", async t => {
  const r = setup(t);
  r.answers.push(ok({ "ratelimit-remaining": "0", "ratelimit-reset": String((Date.now() + 90_000) / 1000) }));
  assert.equal((await r.run()).provider, "primary");
  assert.equal((await analyze({ ...r.env }, context, validate)).provider, "backup");
  r.advance(90_000);
  assert.equal((await r.run()).provider, "primary");
});

test("credit exhaustion applies the configured cooldown even when there is no reset header", async t => {
  const r = setup(t, [{ ...primary, quotaRetrySeconds: 7200 }, backup]);
  r.answers.push(error(429, "insufficient_quota", { "x-ratelimit-remaining-requests": "0" }));
  assert.equal((await r.run()).provider, "backup");
  r.advance(3600_000);
  assert.equal((await r.run()).provider, "backup");
  r.advance(3600_000);
  assert.equal((await r.run()).provider, "primary");
});

test("provider-level errors in HTTP 200 and token exhaustion pause the whole provider", async t => {
  const r = setup(t, [{ ...primary, models: ["one", "two"] }, backup]);
  r.answers.push(Response.json({ error: { code: 429 } }, { headers: { "retry-after": "120" } }));
  assert.equal((await r.run()).provider, "backup");
  r.advance(120_000);
  r.answers.push(ok({ "x-ratelimit-remaining-tokens": "0", "x-ratelimit-reset-tokens": "3m" }));
  assert.equal((await r.run()).provider, "primary");
  r.advance(179_000);
  assert.equal((await r.run()).provider, "backup");
  r.advance(1000);
  assert.equal((await r.run()).provider, "primary");
  assert.ok(!r.calls.some(c => c.body.model === "two"));
});

test("a provider redirect is rejected and the backup gets its own credentials", async t => {
  const r = setup(t);
  r.answers.push(Response.redirect("https://other.invalid", 307));
  const result = await r.run();
  assert.equal(result.provider, "backup");
  assert.match(result.failures[0], /redirect/);
  assert.deepEqual(r.calls.map(c => new URL(c.url).host), ["a.invalid", "b.invalid"]);
  assert.equal(r.calls[1].auth, "Bearer second-fixture");
});

test("a stale in-flight success cannot cancel another coin's HTTP-date Retry-After", async t => {
  const r = setup(t);
  let finish!: (response: Response) => void;
  const slow = new Promise<Response>(resolve => { finish = resolve; });
  r.answers.push(slow, error(503, "busy", { "Retry-After": new Date(Date.now() + 120_000).toUTCString() }));
  const a = r.run(), b = r.run();
  assert.equal((await Promise.race([a, b])).provider, "backup");
  finish(ok());
  await Promise.all([a, b]);
  assert.equal((await r.run()).provider, "backup");
  r.advance(120_000);
  assert.equal((await r.run()).provider, "primary");
});

test("invalid credentials stay blocked until rotation, and neither status nor failures contain upstream secrets", async t => {
  const r = setup(t);
  r.answers.push(error(401, "invalid_api_key first-fixture sensitive-echo"));
  const result = await r.run();
  assert.equal(result.provider, "backup");
  assert.doesNotMatch(JSON.stringify(result.failures) + await r.status(), /first-fixture|sensitive-echo|second-fixture/);
  assert.match(await r.status(), /کلید نامعتبر/);
  r.advance(DAY);
  assert.equal((await r.run()).provider, "backup");
  r.env.FIRST_API_KEY = "rotated-fixture";
  assert.equal((await r.run()).provider, "primary");
  assert.equal(r.calls.length, 4);
});

test("concurrent symbols share a final daily request and the monthly limit survives midnight", async t => {
  const r = setup(t, [{ ...primary, dailyLimit: 1, monthlyLimit: 1 }, backup]);
  const result = await Promise.all(Array.from({ length: 6 }, () => r.run()));
  assert.equal(result.filter(a => a.provider === "primary").length, 1);
  assert.equal(r.calls.length, 6);
  r.advance(DAY);
  assert.equal((await r.run()).provider, "backup");
  r.advance(DAY);
  assert.equal((await r.run()).provider, "primary");
});

test("retries, compatibility calls, and failed requests consume the same estimate before dispatch", async t => {
  const r = setup(t, [{ ...primary, retries: 1, costPerRequestUsd: 0.01, dailyBudgetUsd: 0.02, monthlyBudgetUsd: 0.03 }, backup]);
  r.answers.push(new Error("network"), error(400, "unsupported response_format"));
  assert.equal((await r.run()).provider, "backup");
  assert.equal((await r.run()).provider, "backup");
  assert.equal(r.calls.filter(c => c.body.model === primary.models[0]).length, 2);
  r.advance(DAY);
  assert.equal((await r.run()).provider, "primary");
  assert.equal((await r.run()).provider, "backup");
  assert.equal(r.sql.prepare("SELECT sum(reserved_micros) n FROM ai_provider_usage WHERE provider='primary'").get()!.n, 30000);
});

test("malformed settings, unsafe endpoints, disabled providers, and absent bindings do not dispatch", async t => {
  const r = setup(t, [null, { ...primary, apiKeySecret: "BOT_TOKEN" }, { ...primary, baseURL: "http://a.invalid" },
    { ...primary, apiKey: "inline" }, { ...primary, monthlyBudgetUsd: 10 }, { ...primary, enabled: false },
    { ...backup, apiKeySecret: "ABSENT_API_KEY" }]);
  r.env.NUMES_API_KEY = "legacy-fixture";
  await assert.rejects(r.run(), /missing key/);
  assert.match(await r.status(), /AI_PROVIDERS\[0\]/);
  r.env.AI_PROVIDERS = "[broken";
  await assert.rejects(r.run(), /invalid configuration/);
  assert.equal(r.calls.length, 0);
});

test("Workers AI can be disabled and its custom daily cap holds across concurrent symbols", async t => {
  const r = setup(t, []);
  let count = 0;
  r.env.AI = { run: async () => { count++; return { response: output }; } } as unknown as Ai;
  r.env.AI_FALLBACK_ENABLED = "0";
  await assert.rejects(r.run(), /no analyst/);
  r.env.AI_FALLBACK_ENABLED = "1";
  r.env.AI_FALLBACK_DAILY_LIMIT = "1";
  const results = await Promise.allSettled([r.run(), r.run(), r.run()]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(count, 1);
  r.advance(DAY);
  assert.equal((await r.run()).provider, "Workers AI");
});
