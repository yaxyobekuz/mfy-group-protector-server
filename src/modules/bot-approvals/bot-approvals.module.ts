import { Module } from "@nestjs/common";
import { BroadcastsModule } from "../broadcasts/broadcasts.module";
import { IssuesModule } from "../issues/issues.module";
import { SignalsModule } from "../signals/signals.module";
import { BotApprovalsController } from "./bot-approvals.controller";
import { BotApprovalsService } from "./bot-approvals.service";

@Module({
  imports: [IssuesModule, SignalsModule, BroadcastsModule],
  controllers: [BotApprovalsController],
  providers: [BotApprovalsService],
})
export class BotApprovalsModule {}
