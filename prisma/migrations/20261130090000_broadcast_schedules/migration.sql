-- TAKRORIY TARQATMA — QOIDA, YUBORILGAN XABAR EMAS
--
-- ⚠️ `broadcasts` GA QO'SHILMADI: u append-only dalil va
-- takrorlanish o'sha qatorga yozilsa, har aylanishda uning
-- sonlari qayta yozilardi — "kecha nechta odam oldi" degan
-- savolga javob yo'qolardi.
CREATE TYPE "BroadcastRepeat" AS ENUM ('hourly', 'daily', 'weekly');

CREATE TABLE "broadcast_schedules" (
  "id"              TEXT NOT NULL,
  "title"           TEXT,

  "audience"        "BroadcastAudience" NOT NULL,
  "mode"            "BroadcastMode" NOT NULL,
  "text"            TEXT,
  "from_chat_id"    TEXT,
  "source_message_id" TEXT,

  "district_id"     TEXT,
  "mahalla_id"      TEXT,
  "active_days"     INTEGER,
  "chat_ids"        TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],

  "parse_mode"      "BroadcastParseMode" NOT NULL DEFAULT 'plain',
  "disable_preview" BOOLEAN NOT NULL DEFAULT true,
  "silent"          BOOLEAN NOT NULL DEFAULT false,
  "pin_message"     BOOLEAN NOT NULL DEFAULT false,
  "buttons"         JSONB,

  "repeat"          "BroadcastRepeat" NOT NULL,
  -- ⚠️ "HH:MM", TOSHKENT devor-soati bo'yicha.
  "times"           TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  -- ⚠️ 0 = yakshanba … 6 = shanba.
  "weekdays"        INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "minute"          INTEGER DEFAULT 0,

  "starts_at"       TIMESTAMP(3),
  "ends_at"         TIMESTAMP(3),
  "is_active"       BOOLEAN NOT NULL DEFAULT true,

  "next_run_at"     TIMESTAMP(3),
  "last_run_at"     TIMESTAMP(3),
  "run_count"       INTEGER NOT NULL DEFAULT 0,
  "last_error"      TEXT,

  "created_by"      TEXT NOT NULL,
  "created_at"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"      TIMESTAMP(3) NOT NULL,

  CONSTRAINT "broadcast_schedules_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "broadcast_schedules"
  ADD CONSTRAINT "broadcast_schedules_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "broadcast_schedules"
  ADD CONSTRAINT "broadcast_schedules_district_id_fkey"
  FOREIGN KEY ("district_id") REFERENCES "districts"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "broadcast_schedules"
  ADD CONSTRAINT "broadcast_schedules_mahalla_id_fkey"
  FOREIGN KEY ("mahalla_id") REFERENCES "mahallas"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- ⚠️ JOB HAR DAQIQADA SO'RAYDI: indekssiz u butun jadvalni
-- aylanib chiqardi.
CREATE INDEX "broadcast_schedules_is_active_next_run_at_idx"
  ON "broadcast_schedules"("is_active", "next_run_at");

-- ⚠️ TARQATMA QAYSI QOIDADAN KELGANI: "nega bu xabar yana ketdi"
-- degan savolga javob aynan shu havolada.
ALTER TABLE "broadcasts" ADD COLUMN "schedule_id" TEXT;

-- ⚠️ QOIDA O'CHIRILSA HAVOLA UZILADI, TARQATMA QOLADI: u —
-- yuborilgan xabar dalili.
ALTER TABLE "broadcasts"
  ADD CONSTRAINT "broadcasts_schedule_id_fkey"
  FOREIGN KEY ("schedule_id") REFERENCES "broadcast_schedules"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "broadcasts_schedule_id_idx" ON "broadcasts"("schedule_id");
