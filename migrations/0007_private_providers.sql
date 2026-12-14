CREATE TABLE IF NOT EXISTS bot_access (
  owner_id INTEGER NOT NULL,
  tg_id INTEGER NOT NULL CHECK(tg_id > 0),
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, tg_id)
);

CREATE TABLE IF NOT EXISTS ai_provider_usage (
  provider TEXT NOT NULL,
  utc_day INTEGER NOT NULL,
  calls INTEGER NOT NULL,
  reserved_micros INTEGER NOT NULL,
  PRIMARY KEY (provider, utc_day)
);

CREATE TABLE IF NOT EXISTS ai_provider_state (
  provider TEXT PRIMARY KEY,
  retry_at INTEGER NOT NULL DEFAULT 0,
  blocked_key TEXT,
  remaining INTEGER,
  remaining_reset INTEGER,
  last_success INTEGER,
  last_model TEXT,
  last_error TEXT,
  last_error_at INTEGER
);

CREATE TABLE IF NOT EXISTS ai_model_state (
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  retry_at INTEGER NOT NULL DEFAULT 0,
  mode TEXT,
  PRIMARY KEY (provider, model)
);
