-- TASDIQLASH OQIMIDAGI XODIM USTUNLARIGA TASHQI KALIT.
--
-- ── NIMA BO'LGAN ──────────────────────────────────────────────────────
--
-- `20261210120000_approvals_and_reject_pending` migratsiyasi
-- `group_signals` va `issues` ga "kim so'radi / kim ko'rib chiqdi"
-- ustunlarini qo'shgan, lekin ularga TASHQI KALIT qo'shishni
-- o'tkazib yuborgan. `schema.prisma` esa relation'ni to'liq e'lon
-- qiladi (`onDelete: SetNull` bilan) — natijada sxema va baza
-- ajralib qolgan va `prisma migrate diff` to'rtta "Added foreign
-- key" farqini ko'rsatib turardi.
--
-- ⚠️ BU SHUNCHAKI "TOZALIK" EMAS, TIRIK XATO: FK bo'lmaganda
-- `ON DELETE SET NULL` ISHLAMAYDI. Xodim o'chirilganda uning id si
-- bu ustunlarda QOLIB ketardi va panel "kim tasdiqlagan" degan
-- savolga mavjud bo'lmagan xodimning id si bilan javob berardi —
-- Prisma esa relation'ni o'qiganda `null` qaytarib, "tasdiqlanmagan"
-- degan YOLG'ON ko'rinish berardi.
--
-- ── NIMA UCHUN XAVFSIZ ────────────────────────────────────────────────
--
-- ⚠️ QO'LLASHDAN OLDIN YETIM QIYMATLAR SANALGAN (2026-12-12):
--   group_signals.dismiss_requested_by  → 202 ta to'ldirilgan, 0 yetim
--   group_signals.dismiss_reviewed_by   → 502 ta to'ldirilgan, 0 yetim
--   issues.reject_requested_by          →   1 ta to'ldirilgan, 0 yetim
--   issues.reject_reviewed_by           →   3 ta to'ldirilgan, 0 yetim
-- Ya'ni mavjud 708 ta qiymatning HAMMASI haqiqiy `users.id` ga
-- ishora qiladi va cheklov tekshiruvi hech bir qatorni rad etmaydi.
--
-- ⚠️ YETIM QATOR BO'LGANIDA MIGRATSIYA YIQILARDI va bu TO'G'RI
-- xulq: yetim qiymatni jimgina `NULL` ga aylantirish "bu signalni
-- kim rad etgan" degan ma'lumotni YO'Q qilardi. O'shanda qaror
-- odam tomonidan qabul qilinishi kerak.
--
-- ⚠️ `ON DELETE SET NULL` — `schema.prisma` dagi `onDelete:
-- SetNull` bilan AYNI. `CASCADE` bo'lsa, xodim o'chirilganda
-- uning ko'rib chiqqan SIGNALLARI ham o'chib ketardi — ya'ni
-- ma'muriyat tarixi xodim bilan birga yo'qolardi.
--
-- ⚠️ `ON UPDATE CASCADE` — Prisma'ning standarti (`cuid()` kaliti
-- hech qachon o'zgarmaydi, lekin sxema bilan AYNI bo'lishi kerak:
-- aks holda `migrate diff` farqni KO'RSATIB turardi va bu
-- migratsiyaning maqsadi bajarilmasdi).

ALTER TABLE "group_signals"
  ADD CONSTRAINT "group_signals_dismiss_requested_by_fkey"
  FOREIGN KEY ("dismiss_requested_by") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "group_signals"
  ADD CONSTRAINT "group_signals_dismiss_reviewed_by_fkey"
  FOREIGN KEY ("dismiss_reviewed_by") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "issues"
  ADD CONSTRAINT "issues_reject_requested_by_fkey"
  FOREIGN KEY ("reject_requested_by") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "issues"
  ADD CONSTRAINT "issues_reject_reviewed_by_fkey"
  FOREIGN KEY ("reject_reviewed_by") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
