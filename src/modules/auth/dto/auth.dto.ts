import { IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from "class-validator";

export class LoginDto {
  @IsString()
  @MinLength(3, { message: "username kamida 3 belgi" })
  @MaxLength(64)
  username!: string;

  /**
   * ⚠️ UZUNLIK CHEGARASI BOR: argon2 uzun satrni ham hisoblaydi va
   * 1 MB parol yuborish CPU'ni band qilib qo'yishning arzon yo'li
   * bo'lardi (DoS).
   */
  @IsString()
  @MinLength(6, { message: "parol kamida 6 belgi" })
  @MaxLength(128)
  password!: string;
}

export class RefreshDto {
  @IsString()
  refreshToken!: string;
}

export class UpdateOwnProfileDto {
  @IsString()
  @MinLength(2, { message: "Ism kamida 2 belgidan iborat bo'lishi kerak" })
  @MaxLength(80)
  firstName!: string;

  @IsString()
  @MinLength(2, { message: "Familiya kamida 2 belgidan iborat bo'lishi kerak" })
  @MaxLength(80)
  lastName!: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== "")
  @IsString()
  @MaxLength(30)
  phone?: string | null;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== "")
  @IsString()
  @Matches(/^\d{5,20}$/, {
    message: "Telegram ID faqat raqamlardan iborat bo'lishi kerak",
  })
  telegramId?: string | null;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(1, { message: "Joriy parolni kiriting" })
  @MaxLength(128)
  currentPassword!: string;

  @IsString()
  @MinLength(6, { message: "Yangi parol kamida 6 belgidan iborat bo'lishi kerak" })
  @MaxLength(128)
  newPassword!: string;
}
