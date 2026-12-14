import type { Env } from "../types.ts";
import { complete, decode, messages, type Mode, type Validate } from "./completions.ts";
import { keyVersion, providerKey, providers, WORKERS_AI, WORKERS_MODEL, type Provider } from "./providers.ts";
import { record, reserve, reserveFallback, type ModelState } from "./usage.ts";

function firstMode(p: Provider, saved?: string | null): Mode {
  if (p.api !== "chat" && (saved === "responses" || saved === "plainResponses")) return saved;
  if (p.api === "responses") return "responses";
  return saved === "basic" || saved === "compact" ? saved : "chat";
}

async function tryProvider(env: Env, p: Provider, input: string, validate: Validate, failures: string[], deadline: number) {
  const key = providerKey(env, p);
  if (!key) {
    failures.push(`${p.name} missing key`);
    return;
  }
  const version = await keyVersion(p, key);
  const { results } = await env.DB.prepare("SELECT * FROM ai_model_state WHERE provider=?1").bind(p.name).all<ModelState>();
  for (const model of p.models) {
    const saved = results.find(r => r.model === model);
    if (saved && saved.retry_at > Date.now()) {
      failures.push(`${p.name}/${model} cooldown`);
      continue;
    }
    let mode = firstMode(p, saved?.mode);
    const tried = new Set<Mode>();
    let retries = p.retries;
    while (Date.now() < deadline) {
      if (!await reserve(env, p, version)) {
        failures.push(`${p.name} limit or cooldown`);
        return;
      }
      const timeout = Math.max(1, Math.min(p.timeoutMs, deadline - Date.now()));
      const result = await complete(p, key, version, model, mode, input, validate, timeout);
      if (result.analysis) {
        await record(env, p.name, { ...result, mode });
        return { analysis: result.analysis, provider: p.name, model, failures };
      }
      failures.push(`${p.name}/${model} ${result.error}`);
      if (result.transient && !result.quota?.until && retries-- > 0) continue;
      tried.add(mode);
      if (result.nextMode && !tried.has(result.nextMode) && !result.quota?.until) {
        mode = result.nextMode;
        continue;
      }
      if (!result.stopProvider && !result.quota?.until) {
        result.modelRetryAt = Date.now() + (result.error === "model unavailable" ? 3_600_000 : 60_000);
      }
      await record(env, p.name, result);
      if (result.stopProvider || result.quota?.until) return;
      break;
    }
  }
}

export async function analyze(env: Env, context: unknown, validate: Validate, lease = Date.now()) {
  const { list, issues, fallback, limit } = providers(env);
  const failures = issues.map(label => `${label} invalid configuration`);
  const input = JSON.stringify(context);
  const primary = list.find(p => p.enabled);
  // Leave time for the final Workers AI call before another cron can reclaim the review.
  const deadline = Math.min(Date.now() + 75_000, lease + 95_000);
  for (const p of list) {
    if (!p.enabled) continue;
    if (Date.now() >= deadline) {
      failures.push("review time limit");
      break;
    }
    const result = await tryProvider(env, p, input, validate, failures, deadline);
    if (result) return { ...result, failover: p !== primary || result.model !== p.models[0] };
  }
  if (Date.now() >= lease + 115_000) throw new Error("review time limit");
  if (fallback && env.AI && await reserveFallback(env, limit)) {
    try {
      const result = await env.AI.run(WORKERS_MODEL, {
        messages: messages(input), temperature: 0, response_format: { type: "json_object" },
        max_completion_tokens: 650, chat_template_kwargs: { enable_thinking: false },
      }, { signal: AbortSignal.timeout(Math.max(1, Math.min(20_000, lease + 115_000 - Date.now()))) });
      const analysis = decode(result, validate);
      await record(env, WORKERS_AI, { model: WORKERS_MODEL });
      return { analysis, provider: WORKERS_AI, model: WORKERS_MODEL, failures, failover: !!primary };
    } catch {
      await record(env, WORKERS_AI, { model: WORKERS_MODEL, error: "unavailable or invalid review", retryAt: Date.now() + 60_000 });
      failures.push(`${WORKERS_AI} unavailable or invalid review`);
    }
  } else if (fallback) failures.push("daily fallback limit or cooldown");
  throw new Error(failures.join(", ") || "no analyst configured");
}
