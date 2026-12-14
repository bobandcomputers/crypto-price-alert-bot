-- سیگنال اوتومات — موتورِ LLM روی کندلِ ۱۵ دقیقه
CREATE TABLE IF NOT EXISTS scout_state (
  tg_id INTEGER PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS scout_symbols (
  tg_id INTEGER NOT NULL,
  symbol TEXT NOT NULL,
  added_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tg_id, symbol)
);

-- کارتِ معاملهٔ فعال — یکی به از هر نمادِ فعال؛ ضدِ پیامِ تکراری
CREATE TABLE IF NOT EXISTS trade_ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  tg_id INTEGER NOT NULL,
  direction TEXT NOT NULL,          -- long | short
  entry REAL NOT NULL,
  stop REAL NOT NULL,
  t1 REAL NOT NULL,
  t2 REAL,
  rr REAL NOT NULL,
  setup TEXT,
  reason TEXT,
  status TEXT NOT NULL,             -- active | entered | t1_hit | stopped | expired | invalidated
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ideas_sym ON trade_ideas (symbol, status);
CREATE INDEX IF NOT EXISTS idx_ideas_user ON trade_ideas (tg_id, status);
