import type { Provider } from "./providers.ts";
import { RULEBOOK_SYSTEM, type Analysis } from "./rules.ts";
import { quotaHeaders, type Report } from "./usage.ts";

export type Validate = (value: unknown) => Analysis;

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function text(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => {
    const { type, text } = object(part);
    return (type === "text" || type === "output_text") && typeof text === "string" ? text : "";
  }).join("");
}

export function decode(raw: unknown, validate: Validate) {
  const data = object(raw);
  const choice = object(Array.isArray(data.choices) && data.choices[0]);
  const message = object(choice.message);
  if (data.error || message.refusal || (data.status && data.status !== "completed") ||
      (choice.finish_reason && choice.finish_reason !== "stop")) throw new Error("incomplete review");
  const output = Array.isArray(data.output) ? data.output.filter(item => object(item).type === "message") : [];
  for (const item of output) {
    const { status, content } = object(item);
    if ((status && status !== "completed") || (Array.isArray(content) && content.some(part => object(part).type === "refusal"))) {
      throw new Error("incomplete review");
    }
  }
  const content = text(message.content) || text(data.output_text) || output.map(item => text(object(item).content)).join("") || text(data.response);
  const body = content.trim().replace(/^<think>[\s\S]*?<\/think>\s*/i, "").replace(/^```(?:json)?\s*|\s*```$/gi, "");
  return validate(JSON.parse(body));
}

export type Mode = "chat" | "compact" | "basic" | "responses" | "plainResponses";

export function messages(input: string) {
  return [{ role: "system" as const, content: RULEBOOK_SYSTEM }, { role: "user" as const, content: input }];
}

function requestBody(p: Provider, model: string, mode: Mode, input: string) {
  switch (mode) {
    case "chat": return { model, messages: messages(input), max_tokens: p.maxTokens, temperature: 0, response_format: { type: "json_object" } };
    case "compact": return { model, messages: messages(input), max_completion_tokens: p.maxTokens };
    case "basic": return { model, messages: [{ role: "user", content: `${RULEBOOK_SYSTEM}\n\n${input}` }] };
    case "responses": return { model, instructions: RULEBOOK_SYSTEM, input, max_output_tokens: p.maxTokens, store: false };
    case "plainResponses": return { model, input: `${RULEBOOK_SYSTEM}\n\n${input}` };
  }
}

type Result = Report & { analysis?: Analysis; nextMode?: Mode; transient?: boolean; stopProvider?: boolean };

export async function complete(p: Provider, key: string, version: string, model: string, mode: Mode,
  input: string, validate: Validate, timeout: number): Promise<Result> {
  const responses = mode === "responses" || mode === "plainResponses";
  const endpoint = `${p.baseURL}/${responses ? "responses" : "chat/completions"}`;
  const signal = AbortSignal.timeout(timeout);
  let response: Response;
  let raw: unknown;
  try {
    response = await fetch(endpoint, {
      method: "POST", redirect: "manual", signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(requestBody(p, model, mode, input)),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      return { model, error: "redirect", stopProvider: true, retryAt: Date.now() + 60_000 };
    }
    const body = await response.text();
    try { raw = JSON.parse(body); } catch { raw = { error: body }; }
  } catch {
    return { model, error: signal.aborted ? "timeout" : "unavailable", transient: true };
  }
  const now = Date.now();
  const quota = quotaHeaders(response.headers, now);
  const err = object(raw).error;
  if (response.ok && !err) {
    try { return { model, quota, analysis: decode(raw, validate) }; }
    catch { return { model, quota, error: "invalid review" }; }
  }
  // Classify upstream errors locally. Bodies can contain account details and are never logged.
  const info = JSON.stringify(err ?? raw ?? "").slice(0, 4096).toLowerCase();
  const code = Number(object(err).code ?? object(err).status);
  const status = response.ok && Number.isInteger(code) && code >= 400 && code <= 599 ? code : response.status;
  const error = response.ok ? "provider error" : `HTTP ${status}`;
  const exhausted = status === 402 || /insufficient[_ ](?:quota|credits|balance|funds)|quota[_ ](?:exceeded|exhausted)|exceeded your current quota|billing[_ ]hard[_ ]limit|out of credits|(?:daily|monthly)[_ ](?:limit|quota)|requests per day/.test(info);
  if (exhausted || status === 429 || /rate_limit_exceeded|rate limit exceeded/.test(info)) {
    const delay = exhausted ? p.quotaRetrySeconds * 1000 : 60_000;
    return { model, quota, error: exhausted ? "quota" : "rate limit", stopProvider: true,
      retryAt: quota.rateLimitReset || now + delay };
  }
  if (status === 401 || /invalid[_ ]api[_ ]key|invalid authentication/.test(info)) {
    return { model, quota, error: "invalid key", blockedKey: version, stopProvider: true };
  }
  const badModel = /model[_ ]not[_ ]found|unknown model|invalid model|no endpoints found|model.{0,60}(?:does not exist|not available|no access|unavailable)/.test(info);
  if (badModel) return { model, quota, error: "model unavailable" };
  if (status === 403) return { model, quota, error, stopProvider: true, retryAt: now + 900_000 };
  if (status >= 500 || status === 408) return { model, quota, error, transient: true };
  let nextMode: Mode | undefined;
  if (responses && p.api === "auto" && (status === 404 || status === 405 || /use (?:the )?chat completions/.test(info))) {
    nextMode = "chat";
  } else if (!responses && p.api === "auto" && (status === 404 || status === 405 || /\/responses|responses api|not a chat model/.test(info))) {
    nextMode = "responses";
  } else if (status === 400 || status === 422) {
    if (mode === "chat") nextMode = /system.{0,20}(?:unsupported|not supported)|unsupported.{0,20}system/.test(info) ? "basic" : "compact";
    if (mode === "compact") nextMode = "basic";
    if (mode === "responses") nextMode = "plainResponses";
  }
  return { model, quota, error, nextMode };
}
