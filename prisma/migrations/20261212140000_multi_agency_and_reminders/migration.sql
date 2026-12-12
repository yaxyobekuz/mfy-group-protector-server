-- Phase 1A: multi-agency signal grouping, group reply tracking, pin capability, broadcast reminders/media, atomic issue public_no sequence
ALTER TABLE "group_signals" ADD COLUMN IF NOT EXISTS "group_key" TEXT;
ALTER TABLE "group_signals" ADD COLUMN IF NOT EXISTS "is_duplicate" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "group_signals_group_key_idx" ON "group_signals"("group_key");

ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "signal_group_key" TEXT;
ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "group_reply_sent_at" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "issues_signal_group_key_idx" ON "issues"("signal_group_key");
CREATE INDEX IF NOT EXISTS "issues_source_occurred_at_idx" ON "issues"("source", "occurred_at");
CREATE INDEX IF NOT EXISTS "issues_reject_pending_idx" ON "issues"("reject_pending");

ALTER TABLE "telegram_groups" ADD COLUMN IF NOT EXISTS "can_pin_messages" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "category_id" TEXT;
ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "template_key" TEXT;
ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "media_type" TEXT;
ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "media_path" TEXT;
ALTER TABLE "broadcasts" ADD COLUMN IF NOT EXISTS "media_name" TEXT;

CREATE SEQUENCE IF NOT EXISTS issue_public_no_seq;
SELECT setval(
  'issue_public_no_seq',
  GREATEST(
    COALESCE((SELECT MAX(CAST(SUBSTRING(public_no FROM 5) AS INTEGER)) FROM issues WHERE public_no ~ '^MFY-[0-9]+$'), 0),
    1
  ),
  true
);
