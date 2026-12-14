export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  WEBHOOK_PATH?: string;
  /** کلیدِ numes.ai — با wrangler secret put ست می‌شود، هرگز در کد/گیت نیست */
  NUMES_API_KEY?: string;
  /** فهرستِ مدل‌های numes با اولویت، جداشده با کاما */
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
