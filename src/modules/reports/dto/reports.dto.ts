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

/**
 * ⚠️ SO'ROV QATORIDA HAMMA NARSA SATR: "true"/"1" ni `boolean` ga
 * aylantirmasdan `@IsBoolean()` ni qo'yib bo'lmaydi.
 *
 * ⚠️ FAYL BOSHIDA TURADI: pastda e'lon qilinsa, `MapQuery` dagi
 * dekorator uni `undefined` holatda o'qirdi — sinf tanasidagi
 * dekoratorlar modul yuklanishida DARHOL bajariladi, `const` esa
 * o'z navbatini kutardi.
 */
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

/**
 * XARITA NUQTALARI UCHUN SO'ROV.
 *
 * ⚠️ `ReportQuery` DAN ALOHIDA SINF, unga maydon qo'shilmadi:
 * `includeNoLocation` FAQAT xarita kesimiga tegishli. `ReportQuery`
 * ni o'nlab kesim ishlatadi (hisobot, svod, yordamchi) va u yerda bu
 * bayroq hech narsa anglatmasdi — lekin panel uni tasodifan yuborsa,
 * hech kim xato demasdi va bu "ishlaydi shekilli" degan yolg'on
 * taassurot berardi.
 */
export class MapQuery extends ReportQuery {
  /**
   * KOORDINATASIZ MUROJAATLARNI HAM QO'SHISH.
   *
   * ⚠️ STANDART HOLDA `false` VA SHUNDAY QOLISHI KERAK: bunday
   * murojaatning xaritadagi o'rni TAXMINIY — u o'z MFY si markaziga
   * qo'yiladi (`reports.service.ts#mapPoints`). Standart holda
   * yoqilsa, xarita aniq koordinata bilan taxminiy o'rinni
   * ajratmasdan ko'rsatib, o'ziga ortiqcha ishonch berardi.
   *
   * ⚠️ `toOptionalBool` MAJBURIY: so'rov qatorida qiymat SATR
   * bo'lib keladi ("true") va `@IsBoolean()` uni rad etardi.
   */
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
