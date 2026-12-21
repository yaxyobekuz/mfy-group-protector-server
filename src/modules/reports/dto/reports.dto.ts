import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { IssueStatus } from "@prisma/client";

const toOptionalBool = ({ value }: { value: unknown }): boolean | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  const s = String(value).trim().toLowerCase();
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0") return false;
  return value as boolean;
};

export class ReportQuery {
  /** ISO sana ("2026-01-01"). Berilmasa — butun tarix. */
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;

  @IsOptional() @IsString() districtId?: string;
  @IsOptional() @IsString() mahallaId?: string;
  @IsOptional() @IsString() categoryId?: string;

  /** Faqat xarita kesimida ishlatiladi. */
  @IsOptional() @IsEnum(IssueStatus) status?: IssueStatus;
}

export class MapQuery extends ReportQuery {
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() includeNoLocation?: boolean;
}

export class DailyQuery {
  /**
   * ⚠️ YUQORI CHEGARA 90 KUN: dinamika grafigi uzunroq oraliqda
   * o'qilmaydigan bo'lib qoladi, ustiga so'rov butun jadvalni
   * xotiraga tortardi (`reports.service.ts#daily` xotirada
   * guruhlaydi).
   */
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(90) days: number = 30;
}

/**
 * HISOBOT YORDAMCHISIGA SAVOL.
 *
 * ⚠️ `ReportQuery` NI MEROS QILIB OLADI va bu ataylab: yordamchi
 * EKRANDAGI kesimga javob berishi kerak. Filtr berilmasa, xodim
 * "Yanvar oyida nima bo'ldi" deb so'rab, butun tarix bo'yicha javob
 * olardi — va buni sezmasdi, chunki javob matn bo'lib chiqadi.
 */
export class AssistantBody extends ReportQuery {
  /**
   * ⚠️ UZUNLIK CHEGARASI: savol promptga qo'shiladi va cheksiz matn
   * modelning o'z chegarasini to'ldirib, raqamlarni SIQIB chiqarardi
   * — javob esa baribir kelardi, faqat ma'nosiz bo'lardi.
   */
  @IsString() @MinLength(3) @MaxLength(500) question!: string;
}


export class SvodQuery {
  @IsOptional() @IsString() @MaxLength(40) from?: string;
  @IsOptional() @IsString() @MaxLength(40) to?: string;
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() includeCoverage?: boolean;
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() weightByVolume?: boolean;
  @IsOptional() @IsString() @MaxLength(64) categoryId?: string;
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() includeTable?: boolean;
}

export type TimeAnalysisSource = "issues" | "signals" | "all";

export class TimeAnalysisQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(90) days: number = 30;

  @IsOptional()
  @IsString()
  source?: TimeAnalysisSource;

  @IsOptional() @IsString() @MaxLength(64) districtId?: string;

  @IsOptional() @Transform(toOptionalBool) @IsBoolean() refresh?: boolean;
}

export class ResolutionExportQuery {
  @IsOptional() @IsString() @MaxLength(40) from?: string;
  @IsOptional() @IsString() @MaxLength(40) to?: string;
  @IsOptional() @IsString() @MaxLength(64) districtId?: string;
  @IsOptional() @IsString() @MaxLength(64) categoryId?: string;
  @IsOptional() @IsString() @MaxLength(20) role?: "owner" | "admin" | "operator" | "viewer";
  @IsOptional() @IsString() @MaxLength(64) userId?: string;
  @IsOptional() @IsString() @MaxLength(20) status?: "resolved" | "rejected" | "closed";
  @IsOptional() @IsString() @MaxLength(20) citizenVerifyStatus?: "confirmed" | "disputed" | "pending";
}

export class MahallaAnalyticsQuery {
  @IsOptional() @IsString() @MaxLength(40) from?: string;
  @IsOptional() @IsString() @MaxLength(40) to?: string;
  @IsOptional() @IsString() @MaxLength(64) districtId?: string;
  @IsOptional() @IsString() @MaxLength(64) mahallaId?: string;
  @IsOptional() @IsString() @MaxLength(64) categoryId?: string;
  @IsOptional() @IsString() @MaxLength(20) source?: string;
  @IsOptional() @IsString() @MaxLength(120) search?: string;
}

export class TerritoryMatrixQuery {
  @IsOptional() @IsString() @MaxLength(20) level?: "district" | "mahalla";
  @IsOptional() @IsString() @MaxLength(20) stream?: "issues" | "signals";
  @IsOptional() @IsString() @MaxLength(20) period?: "today" | "week" | "month" | "all";
  @IsOptional() @IsString() @MaxLength(64) districtId?: string;
  @IsOptional() @IsString() @MaxLength(120) search?: string;
}

export class HotspotAdviceQuery {
  @IsOptional() @IsString() @MaxLength(20) period?: "today" | "week";
  @IsOptional() @IsString() @MaxLength(64) districtId?: string;
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() refresh?: boolean;
}

/**
 * ILOVA FOYDALANUVCHILARI KESIMI.
 *
 * ⚠️ `channel` — `IsEnum` EMAS, QO'LDA RO'YXAT: bu qiymatlar bazada
 * ustun emas, ikki ustunning BORLIGIDAN kelib chiqadi
 * (`googleId`/`appleId` yoki `telegramId`). Prisma enum'iga
 * bog'lansa, sxema o'zgarganda jim buzilardi.
 *
 * ⚠️ SANA `IsISO8601` EMAS: panel "barcha vaqt" uchun `all` yuboradi
 * (`MahallaAnalyticsQuery` bilan ayni sabab) va qat'iy validatsiya
 * uni 400 bilan qaytarardi.
 */
export class AppInstallsQuery {
  @IsOptional() @IsString() @MaxLength(40) from?: string;
  @IsOptional() @IsString() @MaxLength(40) to?: string;
  @IsOptional() @IsString() @MaxLength(64) districtId?: string;
  @IsOptional() @IsString() @MaxLength(64) mahallaId?: string;
  @IsOptional() @IsIn(["all", "mobile", "miniapp"]) channel?: "all" | "mobile" | "miniapp";
  @IsOptional() @IsString() @MaxLength(120) search?: string;
}
