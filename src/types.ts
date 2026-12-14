export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  WEBHOOK_PATH?: string;
  TELEGRAM_OWNER_ID?: string;
  AI_PROVIDERS?: string | unknown[];
  OPENAI_API_KEY?: string;
  OPENAI_BASE_URL?: string;
  OPENAI_MODEL?: string;
  OPENAI_API?: string;
  AI_FALLBACK_ENABLED?: string;
  AI_FALLBACK_DAILY_LIMIT?: string;
  [key: `${string}_API_KEY`]: string | undefined;
  NUMES_API_KEY?: string;
  NUMES_MODEL?: string;
  AI?: Ai;
  /** خاموشیِ سراسریِ هشدارهای قدیمی برای دورهٔ آزمایشِ سیگنال اوتومات — «۱» یعنی ساکت */
  LEGACY_MUTED?: string;
}

/** کلیدهای KV cache */
export const KV = {
  ticker: (symbol: string) => `px:${symbol}`,
  stats24: (symbol: string) => `st:${symbol}`,
  klines: (symbol: string, interval: string, limit: number) => `kl:${symbol}:${interval}:${limit}`,
  symbolOk: (symbol: string) => `sym:ok:${symbol}`,
} as const;
