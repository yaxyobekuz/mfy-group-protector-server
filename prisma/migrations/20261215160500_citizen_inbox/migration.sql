ALTER TABLE "issue_comments" ADD COLUMN "read_by" TEXT[] DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "issue_comments_reply_to_id_created_at_idx" ON "issue_comments"("reply_to_id","created_at");
