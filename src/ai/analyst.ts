import type { Env } from "../types.ts";
import { RULEBOOK_SYSTEM, type Analysis } from "./rules.ts";

const FALLBACK = "@cf/google/gemma-4-26b-a4b-it";
const DEFAULT_MODELS = ["deepseek/deepseek-v4.1-flash:free", "amazon/ergo-1.0:free"];

async function reserveFallback(env: Env): Promise<boolean> {
  const result = await env.DB.prepare(
    `INSERT INTO scout_ai_usage (utc_day, calls) VALUES (?1, 1)
     ON CONFLICT(utc_day) DO UPDATE SET calls = calls + 1 WHERE calls < 144`
  ).bind(Math.floor(Date.now() / 86_400_000)).run();
  return result.meta.changes === 1;
}

function decode(content: string | null | undefined, validate: (value: unknown) => Analysis): Analysis {
  if (!content) throw new Error("empty response");
  try {
    return validate(JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")));
  } catch {
    throw new Error("invalid review");
  }
}

export async function analyze(env: Env, context: unknown, validate: (value: unknown) => Analysis) {
  const messages = [
    { role: "system" as const, content: RULEBOOK_SYSTEM },
    { role: "user" as const, content: JSON.stringify(context) },
  ];
  const options = { messages, temperature: 0, response_format: { type: "json_object" as const } };
  const models = env.NUMES_MODEL?.split(",").map(s => s.trim()).filter(Boolean);
  const failures: string[] = [];
  if (env.NUMES_API_KEY) {
    for (const model of models?.length ? models : DEFAULT_MODELS) {
      try {
        const r = await fetch("https://api.numes.ai/api/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${env.NUMES_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model, ...options, max_tokens: 650 }),
          signal: AbortSignal.timeout(12_000),
        });
        if (!r.ok) {
          failures.push(`${model} HTTP ${r.status}`);
          continue;
        }
        const data = await r.json() as { choices?: Array<{ message?: { content?: string } }> };
        const analysis = decode(data.choices?.[0]?.message?.content, validate);
        return { analysis, model, failures };
      } catch (e) {
        failures.push(`${model} ${e instanceof Error && e.message === "invalid review" ? e.message : "unavailable"}`);
      }
    }
  }
  if (env.AI && await reserveFallback(env)) {
    try {
      const result = await env.AI.run(FALLBACK, {
        ...options, max_completion_tokens: 650, chat_template_kwargs: { enable_thinking: false },
      }, { signal: AbortSignal.timeout(20_000) });
      const analysis = decode(result.choices?.[0]?.message?.content, validate);
      return { analysis, model: FALLBACK, failures };
    } catch (e) {
      failures.push(`${FALLBACK} ${e instanceof Error ? e.message.slice(0, 120) : "unavailable"}`);
    }
  } else if (env.AI) failures.push("daily fallback limit");
  throw new Error(failures.join(", ") || "no analyst configured");
}
