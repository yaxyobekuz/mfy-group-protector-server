import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from "@nestjs/common";
import { IsString, Matches, MaxLength, MinLength } from "class-validator";
import { BotOnly } from "../../common/decorators";
import { BotStaffService } from "./bot-staff.service";

class BotStaffLoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  username!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password!: string;

  @IsString()
  @Matches(/^\d{5,20}$/)
  telegramId!: string;
}

class BotStaffLogoutDto {
  @IsString()
  @Matches(/^\d{5,20}$/)
  telegramId!: string;
}

@BotOnly()
@Controller("bot/staff")
export class BotStaffController {
  constructor(private readonly botStaff: BotStaffService) {}

  @Post("login")
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: BotStaffLoginDto) {
    return this.botStaff.login(dto);
  }

  @Post("logout")
  @HttpCode(HttpStatus.OK)
  logout(@Body() dto: BotStaffLogoutDto) {
    return this.botStaff.logout(dto.telegramId);
  }

  @Get("me")
  me(@Query("telegramId") telegramId?: string) {
    return this.botStaff.me(telegramId);
  }
}
