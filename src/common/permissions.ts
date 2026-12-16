/**
 * RUXSAT KATALOGI — YAGONA MANBA.
 *
 * ⚠️ PANELDA NUSXA YO'Q va bo'lmasligi kerak: u katalogni
 * `GET /users/permissions-catalog` orqali SHU FAYLDAN oladi. Nusxa
 * yaratilsa, u qo'lda sinxronni talab qilardi va albatta eskirardi —
 * panelda tugma ko'rinib, server 403 qaytarardi (yoki teskarisi, bu
 * xavfliroq).
 *
 * ── QAMROV VA RUXSAT — IKKI ALOHIDA NARSA ────────────────────────────
 *
 * ⚠️ Bu fayl "NIMA QILA OLADI" haqida. "KIMNING MA'LUMOTINI KO'RADI"
 * esa `User.scopeKind` + `districtId` da (`scope.util.ts`). Ikkisini
 * aralashtirmang: tuman operatorida `signals.attach` ruxsati BOR, lekin
 * u faqat O'Z TUMANIDAGI guruhdan chiqqan signalni biriktira oladi.
 * Ruxsat tekshiruvi qamrovni O'RNINI BOSMAYDI va teskarisi ham.
 *
 * ── AMALLAR NIMA UCHUN MAYDA ─────────────────────────────────────────
 *
 * ⚠️ "Ko'rish" va "o'zgartirish" ATAYLAB ajratilgan. Hisobot uchun
 * kirgan odamga guruhni rasmiy qilish yoki MFY biriktirish huquqini
 * berib qo'ymaslik kerak: `isOfficial` — KUZATUVGA ROZILIK va uni
 * tasodifan qo'yish aholining yozishmasini o'qib boshlash degani.
 *
 * ── BITTA ISTISNO: O'Z TUMANINING MFY REYESTRI ───────────────────────
 *
 * ⚠️ `territory.manage` BU RO'YXATDAGI YAGONA RUXSAT BO'LIB, UNING
 * BIR QISMI RUXSATSIZ HAM ISHLAYDI: tumanga biriktirilgan
 * admin/operator (`scopeKind: district` + `districtId`) o'z tumani
 * MFY larini qo'shadi, tahrirlaydi va arxivlaydi — katak
 * belgilanmagan bo'lsa ham. Qoida `scope.util.ts#canManageMahalla`
 * da, qo'llanishi `territory.service.ts#assertCanManageMahalla` da.
 *
 * ⚠️ NEGA RUXSAT MASSIVIGA QO'SHILMADI: massiv tahrirlanadigan
 * ma'lumot (`users.service.ts#resolvePermissions` so'ralgan ro'yxatni
 * AYNAN yozadi), ya'ni kimdir katakni yechib, huquqni bexosdan olib
 * qo'yishi mumkin edi. Tumanga biriktirilganlik esa xodimning TA'RIFI
 * — shuning uchun huquq o'shanga bog'landi va "har doim" degani shu.
 *
 * ⚠️ ISTISNO FAQAT MFY YOZUVLARIGA: tumanning o'zini tahrirlash,
 * chegara importi va `DELETE /territory/mahallas/:id` avvalgidek shu
 * katakni talab qiladi.
 */

/** Bitta ruxsat yozuvi — panelda shu matn ko'rinadi. */
export interface PermissionDef {
  /** Kodda ishlatiladigan kalit. */
  key: string;
  /** Panelda ko'rinadigan nom. */
  label: string;
  /** Nima uchun ehtiyot bo'lish kerakligi (panelda izoh). */
  hint?: string;
}

export interface PermissionGroup {
  key: string;
  label: string;
  items: PermissionDef[];
}

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    key: "groups",
    label: "Telegram guruhlari",
    items: [
      { key: "groups.view", label: "Ro'yxatni ko'rish" },
      {
        key: "groups.official",
        label: "Rasmiy belgisini qo'yish",
        hint: "Bu belgi — guruh yozishmasini o'qishga ROZILIK. Tasodifan qo'yilsa tizim aholining xabarlarini to'play boshlaydi.",
      },
      {
        key: "groups.assign",
        label: "MFY biriktirish",
        hint: "Hududiy kesim shundan chiqadi: noto'g'ri biriktirish butun hisobotni buzadi.",
      },
    ],
  },
  {
    key: "security",
    label: "Xavfsizlik",
    items: [
      { key: "security.view", label: "Xavfsizlik jurnalini ko'rish" },
      {
        key: "security.guard",
        label: "Qalqonni yoqish/o'chirish",
        hint: "Qalqon yoqilgan guruhda bot zararli fayl va havolalarni O'CHIRADI. Bu qaytarib bo'lmaydigan amal — o'chirilgan xabarni tiklab bo'lmaydi.",
      },
    ],
  },
  {
    key: "signals",
    label: "Signallar (AI)",
    items: [
      { key: "signals.view", label: "Signallarni ko'rish" },
      {
        key: "signals.attach",
        label: "Muammoga biriktirish",
        hint: "Signal rasmiy murojaat navbatiga tushadi.",
      },
      { key: "signals.dismiss", label: "E'tiborsiz qoldirish" },
      {
        key: "signals.run",
        label: "Tahlilni qo'lda ishga tushirish",
        hint: "Har bosishda AI so'rovi ketadi — pul sarflanadi.",
      },
    ],
  },
  {
    key: "issues",
    label: "Muammolar",
    items: [
      { key: "issues.view", label: "Ro'yxatni ko'rish" },
      { key: "issues.create", label: "Qo'lda yaratish" },
      { key: "issues.assign", label: "Ijrochi belgilash" },
      {
        key: "issues.resolve",
        label: "Yopish (hal qilindi / rad etildi)",
        hint: "Javob matni botdagi muallifga yetib boradi.",
      },
      { key: "issues.comment", label: "Izoh yozish" },
      { key: "issues.categories", label: "Kategoriyalarni boshqarish" },
    ],
  },
  {
    key: "territory",
    label: "Hudud",
    items: [
      { key: "territory.view", label: "Tuman va MFY ro'yxati" },
      {
        key: "territory.manage",
        label: "Tuman va MFY qo'shish/tahrirlash",
        hint: "Tumanga biriktirilgan admin va operator o'z tumanining MFY larini BU KATAKSIZ HAM tahrirlaydi — reyestrni o'sha xodim yuritadi. Katak qo'shimcha beradi: tumanning o'zini tahrirlash, chegara importi va MFY ni butunlay o'chirish.",
      },
    ],
  },
  {
    key: "reports",
    label: "Hisobotlar",
    items: [{ key: "reports.view", label: "Hisobotlarni ko'rish" }],
  },
  {
    key: "mobile",
    label: "Fuqaro murojaatlari (ilova)",
    items: [
      { key: "citizens.view", label: "Fuqarolarni ko'rish" },
      {
        key: "citizens.manage",
        label: "Fuqaroni bloklash/yechish",
        hint: "Blok fuqaroni butunlay yopadi — qattiq chora. `security.guard` bilan ayni sabab: operatorga BERILMAYDI.",
      },
      {
        key: "announcements.manage",
        label: "Yangiliklarni boshqarish",
        hint: "Ilovadagi 'Yangiliklar' ro'yxatini tahrirlash va nashr etish.",
      },
      {
        key: "promos.manage",
        label: "Reklamani boshqarish",
        hint: "Ilova OCHILGANDA ekranni to'sadigan surat. `announcements.manage` dan ALOHIDA: e'lonni fuqaro o'zi borib o'qiydi, reklama esa so'ralmagan holda ekranni to'sadi — ikkisi bir xil darajadagi qaror emas.",
      },
      {
        key: "broadcast.district_remind",
        label: "Tuman guruhlariga eslatma",
        hint: "Tuman operatori o'z tumani MFY guruhlariga rasmiy eslatma yuborishi va qadashi (pin) mumkin.",
      },
      {
        key: "broadcast.send",
        label: "Tarqatma yuborish",
        hint: "Xabar fuqarolarning SHAXSIY chatiga va MFY guruhlariga PUSH bo'lib boradi. Yuborilganini qaytarib bo'lmaydi — shuning uchun operatorga BERILMAYDI. Shu huquqli xodim botda ham `/admin` panelini ochadi.",
      },
    ],
  },
  {
    key: "system",
    label: "Tizim",
    items: [
      { key: "users.view", label: "Xodimlarni ko'rish" },
      {
        key: "users.manage",
        label: "Xodim qo'shish/tahrirlash",
        hint: "Ruxsat va hududiy qamrov ham shu yerdan beriladi.",
      },
      { key: "settings.manage", label: "Sozlamalar" },
    ],
  },
];

/** Tekshiruv uchun tekis to'plam. */
export const ALL_PERMISSIONS: ReadonlySet<string> = new Set(
  PERMISSION_GROUPS.flatMap((group) => group.items.map((item) => item.key)),
);

/**
 * ROL UCHUN STANDART RUXSATLAR — xodim yaratilganda taklif qilinadi.
 *
 * ⚠️ BU "QOTIB QOLGAN ROL" EMAS: ruxsat har xodimda ALOHIDA saqlanadi
 * (`User.permissions`) va rol faqat BOSHLANG'ICH to'plamni beradi.
 * Rolga bog'lab qo'ysak, "bu operatorga qo'shimcha bitta huquq kerak"
 * degan oddiy talab yangi rol ochishga majbur qilardi.
 *
 * ⚠️ `owner` BU RO'YXATDA YO'Q: uning ruxsati umuman O'QILMAYDI
 * (`PermissionsGuard` uni darhol o'tkazadi). Ro'yxatga qo'shilsa,
 * yangi ruxsat qo'shilganda owner uni OLMAY qolishi mumkin edi.
 */
export const ROLE_DEFAULT_PERMISSIONS: Record<string, string[]> = {
  admin: [...ALL_PERMISSIONS],
  operator: [
    "groups.view",
    "groups.assign",
    // ⚠️ `security.guard` OPERATORDA YO'Q: qalqonni yoqish — botga
    // aholining xabarini o'chirish huquqini berish va bu
    // ma'muriyat qarori.
    "security.view",
    "signals.view",
    "signals.attach",
    "signals.dismiss",
    "issues.view",
    "issues.create",
    "issues.assign",
    "issues.resolve",
    "issues.comment",
    "territory.view",
    "reports.view",
    // ⚠️ `citizens.manage` OPERATORDA YO'Q (blok — qattiq chora).
    "citizens.view",
    "announcements.manage",
    "broadcast.district_remind",
    // ⚠️ `promos.manage` OPERATORDA YO'Q: reklama BUTUN AHOLINING
    // ekranini to'sadi va u e'londan farqli — fuqaro uni o'zi
    // tanlamaydi. `broadcast.send` bilan AYNI daraja: ko'rsatilganini
    // qaytarib bo'lmaydi (o'chirish faqat KEYINGI ochilishlarga
    // ta'sir qiladi), ya'ni bu ma'muriyat qarori.
    // ⚠️ `broadcast.send` OPERATORDA YO'Q: yuborilgan xabarni
    // qaytarib bo'lmaydi va u minglab odamga PUSH bo'lib boradi —
    // `citizens.manage` va `security.guard` bilan AYNI sabab.
  ],
  viewer: [
    "issues.view",
    "issues.resolve",
    "issues.comment",
    "territory.view",
    "reports.view",
    "signals.view",
    "signals.attach",
    "signals.dismiss",
  ],
};

/** Noma'lum kalitlarni ajratadi — xodim saqlashda tekshiriladi. */
export const findUnknownPermissions = (keys: string[]): string[] =>
  keys.filter((key) => !ALL_PERMISSIONS.has(key));
