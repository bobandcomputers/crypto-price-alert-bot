-- 0001_init.sql — schema for crypto alert bot

CREATE TABLE IF NOT EXISTS users (
  tg_id      INTEGER PRIMARY KEY,
  username   TEXT,
  first_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  tg_id           INTEGER PRIMARY KEY,
  tf              TEXT    NOT NULL DEFAULT '4h',   -- تایم‌فریم پیش‌فرض هشدار/چارت
  consolid_pct    REAL    NOT NULL DEFAULT 4,      -- عرض بازه‌ی تثبیت (٪)
  consolid_hours  REAL    NOT NULL DEFAULT 12,     -- حداقل مدت تثبیت (ساعت)
  ma_type         TEXT    NOT NULL DEFAULT 'ema',  -- ema | sma
  ma_period       INTEGER NOT NULL DEFAULT 200,
  ma_tf           TEXT    NOT NULL DEFAULT '4h',
  FOREIGN KEY (tg_id) REFERENCES users(tg_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS watchlist (
  tg_id    INTEGER NOT NULL,
  symbol   TEXT    NOT NULL,
  added_at TEXT    NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (tg_id, symbol)
);

CREATE TABLE IF NOT EXISTS alerts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_id      INTEGER NOT NULL,
  chat_id    INTEGER NOT NULL,
  type       TEXT    NOT NULL CHECK (type IN ('price','consolidation','ma')),
  symbol     TEXT    NOT NULL,                    -- مثل BTC (بدون USDT)
  direction  TEXT,                                -- price: above|below|inside|outside → ma: above|below
  target     REAL,
  target2    REAL,
  tf         TEXT    NOT NULL,                    -- تایم‌فریم ارزیابی
  params     TEXT    NOT NULL DEFAULT '{}',       -- json: maType/maPeriod/confirm/rangePct/minHours/pct/basePrice
  group_tag  TEXT,                                -- هشدارهای واچ‌لیستی زیر یک برچسب
  status     TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','fired','paused','canceled')),
  created_at TEXT    NOT NULL DEFAULT (datetime('now')),
  fired_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_alerts_active_symbol ON alerts(status, symbol);
CREATE INDEX IF NOT EXISTS idx_alerts_user          ON alerts(tg_id, status);
