-- TASHKILOTLARGA YO'NALTIRISHNI BAZADAN OLIB TASHLASH.
--
-- ── NIMA BO'LGAN ──────────────────────────────────────────────────────
--
-- `20261118120000_organizations_routing` migratsiyasi 2026-11-18 da
-- PRODDA QO'LLANGAN, keyin esa kod `ea3ac31 Revert "Murojaatlarni
-- tashkilotlarga yo'naltirish"` bilan QAYTARILGAN. Revert
-- `schema.prisma` ni va modul kodini tozalagan, lekin BAZAGA
-- TEGMAGAN — jadvallar, ustunlar va enum qiymati o'sha yerda qolib
-- ketgan. Natijada `prisma migrate status` "local migration history
-- and the migrations table are different" deb ogohlantirib turardi.
--
-- ⚠️ MIGRATSIYA YOZUVI O'CHIRILMAYDI, USTIGA YANGISI YOZILADI:
-- `_prisma_migrations` — bajarilgan ishlar JURNALI va undan qator
-- o'chirish "bu hech qachon bo'lmagan" degan YOLG'ON yozib
-- qo'yardi. O'sha migratsiyaning fayli ham git'dan TIKLANGAN
-- (bayt-bayt, checksum mos kelishi uchun) — ya'ni jurnal va papka
-- endi bir xil narsani aytadi.
--
-- ── NIMA UCHUN O'CHIRISH XAVFSIZ ──────────────────────────────────────
--
-- ⚠️ QO'LLASHDAN OLDIN TEKSHIRILGAN (2026-12-12):
--   organizations            → 0 qator
--   organization_routes      → 0 qator
--   users.organization_id    → 0 ta to'ldirilgan
--   issues.organization_id   → 0 ta to'ldirilgan
--   users.scope_kind = 'org' → 0 qator
-- Ya'ni funksiya ishlatilmagan va o'chirilayotgan joyda HECH QANDAY
-- ma'lumot yo'q. Agar kelajakda bu funksiya qaytarilsa, u YANGI
-- migratsiya bilan qaytadi — bu faylga tegilmaydi.
--
-- ⚠️ QO'LLASH USULI (muhim):
--   psql "$DATABASE_URL" --single-transaction -v ON_ERROR_STOP=1 \
--     -f prisma/migrations/20261212100000_revert_organizations_routing/migration.sql
--   npx prisma migrate resolve --applied 20261212100000_revert_organizations_routing
-- `--single-transaction` MAJBURIY: pastdagi 4-bo'lim o'rtasida
-- uzilsa, `users.scope_kind` ustuni turi yo'q holatda qolib,
-- HECH KIM panelga kira olmasdi.

-- ── TARTIB: AVVAL USTUNLAR, KEYIN JADVALLAR ──────────────────────────
--
-- ⚠️ BU TARTIB MAJBURIY VA UNI ALMASHTIRIB BO'LMAYDI. `users` va
-- `issues` dagi `organization_id` ustunlari `organizations` ga TASHQI
-- KALIT bilan bog'langan. Jadval oldin o'chirilsa, PostgreSQL rad
-- etadi:
--
--   ERROR: cannot drop table organizations because other objects
--   depend on it
--   DETAIL: constraint users_organization_id_fkey on table users
--   depends on table organizations
--
-- ⚠️ `DROP TABLE ... CASCADE` BILAN HAL QILINMAYDI, garchi u ishlagan
-- bo'lardi: `CASCADE` tashqi kalitni olib tashlaydi, lekin
-- USTUNNING O'ZINI qoldiradi — natijada `users` da bog'lanishi yo'q,
-- hech qachon to'ldirilmaydigan va `schema.prisma` bilmaydigan
-- ustun qolib ketardi. Ya'ni drift tozalanmagan bo'lardi.
-- Ustunni o'chirish esa tashqi kalitni ham, indeksni ham O'ZI
-- olib ketadi.

-- ── 1. `users` DAGI USTUNLAR ─────────────────────────────────────────
--
-- ⚠️ INDEKS VA TASHQI KALIT ALOHIDA O'CHIRILMAYDI: PostgreSQL ustun
-- bilan birga ularni O'ZI olib tashlaydi. Alohida yozilsa, nomi
-- bir harf farq qilganda migratsiya yiqilardi.
ALTER TABLE "users" DROP COLUMN IF EXISTS "organization_id";
ALTER TABLE "users" DROP COLUMN IF EXISTS "must_change_password";

-- ── 2. `issues` DAGI USTUNLAR ────────────────────────────────────────
ALTER TABLE "issues" DROP COLUMN IF EXISTS "organization_id";
ALTER TABLE "issues" DROP COLUMN IF EXISTS "org_done_at";
ALTER TABLE "issues" DROP COLUMN IF EXISTS "org_done_by";

-- ── 3. JADVALLAR ─────────────────────────────────────────────────────
--
-- ⚠️ `organization_routes` BIRINCHI: u `organizations` ga tashqi
-- kalit bilan bog'langan (`organization_routes_organization_id_fkey`).
-- Uning `created_by` kaliti `users` ga ishora qiladi, lekin u
-- jadval bilan birga ketadi.
DROP TABLE IF EXISTS "organization_routes";
DROP TABLE IF EXISTS "organizations";

-- ── 4. `ScopeKind` ENUM'IDAN 'org' QIYMATI ───────────────────────────
--
-- ⚠️ PostgreSQL'DA ENUM QIYMATINI O'CHIRISH YO'LI YO'Q
-- (`ALTER TYPE ... DROP VALUE` mavjud emas) — turni QAYTA yasash
-- kerak. Shuning uchun quyidagi besh qadam.
--
-- ⚠️ USTUN STANDART QIYMATI AVVAL OLINADI: u eski turga ishora
-- qiladi va `ALTER COLUMN ... TYPE` uni ko'chira olmay xato
-- berardi. Oxirida AYNI qiymat qaytariladi
-- (`'district'::"ScopeKind"` — o'zgarmaydi).
ALTER TABLE "users" ALTER COLUMN "scope_kind" DROP DEFAULT;

ALTER TYPE "ScopeKind" RENAME TO "ScopeKind_old";

CREATE TYPE "ScopeKind" AS ENUM ('province', 'district');

ALTER TABLE "users"
  ALTER COLUMN "scope_kind" TYPE "ScopeKind"
  USING ("scope_kind"::text::"ScopeKind");

ALTER TABLE "users" ALTER COLUMN "scope_kind" SET DEFAULT 'district';

DROP TYPE "ScopeKind_old";
