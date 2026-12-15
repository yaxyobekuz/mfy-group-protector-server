import { IssuesModule } from "../issues/issues.module";
import { ReminderController } from "./reminders.controller";
import { Module } from "@nestjs/common";

import { BotAdminService } from "./bot-admin.service";
import { BotAdminController, BroadcastsController } from "./broadcasts.controller";
import { BroadcastsJob } from "./broadcasts.job";
import { BroadcastsService } from "./broadcasts.service";
import { SchedulesJob } from "./schedules.job";
import { SchedulesService } from "./schedules.service";

/**
 * TARQATMA MODULI.
 *
 * ⚠️ IKKI CONTROLLER, BITTA XIZMAT — `broadcasts.controller.ts`
 * izohiga qarang: panel va bot bir xil mantiqqa boradi.
 *
 * ⚠️ `CitizensModule` DAN AJRATILDI: eski `POST /citizens/broadcast`
 * faqat fuqarolarga va faqat matn yubora olardi. Tuman/MFY kesimi,
 * guruhlar va uzatilgan xabar qo'shilgach, u "fuqarolar bo'limi"ning
 * ishi bo'lmay qoldi.
 */
@Module({
  imports:[IssuesModule],
  controllers: [ReminderController, BroadcastsController, BotAdminController],
  providers: [
    BroadcastsService,
    BotAdminService,
    BroadcastsJob,
    SchedulesService,
    SchedulesJob,
  ],
  exports: [BroadcastsService],
})
export class BroadcastsModule {}
