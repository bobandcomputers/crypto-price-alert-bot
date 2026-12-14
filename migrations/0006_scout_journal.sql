CREATE TABLE IF NOT EXISTS scout_journal (
  symbol TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('review', 'check')),
  bar_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  detail TEXT NOT NULL,
  analysis TEXT,
  PRIMARY KEY (symbol, kind, bar_at)
);
CREATE INDEX IF NOT EXISTS idx_scout_journal_time ON scout_journal(bar_at);

CREATE TABLE IF NOT EXISTS scout_ai_usage (
  utc_day INTEGER PRIMARY KEY,
  calls INTEGER NOT NULL
);
