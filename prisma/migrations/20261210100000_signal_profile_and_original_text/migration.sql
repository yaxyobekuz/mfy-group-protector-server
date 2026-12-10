-- Additive nullable columns for signal author profile and verbatim original text
ALTER TABLE "group_messages" ADD COLUMN IF NOT EXISTS "sender_username" TEXT;
ALTER TABLE "group_messages" ADD COLUMN IF NOT EXISTS "reply_to_message_id" TEXT;

ALTER TABLE "group_signals" ADD COLUMN IF NOT EXISTS "sender_username" TEXT;
ALTER TABLE "group_signals" ADD COLUMN IF NOT EXISTS "sender_phone" TEXT;
ALTER TABLE "group_signals" ADD COLUMN IF NOT EXISTS "original_text" TEXT;
