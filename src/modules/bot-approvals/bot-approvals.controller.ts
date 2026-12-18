import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from "@nestjs/common";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from "class-validator";
import { BotOnly } from "../../common/decorators";
import type { ApprovalCode } from "../issues/approval-card.util";
import { BotApprovalsService } from "./bot-approvals.service";

class BotApprovalDecideDto {
  @IsString()
  @Matches(/^\d{5,20}$/)
  telegramId!: string;

  @IsString()
  @IsIn(["s", "p", "i", "t", "c", "r"])
  code!: ApprovalCode;

  @IsString()
  @MaxLength(80)
  id!: string;

  @IsString()
  @IsIn(["approve", "reroute", "return"])
  action!: "approve" | "reroute" | "return";

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10)
  quickReasonIndex?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1500)
  note?: string;
}

class BotApprovalMediaDto {
  @IsString()
  @Matches(/^\d{5,20}$/)
  telegramId!: string;

  @IsString()
  @MaxLength(80)
  issueId!: string;
}

@BotOnly()
@Controller("bot/approvals")
export class BotApprovalsController {
  constructor(private readonly approvals: BotApprovalsService) {}

  @Get("summary")
  summary(@Query("telegramId") telegramId = "") {
    return this.approvals.summary(telegramId);
  }

  @Get("item")
  item(
    @Query("telegramId") telegramId = "",
    @Query("tab") tab?: string,
    @Query("offset") offset?: string,
  ) {
    return this.approvals.getQueueItem(telegramId, tab, offset ? Number(offset) : 0);
  }

  @Get("card")
  card(
    @Query("telegramId") telegramId = "",
    @Query("code") code = "",
    @Query("id") id = "",
  ) {
    return this.approvals.getCard(telegramId, code as ApprovalCode, id);
  }

  @Post("decide")
  @HttpCode(HttpStatus.OK)
  decide(@Body() dto: BotApprovalDecideDto) {
    return this.approvals.decide(dto);
  }

  @Post("media")
  @HttpCode(HttpStatus.OK)
  media(@Body() dto: BotApprovalMediaDto) {
    return this.approvals.sendIssueAttachments(dto.telegramId, dto.issueId);
  }
}
