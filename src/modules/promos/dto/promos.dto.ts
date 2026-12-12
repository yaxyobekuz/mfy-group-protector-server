/**
 * REKLAMA DTO — PANEL TOMONI.
 *
 * ⚠️ FUQARO TOMONIDA DTO YO'Q: `GET /mobile/promos` hech qanday
 * parametr OLMAYDI (muddat, tartib va soni SERVERDA hal qilinadi).
 * Ilovaga "nechta reklama kerak" degan tanlov berilsa, u serverning
 * qarorini aylanib o'tish yo'liga aylanardi.
 */

import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { PaginationQuery } from "../../../common/dto/pagination.dto";

/**
 * KONFETTI CHEGARALARI — YAGONA MANBA.
 *
 * ⚠️ CHEGARA SERVERDA, ILOVADA EMAS (`throttle.ts` dagi ayni
 * qoida): ilovadagi chegara faqat PANELDAN kelgan qiymatni
 * yashirardi, bazada esa 50 000 zarracha turib qolardi — va
 * eski ilovada u o'sha holicha otilardi.
 *
 * ⚠️ `COUNT` YUQORI CHEGARASI 400: undan ko'pi arzon telefonda
 * animatsiyani sekinlashtiradi va reklama "ilova qotib qoldi"
 * bo'lib ko'rinardi.
 *
 * ⚠️ `DURATION` PASTKI CHEGARASI 500ms: undan qisqasi ko'zga
 * ilg'anmaydi, ya'ni xodim konfettini yoqib, uni ko'rmasdi va
 * nosozlik deb o'ylardi.
 */
export const CONFETTI_LIMITS = {
  COUNT_MAX: 400,
  DURATION_MIN: 500,
  DURATION_MAX: 10_000,
  COLORS_MAX: 12,
} as const;

/** `#RGB` yoki `#RRGGBB` — ilova aynan shu shaklni kutadi. */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const toBool = () =>
  Transform(({ value }) =>
    value === undefined ? undefined : value === "true" || value === true,
  );

export class ListPromosQuery extends PaginationQuery {
  /**
   * ⚠️ `activeOnly` — PANEL FILTRI, fuqaro ko'rgan ro'yxat EMAS: u
   * MUDDATNI tekshirmaydi (xodim "yoqilgan, lekin hali
   * boshlanmagan" reklamani ham ko'rishi kerak). Fuqaro yo'li —
   * `promos.service.ts#activeForCitizen`.
   */
  @IsOptional() @toBool() @IsBoolean() activeOnly?: boolean;

  @IsOptional() @IsString() @MaxLength(120) search?: string;
}

export class CreatePromoDto {
  @IsString() @Length(3, 200) title!: string;

  /**
   * 9:16 SURAT — IMZOLANGAN TOKEN, FAYL YO'LI EMAS.
   *
   * ⚠️ MIJOZ AYTGAN YO'L QABUL QILINMAYDI (`announcements.dto.ts`
   * dagi `media` bilan AYNI shakl va AYNI sabab): yo'lga
   * ishonilsa, xodim `../../.env` ni reklama surati qilib
   * qo'yib, uni BUTUN AHOLIGA ko'rsata olardi.
   *
   * ⚠️ TOKEN `POST /promos/uploads` DAN KELADI va u faqat
   * `photo` ni qabul qiladi.
   */
  @IsString() image!: string;

  /** ⚠️ Bo'sh/berilmagan — tugma umuman chizilmaydi (faqat ✕). */
  @IsOptional() @IsString() @MaxLength(60) actionLabel?: string;

  /**
   * ⚠️ FAQAT `http(s)` (`promos.service.ts#resolveActionUrl`):
   * `javascript:` va `tg://` kabi sxemalar ilovadagi
   * `window.open` ga tushib, kutilmagan narsa qilardi.
   */
  @IsOptional() @IsString() @MaxLength(2000) actionUrl?: string;

  /** ⚠️ Berilmasa — QORALAMA (`false`), bazadagi standart bilan ayni. */
  @IsOptional() @IsBoolean() isActive?: boolean;

  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;

  @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;

  @IsOptional() @IsBoolean() confettiEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(CONFETTI_LIMITS.COUNT_MAX)
  confettiCount?: number;

  @IsOptional()
  @IsInt()
  @Min(CONFETTI_LIMITS.DURATION_MIN)
  @Max(CONFETTI_LIMITS.DURATION_MAX)
  confettiDurationMs?: number;

  /** ⚠️ BO'SH RO'YXAT — ilova O'Z standart ranglarini ishlatadi. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CONFETTI_LIMITS.COLORS_MAX)
  @Matches(HEX_COLOR, { each: true, message: "Rang `#RRGGBB` shaklida bo'lishi kerak" })
  confettiColors?: string[];

  @IsOptional()
  @IsEnum(["open", "action"], { message: "confettiTrigger: `open` yoki `action`" })
  confettiTrigger?: "open" | "action";
}

export class UpdatePromoDto {
  @IsOptional() @IsString() @Length(3, 200) title?: string;

  /**
   * ⚠️ SURAT ALMASHTIRISH — IXTIYORIY: mavjud reklamada token
   * YO'Q (imzo faqat yuklash paytida beriladi va eskiradi).
   * Berilmasa, eski surat O'Z JOYIDA qoladi — aks holda
   * sarlavhani tahrirlagan xodim suratni jimgina yo'qotardi.
   */
  @IsOptional() @IsString() image?: string;

  /**
   * ⚠️ TUGMANI OLIB TASHLASH — BO'SH SATR bilan (`""`): DTO da
   * `null` bilan "berilmadi" ni ajratib bo'lmaydi
   * (`announcements.dto.ts#cancelSchedule` dagi AYNI sabab).
   */
  @IsOptional() @IsString() @MaxLength(60) actionLabel?: string;
  @IsOptional() @IsString() @MaxLength(2000) actionUrl?: string;

  @IsOptional() @IsBoolean() isActive?: boolean;

  /**
   * ⚠️ MUDDATNI OLIB TASHLASH — `clearStartsAt`/`clearEndsAt`
   * BILAN, bo'sh satr bilan EMAS: sana maydonida bo'sh satr
   * `IsISO8601` ni yiqitadi va xato xodimga "sana noto'g'ri"
   * bo'lib ko'rinardi.
   */
  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;
  @IsOptional() @IsBoolean() clearStartsAt?: boolean;
  @IsOptional() @IsBoolean() clearEndsAt?: boolean;

  @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;

  @IsOptional() @IsBoolean() confettiEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(CONFETTI_LIMITS.COUNT_MAX)
  confettiCount?: number;

  @IsOptional()
  @IsInt()
  @Min(CONFETTI_LIMITS.DURATION_MIN)
  @Max(CONFETTI_LIMITS.DURATION_MAX)
  confettiDurationMs?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(CONFETTI_LIMITS.COLORS_MAX)
  @Matches(HEX_COLOR, { each: true, message: "Rang `#RRGGBB` shaklida bo'lishi kerak" })
  confettiColors?: string[];

  @IsOptional()
  @IsEnum(["open", "action"], { message: "confettiTrigger: `open` yoki `action`" })
  confettiTrigger?: "open" | "action";
}

/** `POST /mobile/promos/:id/:kind` — yo'l qismi. */
export type PromoTrackKind = "view" | "click";
