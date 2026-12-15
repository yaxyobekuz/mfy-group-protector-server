/**
 * BOSHLANG'ICH MA'LUMOT.
 *
 * ⚠️ IDEMPOTENT: qayta ishga tushirsa hech narsa buzilmaydi
 * (`upsert`). Seed'ni "bir marta ishlatiladi" deb yozish amalda
 * doim buziladi — deploy skripti uni har chiqarishda chaqiradi.
 *
 * ⚠️ `owner` FAQAT SHU YERDA yaratiladi, panel orqali emas
 * (`users.service.ts#create` uni rad etadi). Aks holda admin o'ziga
 * owner yasab, butun ruxsat tizimini aylanib o'tardi.
 *
 * ⚠️ DEMO TUMAN/MFY YARATILMAYDI. Ularni seed'ga qo'yish vasvasasi
 * bor ("tizim bo'sh ko'rinmasin"), lekin o'sha qatorlar ishlab
 * chiqarishga ham tushib, haqiqiy ma'lumot orasida chalkashlik
 * berardi. Faqat KATEGORIYALAR yaratiladi: ularsiz botdagi oqim
 * umuman BOSHLANMAYDI.
 */

import * as argon2 from "argon2";

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** `auth.service.ts` dagi bilan AYNI parametrlar. */
const ARGON_OPTIONS: argon2.Options = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};

/**
 * MFY MUROJAATLARINING ODATIY TOIFALARI.
 *
 * ⚠️ BU RO'YXAT HAQIQIY MUROJAATLARDAN: AI prompt'idagi misollar
 * bilan AYNI toifalar (`signal-ai.constants.ts`). Ikkisi mos
 * kelmasa, AI topgan signalni biriktirishda mos kategoriya
 * topilmasdi.
 */
const CATEGORIES = [
  {
    name: "Ichki ishlar (Xavfsizlik)",
    orgName: "Shahar va tuman ichki ishlar boʻlimi",
    color: "#ef4444",
    description: "Huquqbuzarlik, jamoat tartibi va xavfsizlik masalalari",
    sortOrder: 10,
    icon: "shield",
    slaHours: 12,
  },
  {
    name: "Elektr energiyasi",
    orgName: "Shahar va tuman elektr tarmoqlari korxonasi",
    color: "#eab308",
    description: "Elektr taʼminotidagi uzilishlar, transformator va tarmoq muammolari",
    sortOrder: 20,
    icon: "power",
    slaHours: 24,
  },
  {
    name: "Tabiiy va suyultirilgan gaz",
    orgName: "Shahar va tuman gaz taʼminoti boʻlimi",
    color: "#f97316",
    description: "Tabiiy va suyultirilgan gaz taʼminoti, bosim va quvur muammolari",
    sortOrder: 30,
    icon: "gas",
    slaHours: 12,
  },
  {
    name: "Ichimlik suvi va kanalizatsiya",
    orgName: "Shahar va tuman suv va oqova taʼminoti korxonasi",
    color: "#0ea5e9",
    description: "Ichimlik suvi taʼminoti, quvur nosozligi va oqova suv tizimi",
    sortOrder: 40,
    icon: "water",
    slaHours: 24,
  },
  {
    name: "Ekologiya",
    orgName: "Ekologiya va iqlim oʻzgarishi boʻlimi",
    description: "Ifloslanish, noqonuniy chiqindi tashlash yoki yoqish, daraxt kesish",
    color: "#16A34A", slaHours: 72, icon: "tree", sortOrder: 50,
  },
  {
    name: "Toza hudud",
    orgName: "“Toza hudud” sanitariya-tozalash xizmati",
    description: "Maishiy chiqindini yigʻish, olib ketish, grafik, konteyner va xizmat haqi",
    color: "#0D9488", slaHours: 72, icon: "trash", sortOrder: 55,
  },
  {
    name: 'Ijtimoiy himoya ("Inson")',
    orgName: "Shahar va tuman “Inson” ijtimoiy himoya markazi",
    color: "#ec4899",
    description: "Ijtimoiy yordam, nafaqa, nogironlik, bandlik va ehtiyojmand oilalar",
    sortOrder: 60,
    icon: "social",
    slaHours: 120,
  },
  {
    name: "Mahalla uyushmasi",
    orgName: "Shahar va tuman mahalla uyushmasi",
    color: "#6366f1",
    description: "Mahalla faoliyati, mahalliy nizolar, xodimlar va jamoat ishlari",
    sortOrder: 70,
    icon: "users",
    slaHours: 72,
  },
  {
    name: "Favqulodda vaziyatlar (FVB)",
    orgName: "Shahar va tuman favqulodda vaziyatlar boʻlimi",
    color: "#dc2626",
    description: "Yongʻin, suv toshqini, avariya va favqulodda xavf-xatar holatlari",
    sortOrder: 80,
    icon: "flame",
    slaHours: 6,
  },
  {
    name: "Xalq qabulxonasi",
    orgName: "Shahar va tuman xalq qabulxonasi",
    color: "#8b5cf6",
    description: "Umumiy murojaatlar, hujjatlar, jamoat transporti va idoralararo masalalar",
    sortOrder: 90,
    icon: "landmark",
    slaHours: 72,
  },
  {
    name: "Qurilish va uy-joy kommunal xoʻjaligi",
    orgName: "Shahar va tuman qurilish va uy-joy kommunal xoʻjaligi boʻlimi",
    color: "#f59e0b",
    description: "Koʻp qavatli uylar, issiqlik, taʼmirlash, qurilish va ichki yoʻllar",
    sortOrder: 100,
    icon: "building",
    slaHours: 72,
  },
  {
    name: "Maktabgacha va maktab taʼlimi",
    orgName: "Shahar va tuman maktabgacha va maktab taʼlimi boʻlimi",
    color: "#3b82f6",
    description: "Bogʻcha va maktab sharoitlari, taʼlim sifati va muassasalar",
    sortOrder: 110,
    icon: "school",
    slaHours: 120,
  },
  {
    name: "Obodonlashtirish va koʻcha yoritish",
    orgName: "Shahar va tuman obodonlashtirish boshqarmasi",
    color: "#10b981",
    description: "Koʻcha chiroqlari, koʻkalamzorlashtirish va hudud obodonchiligi",
    sortOrder: 120,
    icon: "tree",
    slaHours: 72,
  },
  {
    name: "Sogʻliqni saqlash (Tibbiyot)",
    orgName: "Shahar va tuman tibbiyot birlashmasi",
    color: "#14b8a6",
    description: "Poliklinika, shifoxona, tez tibbiy yordam va dori-darmon masalalari",
    sortOrder: 130,
    icon: "health",
    slaHours: 72,
  },
  {
    name: "Matbuot xizmati (Matbuot kotibi)",
    orgName: "Shahar va tuman hokimining matbuot kotibi",
    color: "#64748b",
    description: "Jamoatchilik axboroti, OAV va ijtimoiy tarmoqlardagi murojaatlar",
    sortOrder: 140,
    icon: "megaphone",
    slaHours: 48,
  },
  {
    name: "Internet va aloqa (Telekom)",
    orgName: "Shahar va tuman telekommunikatsiya bogʻlamasi (Uztelecom)",
    color: "#06b6d4",
    description: "Uy interneti, mobil aloqa, optika va telekommunikatsiya tarmoqlari",
    sortOrder: 150,
    icon: "wifi",
    slaHours: 48,
  },
  {
    name: "Yoshlar ishlari agentligi",
    orgName: "Shahar va tuman yoshlar ishlari boʻlimi",
    color: "#8b5cf6",
    description: "Yoshlar daftari, bandlik, sport maydonchalari va yoshlar tashabbuslari",
    sortOrder: 160,
    icon: "users",
    slaHours: 72,
  },
  {
    name: "Avtomobil yoʻllari (Yoʻl xoʻjaligi)",
    orgName: "Shahar va tuman yoʻllardan foydalanish korxonasi",
    color: "#78716c",
    description: "Asfalt, shagʻal, ichki va mahalliy yoʻllar, trotuar, koʻprik va svetofor",
    sortOrder: 170,
    icon: "route",
    slaHours: 72,
  },
];

/**
 * TASHQI TAHDID RO'YXATLARI — STANDART MANBALAR.
 *
 * ⚠️ HAMMASI BEPUL VA OCHIQ: ro'yxatga kalit talab qiladigan
 * manba qo'shilmadi — u `.env` ga yana bitta sir qo'shib, deploy
 * paytida unutilardi va ro'yxat jimgina bo'sh qolardi.
 *
 * ⚠️ URLhaus VA OpenPhish — "TIRIK" MANBALAR: ular soatlab
 * yangilanadi va aynan FISHING/zararli havolalarni beradi. AdGuard
 * esa kengroq (reklama ham), shuning uchun u STANDART HOLDA
 * O'CHIRILGAN: reklama domenini o'chirish aholining oddiy xabarini
 * yo'q qilishi mumkin va bu qaror ma'muriyatniki.
 *
 * ⚠️ PhishTank ENDI KALIT TALAB QILADI (2024-yildan) — shuning
 * uchun ro'yxatda yo'q. O'rniga OpenPhish ning bepul ro'yxati.
 */
const THREAT_FEEDS: {
  name: string;
  url: string;
  format: "hosts" | "domains" | "adguard" | "urlhaus";
  isEnabled: boolean;
  /** ⚠️ Har manbaga O'Z oralig'i — `schema.prisma` izohi. */
  refreshHours: number;
}[] = [
  {
    // ⚠️ abuse.ch TO'G'RIDAN-TO'G'RI YUKLASHNI YOPDI (HTTP 410) —
    // endi u Auth-Key talab qiladi. Kalitli manba `.env` ga yana
    // bitta sir qo'shib, deploy paytida unutilardi va ro'yxat
    // jimgina bo'sh qolardi. Shuning uchun o'sha ma'lumotning
    // BEPUL KO'ZGUSI olinadi (malware-filter, 12 soatda yangilanadi).
    name: "URLhaus (malware-filter ko'zgusi)",
    url: "https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-hosts.txt",
    format: "hosts",
    isEnabled: true,
    // ⚠️ MANBANING O'ZI 12 SOATDA YANGILANADI (yuqoridagi izoh) —
    // tez-tez so'rash ayni faylni qayta yuklab olish bo'lardi.
    refreshHours: 12,
  },
  {
    // ⚠️ MIJOZ AYTGAN "GitHub dagi fishing ro'yxatlari" — shu:
    // har kuni yangilanadigan, FAOL fishing domenlari.
    name: "Phishing.Database (GitHub, faol)",
    url: "https://raw.githubusercontent.com/mitchellkrogza/Phishing.Database/master/phishing-domains-ACTIVE.txt",
    format: "domains",
    /**
     * ⚠️ STANDART HOLDA O'CHIRILGAN — TIRIK SHIKOYATDAN KEYIN
     * (2026-11-18). Ro'yxat yuklab olinib tekshirildi: 392 164
     * yozuv ichida `telegra.ph` va 333 ta `.uz` domeni bor —
     * ular orasida oddiy do'kon va tashkilot saytlari. Har biri
     * guruhda o'sha havolali xabarni jimgina o'chirardi.
     *
     * ⚠️ FISHING HIMOYASI YO'QOLMADI: Phishing Army (145 420),
     * URLhaus va OpenPhish o'z joyida — ularda `.uz` domeni ham,
     * mashhur sayt ham topilmadi.
     *
     * ⚠️ PANELDA QAYTA YOQSA BO'LADI: qaror ma'muriyatniki, lekin
     * standart qiymat EHTIYOTKOR bo'lishi kerak.
     */
    isEnabled: false,
    // ⚠️ ENG QIMMATI: 11 MB, ~50 soniya, 200 000 qator. Manba
    // KUNIGA yangilanadi, ya'ni undan tez so'rashning ma'nosi yo'q.
    refreshHours: 24,
  },
  {
    name: "OpenPhish",
    url: "https://openphish.com/feed.txt",
    format: "urlhaus",
    isEnabled: true,
    // ⚠️ ENG TEZ VA ENG ARZON: 264 domen (bir necha kilobayt),
    // soatlab yangilanadi va aynan TIRIK fishing havolalarini
    // beradi. Buni sekinlatish — bepul himoyadan voz kechish.
    refreshHours: 6,
  },
  {
    name: "Phishing Army (blocklist)",
    url: "https://phishing.army/download/phishing_army_blocklist_extended.txt",
    format: "domains",
    isEnabled: true,
    refreshHours: 24,
  },
  {
    name: "AdGuard DNS filter",
    url: "https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt",
    format: "adguard",
    // ⚠️ STANDART HOLDA O'CHIRILGAN — yuqoridagi izoh.
    isEnabled: false,
    // ⚠️ REKLAMA FILTRI SEKIN O'ZGARADI va u standart holda
    // o'chirilgan — haftada bir marta yetarlidan ko'p.
    refreshHours: 168,
  },
];

async function main(): Promise<void> {
  // ── SOZLAMALAR ──────────────────────────────────────────────────
  await prisma.settings.upsert({
    where: { id: "singleton" },
    update: {},
    // Barcha qiymatlar schema'dagi `@default` dan.
    create: { id: "singleton" },
  });
  console.log("✓ Sozlamalar");

  // ── KATEGORIYALAR ───────────────────────────────────────────────
  const oldGas = await prisma.issueCategory.findUnique({ where: { name: "Tabiiy gaz" } });
  const newGas = await prisma.issueCategory.findUnique({ where: { name: "Tabiiy va suyultirilgan gaz" } });
  if (oldGas && !newGas) {
    await prisma.issueCategory.update({
      where: { id: oldGas.id },
      data: { name: "Tabiiy va suyultirilgan gaz" },
    });
  }
  for (const category of CATEGORIES) {
    await prisma.issueCategory.upsert({
      where: { name: category.name },
      update: {
        parentId: null,
        orgName: category.orgName,
        icon: category.icon,
        color: category.color,
        slaHours: category.slaHours,
        sortOrder: category.sortOrder,
        isActive: true,
      },
      create: {
        ...category,
        parentId: null,
        isActive: true,
      },
    });
  }
  console.log(`✓ ${CATEGORIES.length} asosiy yo'nalish`);

  // ── TASHQI TAHDID RO'YXATLARI ──────────────────────────
  //
  // ⚠️ `update` FAQAT MANZILNI TO'G'RILAYDI: manba manzili
  // o'zgarishi mumkin (abuse.ch bir necha marta ko'chirgan) va eski
  // manzil qolsa, ro'yxat JIMGINA yangilanmay qolardi. Yoqilgan/
  // o'chirilgan holati esa MA'MURIYAT qarori — unga tegilmaydi.
  for (const feed of THREAT_FEEDS) {
    await prisma.threatFeed.upsert({
      where: { name: feed.name },
      // ⚠️ ORALIQ HAM TO'G'RILANADI: u ma'muriyat qarori emas,
      // manbaning TABIATI (hajmi, yangilanish tezligi) — ya'ni
      // tizim bilishi kerak bo'lgan narsa. `isEnabled` esa
      // o'zgartirilmaydi, u ma'muriyatniki.
      update: { url: feed.url, format: feed.format, refreshHours: feed.refreshHours },
      create: feed,
    });
  }
  console.log(`✓ ${THREAT_FEEDS.length} tahdid ro'yxati`);

  // ── TIZIM EGASI ─────────────────────────────────────────────────
  const username = (process.env.SEED_OWNER_USERNAME || "owner").trim().toLowerCase();
  const password = process.env.SEED_OWNER_PASSWORD || "owner123";

  const existing = await prisma.user.findUnique({ where: { username } });

  if (existing) {
    // ⚠️ PAROL QAYTA YOZILMAYDI: seed deploy'da har marta
    // chaqiriladi va parolni tiklab yuborsa, almashtirilgan parol
    // jimgina `.env` dagi standart qiymatga qaytardi.
    console.log(`✓ Tizim egasi mavjud: ${username} (parol o'zgartirilmadi)`);
  } else {
    await prisma.user.create({
      data: {
        username,
        passwordHash: await argon2.hash(password, ARGON_OPTIONS),
        firstName: "Tizim",
        lastName: "Egasi",
        role: "owner",
        // ⚠️ Egada qamrov HAR DOIM viloyat: uni tumanga qamab
        // qo'yish mumkin emas (`scope.util.ts#isProvinceWide`
        // baribir o'tkazadi, lekin ma'lumot ham to'g'ri bo'lsin).
        scopeKind: "province",
        // ⚠️ `permissions` BO'SH: egada ular umuman O'QILMAYDI
        // (`PermissionsGuard` uni darhol o'tkazadi). Ro'yxat
        // to'ldirilsa, yangi ruxsat qo'shilganda egadan jimgina
        // olib qo'yilishi mumkin edi.
        permissions: [],
      },
    });
    console.log(`✓ Tizim egasi yaratildi: ${username} / ${password}`);
    console.log("  ⚠️ Birinchi kirgandan keyin parolni ALMASHTIRING");
  }

  // Viloyat adminlarida (jumladan x_user) broadcast.send mavjudligini ta'minlash
  const provinceAdmins = await prisma.user.findMany({
    where: { role: "admin", scopeKind: "province", isArchived: false, isActive: true },
    select: { id: true, permissions: true },
  });
  for (const adm of provinceAdmins) {
    if (!adm.permissions.includes("broadcast.send")) {
      await prisma.user.update({
        where: { id: adm.id },
        data: { permissions: [...adm.permissions, "broadcast.send"] },
      });
    }
  }
}

main()
  .catch((error) => {
    console.error("Seed xatosi:", error);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
