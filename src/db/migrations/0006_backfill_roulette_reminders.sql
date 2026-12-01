-- Only schedule future reminders for each Telegram user's most recent spin.
-- Already-available spins are not messaged retroactively.
INSERT INTO "bot_deliveries" ("key", "telegram_id", "kind", "spin_id", "available_at")
SELECT 'roulette:' || latest.id::text, u.telegram_id, 'roulette', latest.id, latest.created_at + interval '24 hours'
FROM (
  SELECT DISTINCT ON (user_id) id, user_id, created_at
  FROM roulette_spins ORDER BY user_id, created_at DESC, id DESC
) latest
JOIN users u ON u.id = latest.user_id
WHERE u.telegram_id IS NOT NULL AND latest.created_at + interval '24 hours' > now()
ON CONFLICT ("key") DO NOTHING;
