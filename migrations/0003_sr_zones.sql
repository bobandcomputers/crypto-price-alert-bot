-- نواحیِ S/R روی چارتِ /price — خاموش/روشن در «⚙️ تنظیمات» (پیش‌فرض: روشن)
ALTER TABLE settings ADD COLUMN sr_zones INTEGER NOT NULL DEFAULT 1;
