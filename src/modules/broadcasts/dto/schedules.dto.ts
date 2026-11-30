import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import { BroadcastParseMode, BroadcastRepeat } from "@prisma/client";
import { BroadcastButtonDto, BroadcastContentDto } from "./broadcasts.dto";

/**
 * TAKRORIY TARQATMA QOIDASI.
 *
 * ⚠️ MAZMUN MAYDONLARI `BroadcastContentDto` DAN MEROS: bir
 * martalik tarqatmaga yangi imkoniyat qo'shilganda (tugma,
 * ovozsiz, qadash) u takroriysiga ham o'zi yetib boradi. Nusxa
 * yozilsa, bittasi albatta eskirardi.
 */
export class CreateScheduleDto extends BroadcastContentDto {
  @IsEnum(BroadcastRepeat) repeat!: BroadcastRepeat;

  /**
   * Yuborish vaqtlari — `"HH:MM"`, **Toshkent** vaqti bo'yicha.
   *
   * ⚠️ CHEGARA 12 TA: undan ko'pi odatda "har soat" degani va
   * uning o'z rejimi bor. Chegarasiz ro'yxat bitta qoidani
   * kunlik 100 ta yuborishga aylantirib qo'yardi.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  times?: string[];

  /**
   * Hafta kunlari — 0 = yakshanba … 6 = shanba.
   *
   * ⚠️ `Transform` KERAK: brauzer `checkbox` qiymatlarini satr
   * bo'lib yuborishi mumkin va `IsInt` ularni rad etardi.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map((item) => Number(item)) : value,
  )
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays?: number[];

  /** `hourly` uchun — har soatning qaysi daqiqasida. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(59) minute?: number;

  /**
   * ⚠️ ISO SATR, `Date` EMAS: brauzer mahalliy vaqtni yuboradi va
   * `Date` ga aylantirish zonani YO'QOTARDI.
   */
  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;
}

/**
 * ⚠️ MAZMUN VA VAQT BIRGA TAHRIRLANADI, lekin HAMMASI IXTIYORIY:
 * xodim faqat vaqtni o'zgartirmoqchi bo'lsa, butun matnni qayta
 * yuborishi kerak bo'lmasin.
 */
export class UpdateScheduleDto {
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsString() @Length(3, 4000) message?: string;

  @IsOptional() @IsEnum(BroadcastRepeat) repeat?: BroadcastRepeat;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  times?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @Transform(({ value }) =>
    Array.isArray(value) ? value.map((item) => Number(item)) : value,
  )
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays?: number[];

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(59) minute?: number;

  @IsOptional() @IsISO8601() startsAt?: string;
  @IsOptional() @IsISO8601() endsAt?: string;

  @IsOptional() @IsBoolean() disablePreview?: boolean;
  @IsOptional() @IsBoolean() silent?: boolean;
  @IsOptional() @IsBoolean() pinMessage?: boolean;

  @IsOptional() @IsEnum(BroadcastParseMode) parseMode?: BroadcastParseMode;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => BroadcastButtonDto)
  buttons?: BroadcastButtonDto[];
}

export class ListSchedulesQuery {
  /**
   * ⚠️ `Transform` KERAK: query satrida `"false"` — bu HAQIQIY
   * satr va `IsBoolean` uni rad etardi; shartsiz `Boolean()` esa
   * `"false"` ni `true` qilardi.
   */
  @IsOptional()
  @Transform(({ value }) => (value === "true" ? true : value === "false" ? false : value))
  @IsBoolean()
  isActive?: boolean;
}

export class SetScheduleActiveDto {
  @IsBoolean() isActive!: boolean;
}

// ═══════════════════════════════════════════════════════════════
//  BOTDAN KELADIGANLAR
// ═══════════════════════════════════════════════════════════════

/**
 * ⚠️ `telegramId` MAZMUN BILAN BITTA TANADA, LEKIN QOIDAGA
 * YOZILMAYDI: u faqat xodimni topish uchun (`BotAdminService`) —
 * kim yaratgani `createdBy` da, xodim id'si bilan
 * (`BotBroadcastDto` dagi ayni qoida).
 */
export class BotScheduleDto extends CreateScheduleDto {
  @IsString() @MaxLength(64) telegramId!: string;
}

export class BotScheduleIdDto {
  @IsString() @MaxLength(64) telegramId!: string;
  @IsString() @MaxLength(64) scheduleId!: string;
}

export class BotScheduleActiveDto extends BotScheduleIdDto {
  @IsBoolean() isActive!: boolean;
}
