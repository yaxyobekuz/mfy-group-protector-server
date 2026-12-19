import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { BotOnly, CurrentUser, type RequestUser } from "../../common/decorators";
import { toScope } from "../../common/scope.util";
import { UnrestJob } from "./unrest.job";
import { UnrestService } from "./unrest.service";

class UpdateUnrestStatusDto {
  @IsString()
  @IsIn(["new", "in_review", "resolved", "false_positive"])
  status!: "new" | "in_review" | "resolved" | "false_positive";

  @IsOptional()
  @IsString()
  @MaxLength(1500)
  adminNote?: string;
}

class BotUnrestStatusDto {
  @IsString()
  @Matches(/^\d{5,20}$/)
  telegramId!: string;

  @IsString()
  @MaxLength(80)
  id!: string;

  @IsString()
  @IsIn(["in_review", "resolved", "false_positive"])
  status!: "in_review" | "resolved" | "false_positive";
}

@Controller("unrest")
export class UnrestController {
  constructor(
    private readonly unrest: UnrestService,
    private readonly job: UnrestJob,
  ) {}

  @BotOnly()
  @Post("bot-status")
  @HttpCode(200)
  botStatus(@Body() dto: BotUnrestStatusDto) {
    return this.unrest.updateStatusFromBot(dto);
  }

  @Get("stats")
  stats(@CurrentUser() user: RequestUser) {
    return this.unrest.getStats(toScope(user));
  }

  @Get()
  list(
    @CurrentUser() user: RequestUser,
    @Query("status") status?: string,
    @Query("riskLevel") riskLevel?: string,
    @Query("districtId") districtId?: string,
    @Query("page") page?: string,
    @Query("limit") limit?: string,
  ) {
    return this.unrest.list(toScope(user), {
      status,
      riskLevel,
      districtId,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post("scan")
  @HttpCode(200)
  scanNow(@CurrentUser() user: RequestUser) {
    this.unrest.assertProvincialAdmin(toScope(user));
    return this.job.runManualScan();
  }

  @Patch(":id/status")
  updateStatus(
    @Param("id") id: string,
    @Body() dto: UpdateUnrestStatusDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.unrest.updateStatus(id, dto, toScope(user));
  }
}
