/**
 * HUDUDIY QAMROV — "bu xodim kimning ma'lumotini ko'radi".
 *
 * ⚠️ QAMROV SERVERDA QO'LLANADI, FRONTENDDA EMAS. Panel so'rovga
 * `districtId` qo'shishi mumkin (filtr sifatida), lekin ishonch unga
 * BERILMAYDI: so'rovni qo'lda yasash mumkin. Shuning uchun har
 * ro'yxat so'rovida `where` ga SERVER qo'shadigan shart bor va u
 * foydalanuvchining so'rovidagi filtr bilan BIRGA ishlaydi (AND),
 * uning o'rnini bosmaydi.
 *
 * ⚠️ `district` QAMROVLI XODIMDA `districtId` BO'LMASA — HECH NARSA
 * KO'RSATILMAYDI. Bu ataylab: "qamrov belgilangan, lekin tuman
 * ko'rsatilmagan" holati ma'lumot to'liq emasligini bildiradi va
 * o'shanda hammasini ochib qo'yish eng xavfli tanlov bo'lardi.
 * `impossible` filtri aynan shuni beradi.
 */

import { ScopeKind } from "@prisma/client";

import type { RequestUser } from "./decorators";

/** So'rov egasining qamrov ma'lumoti — JWT'dan emas, BAZADAN keladi. */
export interface ScopeContext {
  userId: string;
  role: string;
  scopeKind: ScopeKind;
  districtId: string | null;
  /**
   * XODIMNING RUXSATLARI.
   *
   * ⚠️ "RUXSAT ≠ QAMROV" DOKTRINASI BUZILMAYDI: ruxsat baribir
   * `@RequirePermissions` bilan tekshiriladi va bu maydon uning
   * o'rnini BOSMAYDI. U faqat bitta savol uchun kerak —
   * "biriktirilmagan chatni kim ko'rsin" (`canTouchUnassigned`):
   * javob xodimning ISHIGA bog'liq, hududiga emas.
   *
   * ⚠️ BAZADAN KELADI (`RequestUser`), tokendan emas — ruxsat olib
   * qo'yilganda u DARHOL amal qilishi kerak.
   */
  permissions: string[];
  viewCategoryId?: string | null;
  assignedCategoryIds?: string[];
}

/**
 * `RequestUser` → `ScopeContext` — YAGONA MANBA.
 *
 * ⚠️ AVVAL BU FUNKSIYA TO'QQIZTA KONTROLLERDA NUSXA BO'LIB YOTARDI
 * va hammasi bir xil edi. Maydon qo'shilganda ularning bittasi
 * albatta unutilardi — o'shanda bitta modul eski (to'liqsiz)
 * qamrov bilan ishlab, buni HECH NARSA ko'rsatmasdi: so'rov xato
 * bermaydi, shunchaki boshqa natija qaytaradi.
 */
export const toScope = (user: RequestUser): ScopeContext => ({
  userId: user.id,
  viewCategoryId: user.viewCategoryId,
  role: user.role,
  scopeKind: user.scopeKind,
  districtId: user.districtId,
  permissions: user.permissions,
  assignedCategoryIds: user.assignedCategoryIds ?? [],
});

/**
 * HECH NARSA TOPILMAYDIGAN SHART.
 *
 * ⚠️ `{ id: "" }` kabi tasodifiy narsa EMAS, `districtId: { in: [] }`:
 * Prisma bo'sh `in` ni "hech narsa" deb to'g'ri tarjima qiladi
 * (`IN (NULL)` emas, `false`) va so'rov indeksdan ham chiqmaydi.
 */
const IMPOSSIBLE = { in: [] as string[] } as const;

/**
 * Xodim butun viloyatni ko'radimi.
 *
 * ⚠️ `owner` har doim ko'radi — `scopeKind` dan QAT'IY NAZAR. Egani
 * tumanga qamab qo'yish mumkin emas: u tizimni sozlaydigan odam va
 * o'zini bexosdan qulflab qo'yishi mumkin bo'lardi.
 */
export const isProvinceWide = (scope: ScopeContext): boolean =>
  scope.role === "owner" || scope.scopeKind === ScopeKind.province;

/**
 * `Mahalla` BO'YICHA filtrlanadigan jadval uchun shart
 * (`Issue.mahallaId`, `TelegramGroup.mahallaId`).
 *
 * ⚠️ `null` MAHALLA — ALOHIDA SAVOL va shuning uchun parametr bor.
 * MFY biriktirilmagan guruh HECH QAYSI tumanga tegishli emas, ya'ni
 * tuman xodimi uni ko'rmasligi mantiqiy. Lekin natijada bu guruhlarni
 * HECH KIM ko'rmay qolishi mumkin edi (viloyat xodimi kirmasa) va
 * ular jim turib, xabar ham to'plamay qolardi. Shu sababli
 * biriktirilmaganlarni ko'rsatish VILOYAT darajasining ishi va u
 * `includeUnassigned` bilan ochiladi.
 *
 * ⚠️ LEKIN BU TUMAN OPERATORINI BOSHI BERK KO'CHAGA OLIB BORGAN EDI
 * (tirik holat): Baliqchi tumaniga biriktirish huquqi bilan admin
 * qo'yilgan xodim panelda 0 ta chat ko'rdi — chunki tumanda hali
 * BIRORTA ham biriktirilgan guruh yo'q edi, biriktirilmaganlari esa
 * undan YASHIRILGAN edi. Ya'ni unga berilgan `groups.assign`
 * ruxsati amalda HECH NARSA qila olmasdi va buni panel ham
 * tushuntirmasdi: ro'yxat shunchaki bo'sh turardi.
 *
 * ⚠️ YECHIM — QAMROVDA EMAS, ISHDA: biriktirilmagan chatni
 * BIRIKTIRADIGAN odam ko'radi (`canTouchUnassigned`). Qamrovni
 * kengaytirish (tuman xodimiga boshqa tumanning chatlarini ochish)
 * noto'g'ri bo'lardi — biriktirilmagan chat esa HECH QAYSI tumanniki
 * emas, ya'ni uni ko'rsatish begona hududga kirish ham emas.
 *
 * @returns Prisma `where` ga QO'SHILADIGAN bo'lak (bo'sh obyekt = cheklov yo'q)
 */
export const mahallaScopeWhere = (
  scope: ScopeContext,
  options: { includeUnassigned?: boolean } = {},
): Record<string, unknown> => {
  if (isProvinceWide(scope)) {
    // Viloyat xodimi hammasini ko'radi — biriktirilmaganlarni ham.
    return {};
  }

  if (!scope.districtId) {
    // Qamrov tuman, lekin tuman ko'rsatilmagan — hech narsa.
    return { mahallaId: IMPOSSIBLE };
  }

  const inDistrict = { mahalla: { districtId: scope.districtId } };

  if (options.includeUnassigned) {
    return { OR: [inDistrict, { mahallaId: null }] };
  }

  return inDistrict;
};

/**
 * `District` BO'YICHA filtrlanadigan jadval uchun shart
 * (`Mahalla.districtId`, `User.districtId`).
 */
export const districtScopeWhere = (
  scope: ScopeContext,
): Record<string, unknown> => {
  if (isProvinceWide(scope)) return {};

  if (!scope.districtId) return { districtId: IMPOSSIBLE };

  return { districtId: scope.districtId };
};

/**
 * `GroupSignal` UCHUN SHART.
 *
 * ⚠️ SIGNAL O'ZIDA HUDUD SAQLAMAYDI — u guruh orqali keladi
 * (`signal.group.mahalla.districtId`). Signalga `districtId` ustunini
 * qo'shish vasvasasi bor, lekin u guruhning MFY biriktirishi
 * O'ZGARGANDA eskirib qolardi: signal hali YANGI, hech kim ko'rmagan,
 * lekin allaqachon noto'g'ri tumanda turgan bo'lardi. Muammoda
 * (`Issue.mahallaId`) esa aksincha — u MUHRLANADI, chunki muammo
 * TARIXGA aylanadi va o'tgan hisobot o'zgarmasligi kerak.
 */
export const signalScopeWhere = (
  scope: ScopeContext,
  options: { includeUnassigned?: boolean } = {},
): Record<string, unknown> => {
  if (isProvinceWide(scope)) return {};

  if (!scope.districtId) return { chatId: IMPOSSIBLE };

  const inDistrict = {
    group: { mahalla: { districtId: scope.districtId } },
  };

  if (options.includeUnassigned) {
    return { OR: [inDistrict, { group: { mahallaId: null } }] };
  }

  return inDistrict;
};

/**
 * BITTA YOZUVNI TEKSHIRADI — "bu xodim shu yozuvga tega oladimi".
 *
 * ⚠️ RO'YXAT FILTRI YETARLI EMAS: `GET /signals/:id/attach` kabi
 * amallar id bilan keladi va u ro'yxatdan O'TMAYDI. Filtr va bu
 * tekshiruv — ikki ALOHIDA himoya va ikkalasi ham kerak.
 *
 * @param districtId Yozuv tegishli bo'lgan tuman (`null` = biriktirilmagan)
 */
export const canTouchDistrict = (
  scope: ScopeContext,
  districtId: string | null,
): boolean => {
  if (isProvinceWide(scope)) return true;
  if (!scope.districtId) return false;

  // ⚠️ BIRIKTIRILMAGAN YOZUVGA TUMAN XODIMI TEGMAYDI: u qaysi tumanga
  // tegishli ekani ma'lum emas va "menikidir" deb qabul qilish boshqa
  // tumanning ishiga aralashish bo'lardi.
  //
  // ⚠️ ISTISNO BU YERDA EMAS, `canTouchUnassigned` DA: shart o'nlab
  // joyda ishlatiladi (signal, murojaat, hudud, xavfsizlik) va uni
  // shu yerda yumshatish BARCHA modullarni birdan kengaytirib
  // yuborardi — holbuki gap faqat guruh biriktirish haqida.
  if (!districtId) return false;

  return districtId === scope.districtId;
};

/**
 * O'Z TUMANI MFY LARINI TAHRIRLAY OLADIMI.
 *
 * ⚠️ BU — "RUXSAT ≠ QAMROV" DOKTRINASIGA ATAYLAB QO'YILGAN ISTISNO va
 * u `canTouchUnassigned` BILAN AYNI SABABGA TAYANADI: javob xodimning
 * ISHIGA bog'liq. Tumanga biriktirilgan xodim o'sha tumanning MFY
 * reyestrini yuritadigan odam — rais almashdi, telefon o'zgardi, yangi
 * MFY ochildi. Bu ish uchun har safar viloyat darajasidagi xodimni
 * kutish kerak bo'lsa, reyestr jimgina eskirardi va hududiy kesim
 * (hisobotning tayanchi) buzilardi.
 *
 * ⚠️ `territory.manage` RUXSATI BU YERDA TALAB QILINMAYDI va aynan
 * shundan "HAR DOIM" kelib chiqadi: ruxsat katagi `users.service.ts`
 * dan olib qo'yilishi mumkin, tumanga biriktirilganlik esa
 * (`scopeKind: district` + `districtId`) xodimning ta'rifi. Shuning
 * uchun huquq ruxsat massiviga emas, QAMROVGA bog'landi.
 *
 * ⚠️ FAQAT MFY YOZUVLARI (`createMahalla`, `updateMahalla`,
 * `archiveMahalla`). Tumanning O'ZINI tahrirlash, chegara importi va
 * MFY ni butunlay o'chirish (`deleteMahalla`) BU ISTISNOGA KIRMAYDI:
 * ular tumandan yuqori qaror va avvalgidek `territory.manage` talab
 * qiladi.
 *
 * ⚠️ `viewer` KIRMAYDI: u hisobot uchun kiradigan odam va unga
 * reyestrni o'zgartirish huquqini berib qo'yish "ko'rish" bilan
 * "o'zgartirish"ni ataylab ajratgan qoidani (`permissions.ts`)
 * buzardi.
 */
const OWN_DISTRICT_MAHALLA_ROLES: ReadonlySet<string> = new Set([
  "admin",
  "operator",
]);

export const isOwnDistrictMahallaManager = (scope: ScopeContext): boolean =>
  scope.scopeKind === ScopeKind.district &&
  Boolean(scope.districtId) &&
  OWN_DISTRICT_MAHALLA_ROLES.has(scope.role);

/**
 * MFY YOZUVIGA TEGA OLADIMI — YAGONA JAVOB NUQTASI.
 *
 * ⚠️ IKKI YO'L, BITTA QAMROV TEKSHIRUVI: huquq yo `territory.manage`
 * ruxsatidan, yo tumanga biriktirilganlikdan keladi — lekin
 * `canTouchDistrict` IKKALASIGA HAM qo'llanadi. Ya'ni yangi istisno
 * hududiy chegarani kengaytirmaydi: tuman xodimi baribir faqat O'Z
 * tumanining MFY siga tegadi.
 *
 * ⚠️ KONTROLLERDA `@RequirePermissions` YO'Q (`territory.controller.ts`)
 * — himoya SHU YERDA. Dekorator qoldirilsa, u service'gacha
 * yetib bormay 403 qaytarardi va "har doim" talabi buzilardi.
 */
export const canManageMahalla = (
  scope: ScopeContext,
  districtId: string | null,
): boolean => {
  const hasExplicitGrant =
    scope.role === "owner" || scope.permissions.includes("territory.manage");

  if (!hasExplicitGrant && !isOwnDistrictMahallaManager(scope)) return false;

  return canTouchDistrict(scope, districtId);
};

/**
 * BIRIKTIRILMAGAN CHATGA TEGA OLADIMI.
 *
 * ⚠️ JAVOB HUDUDGA EMAS, ISHGA BOG'LIQ. MFY biriktirilmagan guruh
 * hech qaysi tumanga tegishli EMAS — ya'ni uni tuman xodimiga
 * ko'rsatish "begona hududga kirish" emas. Lekin uni HAMMAGA
 * ko'rsatish ham ortiqcha: ro'yxatda guruh nomlari va havolalari bor
 * va ular faqat BIRIKTIRADIGAN odamga kerak.
 *
 * ⚠️ SHUNING UCHUN KALIT — `groups.assign` RUXSATI: biriktirishni
 * kim bajaradi, biriktirilmaganlarni o'sha ko'radi. Aks holda
 * ruxsat berilgan-u, bajarish uchun hech narsa ko'rinmaydigan
 * holat chiqardi (fayl boshidagi `mahallaScopeWhere` izohi — tirik
 * holat).
 *
 * ⚠️ TUMANI KO'RSATILMAGAN XODIM BARIBIR HECH NARSA KO'RMAYDI:
 * `districtId` bo'sh bo'lsa `mahallaScopeWhere` uni `impossible`
 * filtriga tushiradi va bu funksiya ham `false` qaytaradi.
 */
export const canTouchUnassigned = (scope: ScopeContext): boolean => {
  if (isProvinceWide(scope)) return true;
  if (!scope.districtId) return false;

  return scope.permissions.includes("groups.assign");
};

/**
 * GURUH/KANAL YOZUVIGA TEGA OLADIMI — biriktirilmaganini ham hisobga
 * olib.
 *
 * ⚠️ ALOHIDA FUNKSIYA, `canTouchDistrict` GA PARAMETR EMAS: chaqiruv
 * joylari (`assignMahalla`, `setOfficial`, `setGuard`) shu bitta
 * nomni ko'rib, qoidani bir xil qo'llaydi. Parametr bo'lsa, uni
 * bittasida berib, boshqasida unutish oson bo'lardi — va o'shanda
 * panelda tugma ko'rinib, server 404 qaytarardi.
 */
export const canTouchGroup = (
  scope: ScopeContext,
  districtId: string | null,
): boolean =>
  districtId === null
    ? canTouchUnassigned(scope)
    : canTouchDistrict(scope, districtId);
