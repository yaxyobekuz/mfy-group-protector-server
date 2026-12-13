import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsEnum,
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


const toOptionalBool = ({ value }: { value: unknown }): boolean | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  const s = String(value).trim().toLowerCase();
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0") return false;
  return value as boolean;
};

export class SvodQuery {
  @IsOptional() @IsString() @MaxLength(40) from?: string;
  @IsOptional() @IsString() @MaxLength(40) to?: string;
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() includeCoverage?: boolean;
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() weightByVolume?: boolean;
  @IsOptional() @IsString() @MaxLength(64) categoryId?: string;
  @IsOptional() @Transform(toOptionalBool) @IsBoolean() includeTable?: boolean;
}
