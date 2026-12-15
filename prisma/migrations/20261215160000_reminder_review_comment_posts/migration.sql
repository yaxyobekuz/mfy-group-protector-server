ALTER TABLE "broadcasts" ADD COLUMN "review_state" TEXT, ADD COLUMN "reviewed_by" TEXT, ADD COLUMN "reviewed_at" TIMESTAMP(3), ADD COLUMN "review_note" TEXT;
CREATE INDEX "broadcasts_district_id_review_state_idx" ON "broadcasts"("district_id","review_state");
ALTER TABLE "issue_comments" ADD COLUMN "delivery" TEXT, ADD COLUMN "reply_to_id" TEXT, ADD COLUMN "incoming_key" TEXT;
CREATE UNIQUE INDEX "issue_comments_incoming_key_key" ON "issue_comments"("incoming_key");
CREATE TABLE "comment_posts" (
 "chat_id" TEXT NOT NULL, "message_id" TEXT NOT NULL, "sender_id" TEXT NOT NULL, "comment_id" TEXT NOT NULL,
 PRIMARY KEY ("chat_id","message_id"),
 FOREIGN KEY ("comment_id") REFERENCES "issue_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "comment_posts_comment_id_idx" ON "comment_posts"("comment_id");
