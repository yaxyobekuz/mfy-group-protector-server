-- REKLAMA (INTERSTITIAL) — KIRISHDA CHIQADIGAN TO'LIQ EKRANLI SURAT
--
-- ⚠️ `announcements` GA USTUN QO'SHILMADI: e'lon — fuqaro O'ZI
-- borib o'qiydigan ro'yxat yozuvi, reklama esa so'ralmagan holda
-- EKRANNI TO'SIB chiqadigan bitta surat. Bitta jadvalda bo'lsa,
-- maydonlarning yarmi har ikki holatda bo'sh qolardi va e'lon
-- yozayotgan xodim "bu ekranni to'sadimi" degan savolga har safar
-- javob berishga majbur bo'lardi.

CREATE TYPE "PromoConfettiTrigger" AS ENUM ('open', 'action');

CREATE TABLE "promos" (
  "id"                   TEXT NOT NULL,

  -- ⚠️ PANELDAGI NOM — fuqaroga ko'rinmaydi, lekin MAJBURIY:
  -- ro'yxatda o'nlab reklamani faqat eskiz surati bilan ajratib
  -- bo'lmasdi.
  "title"                TEXT NOT NULL,

  -- 9:16 surat — `/uploads/` ostidagi yo'l.
  "image_path"           TEXT NOT NULL,

  -- ⚠️ IKKALASI HAM IXTIYORIY: yorliq bor + havola yo'q → tugma
  -- shunchaki yopadi; yorliq yo'q → tugma umuman chizilmaydi.
  "action_label"         TEXT,
  "action_url"           TEXT,

  -- ⚠️ QORALAMA STANDART: tasodifan yaratilgan reklama darhol
  -- butun aholining ekranini to'sib qo'ymasin.
  "is_active"            BOOLEAN NOT NULL DEFAULT false,

  "starts_at"            TIMESTAMP(3),
  "ends_at"              TIMESTAMP(3),

  "sort_order"           INTEGER NOT NULL DEFAULT 0,

  -- ── CONFETTI ─────────────────────────────────────────────────
  "confetti_enabled"     BOOLEAN NOT NULL DEFAULT false,
  "confetti_count"       INTEGER NOT NULL DEFAULT 90,
  "confetti_duration_ms" INTEGER NOT NULL DEFAULT 2600,
  "confetti_colors"      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "confetti_trigger"     "PromoConfettiTrigger" NOT NULL DEFAULT 'open',

  -- ⚠️ "OT VA UNUT" KO'RSATKICHLARI, hisobot emas: har ko'rish
  -- uchun qator yozilsa, jadval kuniga o'n minglab qator o'sardi.
  "view_count"           INTEGER NOT NULL DEFAULT 0,
  "click_count"          INTEGER NOT NULL DEFAULT 0,

  "created_by"           TEXT NOT NULL,
  "created_at"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"           TIMESTAMP(3) NOT NULL,

  CONSTRAINT "promos_pkey" PRIMARY KEY ("id")
);

-- ⚠️ INDEKS: faol reklama ilova HAR OCHILGANDA so'raladi (eng
-- tez-tez takrorlanadigan so'rov) va indekssiz u butun jadvalni
-- skanerlab o'tardi.
CREATE INDEX "promos_is_active_sort_order_idx" ON "promos"("is_active", "sort_order");
