-- KICHIK YO'NALISHLARGA O'Z BELGISI.
--
-- ⚠️ SEED BOLAGA OTANING KALITINI KO'CHIRARDI: "Elektr energiyasi",
-- "Tabiiy gaz", "Kanalizatsiya" va "Issiqlik ta'minoti" ning
-- hammasida `water` (suv tomchisi) turardi. Boshqaruv panelida
-- yo'nalish nomi endi YAKKA ko'rsatiladi ("Kommunal xizmatlar →
-- Elektr energiyasi" emas, "Elektr energiyasi") va o'shanda yonidagi
-- suv tomchisi ochiqdan-ochiq xato bo'lib ko'rinadi.
--
-- ⚠️ SEED BUNI TUZATA OLMAYDI: kichik yo'nalishlarning `update`
-- bloki faqat `parentId` ni to'g'rilaydi — nom, rang va belgi
-- PANELDA o'zgartirilgan bo'lishi mumkin va seed ularni qaytarib
-- yozmasligi kerak. Ya'ni mavjud bazalarda belgi faqat migratsiya
-- bilan tuzatiladi.
--
-- ⚠️ ESKI QIYMAT SHARTI (`AND icon = '...'`) — MA'MURIYAT QARORINI
-- SAQLAYDI: agar xodim panelda belgini allaqachon o'zgartirgan
-- bo'lsa, qator TEGILMAYDI. Shartsiz `UPDATE` uning tanlovini
-- jimgina bosib yozardi.
--
-- ⚠️ NOM BO'YICHA: `IssueCategory.name` yagona (`@unique`) va
-- id'lar har o'rnatishda boshqa.

UPDATE "issue_categories" SET "icon" = 'power' WHERE "name" = 'Elektr energiyasi'      AND "icon" = 'water';
UPDATE "issue_categories" SET "icon" = 'gas'   WHERE "name" = 'Tabiiy gaz'             AND "icon" = 'water';
UPDATE "issue_categories" SET "icon" = 'sewer' WHERE "name" = 'Kanalizatsiya'          AND "icon" = 'water';
UPDATE "issue_categories" SET "icon" = 'heat'  WHERE "name" = 'Issiqlik ta''minoti'    AND "icon" = 'water';

UPDATE "issue_categories" SET "icon" = 'school' WHERE "name" = 'Ta''lim'               AND "icon" = 'social';
UPDATE "issue_categories" SET "icon" = 'health' WHERE "name" = 'Sog''liqni saqlash'    AND "icon" = 'social';
UPDATE "issue_categories" SET "icon" = 'work'   WHERE "name" = 'Bandlik'               AND "icon" = 'social';

UPDATE "issue_categories" SET "icon" = 'lamp'      WHERE "name" = 'Ko''cha yoritish tizimi' AND "icon" = 'road';
UPDATE "issue_categories" SET "icon" = 'tree'      WHERE "name" = 'Obodonlashtirish'        AND "icon" = 'road';
UPDATE "issue_categories" SET "icon" = 'transport' WHERE "name" = 'Jamoat transporti'       AND "icon" = 'road';

-- ⚠️ "Ichimlik suvi" (`water`), "Chiqindilar" (`trash`), "Ijtimoiy
-- himoya" (`social`) va "Avtomobil yo'llari" (`road`) TEGILMAYDI:
-- ularda otaning belgisi AYNAN to'g'ri keladi.
