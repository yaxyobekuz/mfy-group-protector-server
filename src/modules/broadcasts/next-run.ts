/**
 * TAKRORIY TARQATMANING KEYINGI VAQTI.
 *
 * ⚠️ SOF FUNKSIYA, XIZMATDAN AJRATILGAN: hisob nozik (zona, hafta
 * kuni, kun chegarasi) va uni yuborish sikli ichida yozish uni
 * tekshirib bo'lmaydigan qilardi — xatosi esa faqat "e'lon
 * noto'g'ri vaqtda chiqdi" degan shikoyat bilan bilinardi.
 *
 * ── ZONA — ENG KO'P XATO QILINADIGAN JOY ──────────────────────
 *
 * ⚠️ `getHours()` ISHLATILMAYDI (CLAUDE.md dagi umumiy qoida): u
 * ishlayotgan muhitning zonasini beradi va konteynerda UTC
 * bo'ladi. Ya'ni xodim "soat 9:00" deb qo'ygan e'lon serverda
 * 14:00 da chiqardi — va buni faqat aholi sezardi.
 *
 * ⚠️ TOSHKENT — DOIMIY `+5`: O'zbekistonda yozgi vaqt YO'Q, ya'ni
 * siljish yil bo'yi o'zgarmaydi va `Intl` ga murojaat qilish
 * kerak emas.
 */

const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC vaqtni Toshkent devor-soatiga ko'chiradi. */
const toLocal = (date: Date): Date => new Date(date.getTime() + TASHKENT_OFFSET_MS);

/** Toshkent devor-soatidan UTC ga qaytaradi. */
const toUtc = (local: Date): Date => new Date(local.getTime() - TASHKENT_OFFSET_MS);

/**
 * `"HH:MM"` ni kun boshidan o'tgan daqiqaga aylantiradi.
 *
 * ⚠️ YAROQSIZ QIYMAT TASHLANADI, XATO OTILMAYDI: bitta buzuq
 * satr butun qoidani ishlamay qoldirardi — holbuki qolgan
 * vaqtlar to'g'ri bo'lishi mumkin. Bo'sh natija esa
 * chaqiruvchida tekshiriladi.
 */
export const parseTime = (value: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);

  if (hours > 23 || minutes > 59) return null;

  return hours * 60 + minutes;
};

export interface RepeatRule {
  repeat: "hourly" | "daily" | "weekly";
  /** `"HH:MM"` — Toshkent vaqti. `daily` va `weekly` uchun. */
  times: string[];
  /** 0 = yakshanba … 6 = shanba. Faqat `weekly`. */
  weekdays: number[];
  /** Har soatning qaysi daqiqasida. Faqat `hourly`. */
  minute: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
}

/**
 * KEYINGI ISHGA TUSHISH VAQTI (UTC) — yoki `null`, agar qoida
 * tugagan bo'lsa.
 *
 * ⚠️ `after` DAN QAT'IY KEYIN: teng bo'lsa, job ayni vaqtni
 * qayta-qayta olib, xabar bir necha marta ketardi.
 *
 * ⚠️ `startsAt` HISOBGA OLINADI: "ertadan boshlab har kuni"
 * degan qoida bugun chiqib ketmasligi kerak.
 */
export const nextRunAt = (rule: RepeatRule, after: Date): Date | null => {
  /**
   * ⚠️ BOSHLANISH VAQTIGACHA KUTILADI: `after` dan emas, ikkisining
   * KATTAROG'IDAN hisoblanadi.
   */
  const from =
    rule.startsAt && rule.startsAt.getTime() > after.getTime() ? rule.startsAt : after;

  const candidate =
    rule.repeat === "hourly"
      ? nextHourly(rule, from)
      : rule.repeat === "daily"
        ? nextDaily(rule, from)
        : nextWeekly(rule, from);

  if (!candidate) return null;

  // ⚠️ MUDDAT TUGAGAN BO'LSA — `null`: qoida o'zi to'xtaydi va
  // uni qo'lda o'chirish kerak emas.
  if (rule.endsAt && candidate.getTime() > rule.endsAt.getTime()) return null;

  return candidate;
};

/**
 * HAR SOAT.
 *
 * ⚠️ DAQIQA BO'YICHA: "har soat" degani "hozirdan bir soat keyin"
 * emas, "har soatning 15-daqiqasida" — aks holda yuborish vaqti
 * asta-sekin siljib ketardi (har aylanishda bir necha soniya
 * qo'shilib).
 */
const nextHourly = (rule: RepeatRule, from: Date): Date => {
  const minute = Math.min(Math.max(rule.minute ?? 0, 0), 59);

  const local = toLocal(from);

  const slot = new Date(local.getTime());
  slot.setUTCMinutes(minute, 0, 0);

  if (slot.getTime() <= local.getTime()) {
    slot.setTime(slot.getTime() + 60 * MINUTE_MS);
  }

  return toUtc(slot);
};

/** Kun boshidagi (00:00) Toshkent vaqtini qaytaradi. */
const startOfLocalDay = (local: Date): Date => {
  const day = new Date(local.getTime());
  day.setUTCHours(0, 0, 0, 0);
  return day;
};

/**
 * HAR KUNI — BIR NECHA VAQTDA.
 *
 * ⚠️ VAQTLAR TARTIBLANADI: xodim ularni istalgan tartibda
 * kiritishi mumkin ("18:00, 09:00") va tartibsiz ro'yxatda
 * "birinchi kelgani" noto'g'ri bo'lardi.
 */
const nextDaily = (rule: RepeatRule, from: Date): Date | null => {
  const minutes = rule.times
    .map(parseTime)
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);

  if (minutes.length === 0) return null;

  const local = toLocal(from);
  const today = startOfLocalDay(local);
  const sinceMidnight = local.getTime() - today.getTime();

  for (const minute of minutes) {
    const slot = today.getTime() + minute * MINUTE_MS;
    if (slot > today.getTime() + sinceMidnight) return toUtc(new Date(slot));
  }

  // ⚠️ BUGUNGI HAMMA VAQT O'TGAN — ERTAGA, ENG ERTASIGA.
  return toUtc(new Date(today.getTime() + DAY_MS + minutes[0]! * MINUTE_MS));
};

/**
 * HAFTANING TANLANGAN KUNLARIDA.
 *
 * ⚠️ 14 KUN OLDINGA QARALADI, 7 EMAS: hafta kunlari va vaqtlar
 * birga tekshiriladi va bugungi kun ro'yxatda bo'lsa-yu, uning
 * hamma vaqti o'tgan bo'lsa, javob KEYINGI haftada bo'lishi
 * mumkin. Ikki hafta har holatni qoplaydi.
 */
const nextWeekly = (rule: RepeatRule, from: Date): Date | null => {
  const minutes = rule.times
    .map(parseTime)
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);

  const days = [...new Set(rule.weekdays)].filter((day) => day >= 0 && day <= 6);

  if (minutes.length === 0 || days.length === 0) return null;

  const local = toLocal(from);
  const today = startOfLocalDay(local);

  for (let offset = 0; offset <= 14; offset += 1) {
    const day = new Date(today.getTime() + offset * DAY_MS);

    // ⚠️ `getUTCDay()`: `day` allaqachon Toshkent vaqtiga
    // ko'chirilgan va uning "UTC" maydonlari devor-soatini beradi.
    if (!days.includes(day.getUTCDay())) continue;

    for (const minute of minutes) {
      const slot = day.getTime() + minute * MINUTE_MS;
      if (slot > local.getTime()) return toUtc(new Date(slot));
    }
  }

  return null;
};

/**
 * QOIDA MAZMUNAN TO'G'RIMI — PANEL VA SERVER UCHUN.
 *
 * ⚠️ XATO MATNI QAYTARILADI, `boolean` EMAS: "qoida noto'g'ri"
 * degan xabar bilan xodim nima qilishni bilmasdi.
 */
export const validateRepeat = (rule: RepeatRule): string | null => {
  if (rule.repeat === "hourly") {
    if (rule.minute !== null && (rule.minute < 0 || rule.minute > 59)) {
      return "Daqiqa 0 dan 59 gacha bo'lishi kerak";
    }
    return null;
  }

  const parsed = rule.times.map(parseTime);

  if (parsed.length === 0) {
    return "Kamida bitta vaqt kiriting (masalan 09:00)";
  }

  if (parsed.some((value) => value === null)) {
    return "Vaqt «SS:DD» ko'rinishida bo'lishi kerak (masalan 09:00)";
  }

  /**
   * ⚠️ TAKRORLANGAN VAQT RAD ETILADI: "09:00, 09:00" bo'lsa,
   * hisob bir vaqtni ikki marta qaytarmaydi (saralangan ro'yxatda
   * birinchisi olinadi), lekin xodim ikki marta yuboriladi deb
   * o'ylab yurardi.
   */
  if (new Set(parsed).size !== parsed.length) {
    return "Bir xil vaqt ikki marta kiritilgan";
  }

  if (rule.repeat === "weekly" && rule.weekdays.length === 0) {
    return "Kamida bitta hafta kunini tanlang";
  }

  return null;
};
