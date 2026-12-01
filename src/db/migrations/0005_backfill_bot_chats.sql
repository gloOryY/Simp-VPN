-- Preserve known Telegram users when enabling bot notifications. Telegram may
-- still reject delivery if the user has never started or has blocked the bot.
INSERT INTO "bot_chats" ("telegram_id")
SELECT "telegram_id" FROM "users" WHERE "telegram_id" IS NOT NULL
ON CONFLICT ("telegram_id") DO NOTHING;
