-- کانسولیدیشنِ خودکارِ واچ‌لیست — پیش‌فرض روشن
ALTER TABLE settings ADD COLUMN cons_auto INTEGER NOT NULL DEFAULT 1;
