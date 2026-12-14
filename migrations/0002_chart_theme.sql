-- 0002_chart_theme.sql — ستونِ تمِ رنگیِ چارت برای تنظیماتِ کاربر

ALTER TABLE settings ADD COLUMN theme TEXT NOT NULL DEFAULT 'dark';
