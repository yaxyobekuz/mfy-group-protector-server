-- IJROCHI QOIDASI MFY DARAJASIDAN TUMAN DARAJASIGA KO'CHADI.
--
-- ⚠️ MFY DARAJASIDAGI JADVAL O'LCHOVI AMALDA TO'LDIRILMASDI:
-- 878 MFY × 22 eng aniq yo'nalish ≈ 19 000 katakcha. To'ldirilmagan
-- katakcha avtomatik taqsimotni JIMGINA o'chiradi — murojaat
-- ijrochisiz navbatda qoladi va panelda hammasi joyidek ko'rinadi.
-- Tuman darajasida jadval 16 × 22 bo'ladi.

CREATE TABLE "district_assignees" (
  "id"          TEXT NOT NULL,
  "district_id" TEXT NOT NULL,
  "category_id" TEXT NOT NULL,
  "user_id"     TEXT NOT NULL,
  "sla_hours"   INTEGER,
  "is_active"   BOOLEAN NOT NULL DEFAULT true,
  "created_by"  TEXT,
  "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP(3) NOT NULL,

  CONSTRAINT "district_assignees_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "district_assignees_district_id_category_id_key"
  ON "district_assignees"("district_id", "category_id");

CREATE INDEX "district_assignees_user_id_idx" ON "district_assignees"("user_id");
CREATE INDEX "district_assignees_category_id_idx" ON "district_assignees"("category_id");

ALTER TABLE "district_assignees"
  ADD CONSTRAINT "district_assignees_district_id_fkey"
  FOREIGN KEY ("district_id") REFERENCES "districts"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "district_assignees"
  ADD CONSTRAINT "district_assignees_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "issue_categories"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "district_assignees"
  ADD CONSTRAINT "district_assignees_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "district_assignees"
  ADD CONSTRAINT "district_assignees_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- ⚠️ ESKI QOIDALAR TASHLANMAYDI, KO'CHIRILADI: ma'muriyat ularni
-- qo'lda to'ldirgan va "jadval bo'shab qoldi" degan holat ishni
-- boshidan boshlashga majbur qilardi.
--
-- ⚠️ BITTA TUMANDA BIR XIL YO'NALISHGA BIR NECHTA MFY QOIDASI
-- BO'LISHI MUMKIN va yangi kalit ularning faqat BITTASINI
-- sig'diradi. Shuning uchun ENG OXIRGI yozilgani olinadi
-- (`updated_at DESC`): u ma'muriyatning eng yangi qarori.
INSERT INTO "district_assignees"
  ("id", "district_id", "category_id", "user_id", "sla_hours",
   "is_active", "created_by", "created_at", "updated_at")
SELECT DISTINCT ON (m."district_id", a."category_id")
  a."id",
  m."district_id",
  a."category_id",
  a."user_id",
  a."sla_hours",
  a."is_active",
  a."created_by",
  a."created_at",
  a."updated_at"
FROM "mahalla_assignees" a
JOIN "mahallas" m ON m."id" = a."mahalla_id"
ORDER BY m."district_id", a."category_id", a."updated_at" DESC;

-- ⚠️ ESKI JADVAL O'CHIRILADI, QOLDIRILMAYDI: ikkisi birga turganda
-- "qaysi biri ishlayapti" degan savol paydo bo'lardi va `resolve`
-- bittasini o'qib, ma'muriyat ikkinchisini to'ldirib yurardi.
DROP TABLE "mahalla_assignees";
