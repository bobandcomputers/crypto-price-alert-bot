import type { Env } from "../types.ts";

export const WORKERS_AI = "Workers AI";
export const WORKERS_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const WORKERS_LIMIT = 144;
export const DAY = 86_400_000;

export interface Provider {
  name: string;
  baseURL: string;
  apiKeySecret: `${string}_API_KEY`;
  models: string[];
  api: "auto" | "chat" | "responses";
  enabled: boolean;
  priority: number;
  timeoutMs: number;
  retries: number;
  maxTokens: number;
  quotaRetrySeconds: number;
  dailyLimit: number;
  monthlyLimit: number;
  costPerRequestUsd: number;
  dailyBudgetUsd: number;
  monthlyBudgetUsd: number;
}

function value(raw: unknown, fallback: number, min: number, max: number, integer = true): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min || raw > max || (integer && !Number.isInteger(raw))) {
    throw new Error("invalid number");
  }
  return raw;
}

function provider(raw: unknown, index: number): Provider {
  if (!raw || typeof raw !== "object") throw new Error("invalid provider");
  const p = raw as Partial<Provider>;
  const name = p.name?.trim();
  const secret = p.apiKeySecret;
  if (!name || name.length > 60 || /[\x00-\x1f]/.test(name) || name === WORKERS_AI ||
      typeof secret !== "string" || !/^[A-Z][A-Z0-9_]*_API_KEY$/.test(secret)) throw new Error("invalid provider name or binding");
  if (typeof p.baseURL !== "string") throw new Error("invalid endpoint");
  const url = new URL(p.baseURL ?? "");
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error("invalid endpoint");
  const path = url.href.replace(/\/+$/, "");
  const api = p.api ?? (path.endsWith("/responses") ? "responses" : "auto");
  if (api !== "auto" && api !== "chat" && api !== "responses") throw new Error("invalid API");
  if (!Array.isArray(p.models) || !p.models.length || p.models.some(m => typeof m !== "string" || !m.trim() || /[\x00-\x1f]/.test(m))) {
    throw new Error("missing model");
  }
  if (p.enabled !== undefined && typeof p.enabled !== "boolean") throw new Error("invalid enabled");
  const result: Provider = {
    name, api, baseURL: path.replace(/\/(chat\/completions|responses)$/, ""), apiKeySecret: secret,
    models: [...new Set(p.models.map(m => m.trim()))], enabled: p.enabled ?? true,
    priority: value(p.priority, index + 1, 0, 1e9),
    timeoutMs: value(p.timeoutMs, 15_000, 1_000, 60_000), retries: value(p.retries, 0, 0, 2),
    maxTokens: value(p.maxTokens, 2048, 128, 131072), quotaRetrySeconds: value(p.quotaRetrySeconds, 3600, 1, 31 * 86400),
    dailyLimit: value(p.dailyLimit, -1, 0, 1e9), monthlyLimit: value(p.monthlyLimit, -1, 0, 1e9),
    costPerRequestUsd: value(p.costPerRequestUsd, 0, 0.000001, 1e6, false),
    dailyBudgetUsd: value(p.dailyBudgetUsd, -1, 0, 1e6, false),
    monthlyBudgetUsd: value(p.monthlyBudgetUsd, -1, 0, 1e6, false),
  };
  if ((result.dailyBudgetUsd >= 0 || result.monthlyBudgetUsd >= 0) && !result.costPerRequestUsd) {
    throw new Error("missing request cost");
  }
  if (Object.keys(p).some(k => !Object.hasOwn(result, k))) throw new Error("unknown provider setting");
  return result;
}

export function providers(env: Env) {
  const issues: string[] = [];
  const list: Provider[] = [];
  let entries: unknown = env.AI_PROVIDERS;
  let source = "AI_PROVIDERS";
  if (entries === undefined) {
    if (env.OPENAI_API_KEY || env.OPENAI_BASE_URL || env.OPENAI_MODEL) {
      source = "OPENAI_BASE_URL / OPENAI_MODEL / OPENAI_API";
      entries = [{ name: "OpenAI", baseURL: env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
        apiKeySecret: "OPENAI_API_KEY", models: typeof env.OPENAI_MODEL === "string" ? env.OPENAI_MODEL.split(",") : [], api: env.OPENAI_API }];
    } else {
      source = "NUMES_MODEL";
      entries = env.NUMES_API_KEY ? [{ name: "Numes", baseURL: "https://api.numes.ai/api/v1", apiKeySecret: "NUMES_API_KEY",
        models: typeof env.NUMES_MODEL === "string" && env.NUMES_MODEL.trim() ? env.NUMES_MODEL.split(",") :
          ["deepseek/deepseek-v4.1-flash:free", "amazon/ergo-1.0:free"], timeoutMs: 12_000 }] : [];
    }
  }
  if (typeof entries === "string") {
    try { entries = JSON.parse(entries); } catch { entries = null; }
  }
  if (!Array.isArray(entries)) issues.push("AI_PROVIDERS");
  else entries.forEach((entry, i) => {
    try {
      const item = provider(entry, i);
      if (list.some(p => p.name === item.name)) throw new Error("duplicate name");
      list.push(item);
    } catch {
      issues.push(source === "AI_PROVIDERS" ? `${source}[${i}]` : source);
    }
  });
  const cap = String(env.AI_FALLBACK_DAILY_LIMIT ?? WORKERS_LIMIT).trim();
  const limit = /^\d+$/.test(cap) && Number.isSafeInteger(+cap) ? +cap : -1;
  if (limit < 0) issues.push("AI_FALLBACK_DAILY_LIMIT");
  const fallback = !!env.AI && limit > 0 && !["0", "false", "off"].includes(String(env.AI_FALLBACK_ENABLED).trim().toLowerCase());
  return { list: list.sort((a, b) => a.priority - b.priority), issues, fallback, limit };
}

export function providerKey(env: Env, p: Provider) {
  const key = env[p.apiKeySecret];
  return typeof key === "string" ? key.trim() : "";
}

// A rotated key or corrected endpoint clears an authentication block without resetting spend.
export async function keyVersion(p: Provider, key: string) {
  const bytes = new TextEncoder().encode(`${p.baseURL}\n${key}`);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}
