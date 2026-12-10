/**
 * MINI APP DTO'LARI — chegaralar frontend bilan AYNI.
 *
 * ⚠️ CHEGARALAR `mobile/src/shared/config/limits.ts` BILAN MOS BO'LISHI
 * SHART. Ikkisi ajralsa, ilova qabul qilgan matn serverda rad etilib,
 * fuqaro "yuborildi" deb o'ylab qolardi. HAQIQIY tekshiruv shu yerda —
 * ilovadagi raqamni brauzer konsolidan o'zgartirish bir qatorlik ish.
 */

import { Type } from "class-transformer";
import {
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from "class-validator";

import { IssueStatus } from "@prisma/client";

// ── CHEGARALAR (frontend `limits.ts` bilan ayni) ──────────────────────
export const BODY_MIN = 10;
export const BODY_MAX = 2000;
export const ADDRESS_MAX = 300;

// ═══════════════════════════════════════════════════════════════════
//  KIRISH
// ═══════════════════════════════════════════════════════════════════

export class TelegramAuthDto {
  /** `window.Telegram.WebApp.initData` — imzolangan satr. */
  @IsString() @MaxLength(8192) initData!: string;
}

/**
 * ⚠️ `initData` BITTA SATR SIFATIDA OLINADI, maydonlarga
 * ajratilmaydi: imzo (`hash`) Telegram yuborgan XOM satr ustidan
 * hisoblangan va uni qayta yig'ish tartibni yoki kodlashni
 * o'zgartirib, imzoni buzardi.
 */

/**
 * GOOGLE BILAN KIRISH — MOBIL ILOVA (Flutter).
 *
 * ⚠️ FAQAT `idToken` KELADI. Ilova aytgan ism/pochta QABUL
 * QILINMAYDI va olinmaydi: ular tokenning ICHIDA, Google imzosi
 * ostida. Mijoz aytgan qiymatga ishonilsa, istalgan odam o'zini
 * boshqa birov deb tanishtira olardi.
 */
export class GoogleAuthDto {
  /** Google `id_token` (JWT) — `google_sign_in` beradi. */
  @IsString() @MaxLength(4096) idToken!: string;
}

/**
 * "SIGN IN WITH APPLE" — MOBIL ILOVA (Flutter), FAQAT iOS.
 *
 * ⚠️ `GoogleAuthDto` BILAN AYNI MANTIQ: faqat `identityToken` keladi.
 * Ilova aytgan ism/pochta QABUL QILINMAYDI — ular tokenning ICHIDA,
 * Apple imzosi ostida. Mijoz aytgan qiymatga ishonilsa, istalgan odam
 * o'zini boshqa birov deb tanishtira olardi.
 *
 * ⚠️ APPLE JWT'si Google'nikidan UZUNROQ bo'lishi mumkin (ko'proq
 * claim) — shuning uchun chegara kengroq.
 */
export class AppleAuthDto {
  /** Apple `identityToken` (JWT) — `sign_in_with_apple` beradi. */
  @IsString() @MaxLength(6144) identityToken!: string;

  /**
   * BIR MARTALIK KOD — `refresh_token` ga almashtirish uchun.
   *
   * ⚠️ NIMA UCHUN KERAK: App Store qoidasi 5.1.1(v) hisob
   * o'chirilganda Apple RUXSATINI HAM bekor qilishni talab qiladi
   * (`/auth/revoke`), va o'sha chaqiruv `refresh_token` so'raydi.
   * Tokenni esa FAQAT shu kod bilan olish mumkin — kod BIR MARTALIK
   * va bir necha daqiqada so'nadi, ya'ni o'chirish paytida qayta
   * olib bo'lmaydi. Shuning uchun u KIRISHDA olinadi
   * (`apple-token.service.ts`).
   *
   * ⚠️ IXTIYORIY: eski ilova versiyasi uni YUBORMAYDI va o'shanda
   * kirish BARIBIR ishlaydi — faqat o'chirishda revoke o'tkazib
   * yuboriladi. Majburiy qilinsa, do'konda turgan eski versiyadagi
   * fuqarolar kirishdan butunlay uzilib qolardi.
   *
   * ⚠️ BU KOD — AUTENTIFIKATSIYA DALILI EMAS. Kim kirgani FAQAT
   * `identityToken` imzosidan aniqlanadi; kod esa hisobni o'chirish
   * uchun ishlatiladigan yordamchi qiymat. Shu tufayli u yaroqsiz
   * bo'lsa ham kirish rad etilmaydi.
   */
  @IsOptional() @IsString() @MaxLength(1024) authorizationCode?: string;
}

/** ⚠️ FAQAT DEV: server `NODE_ENV=production` da o'zi rad etadi. */
export class DevAuthDto {
  @IsString() @MaxLength(32) telegramId!: string;
  @IsOptional() @IsString() @MaxLength(64) firstName?: string;
}

// ═══════════════════════════════════════════════════════════════════
//  PROFIL
// ═══════════════════════════════════════════════════════════════════

export class UpdateProfileDto {
  @IsOptional() @IsString() @MaxLength(128) firstName?: string;
  @IsOptional() @IsString() @MaxLength(128) lastName?: string;
  @IsOptional() @IsString() @MaxLength(32) phone?: string;
  @IsOptional() @IsString() districtId?: string;
  @IsOptional() @IsString() mahallaId?: string;
  @IsOptional() @IsString() @MaxLength(8) languageCode?: string;
}

// ═══════════════════════════════════════════════════════════════════
//  MUROJAAT
// ═══════════════════════════════════════════════════════════════════

export class AnalyzeDto {
  @IsString() @Length(BODY_MIN, BODY_MAX) body!: string;
}

export class CreateAppealDto {
  @IsString() categoryId!: string;

  @IsString() @Length(BODY_MIN, BODY_MAX) body!: string;

  @IsOptional() @IsString() districtId?: string;
  @IsOptional() @IsString() mahallaId?: string;

  @IsOptional() @Type(() => Number) @IsLatitude() lat?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() lng?: number;

  @IsOptional() @IsString() @MaxLength(ADDRESS_MAX) address?: string;

  @IsOptional() @IsBoolean() isHazard?: boolean;
  @IsOptional() @IsBoolean() isLongStanding?: boolean;
  @IsOptional() @IsBoolean() isRepeatAppeal?: boolean;

  @IsOptional() @IsISO8601() occurredAt?: string;

  /**
   * ⚠️ IMZOLANGAN HAVOLALAR — fayl yo'li emas. Server ularni
   * `signed-ref` bilan tekshirib, fayl ma'lumotini TIKLAYDI. Mijoz
   * aytgan yo'lga ishonilmaydi.
   */
  @IsOptional() @IsString({ each: true }) attachments?: string[];

  /** AI taklifi imzosi (`analyze` javobidan) — `sourceMeta.ai` ga. */
  @IsOptional() @IsString() analysisToken?: string;

  @IsOptional() @IsBoolean() strictValidation?: boolean;
}

export class AddAppealCommentDto {
  @IsString() @Length(2, BODY_MAX) body!: string;
}

export class AppealListQuery {
  @IsOptional() @IsEnum(IssueStatus) status?: IssueStatus;
}

export class MapQuery {
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsEnum(IssueStatus) status?: IssueStatus;
}

export class RatingQuery {
  /** `district` — faqat o'z tumani bo'yicha. */
  @IsOptional() @IsString() scope?: string;
}

export class NewsQuery {
  @IsOptional() @Type(() => Number) limit?: number;
}
