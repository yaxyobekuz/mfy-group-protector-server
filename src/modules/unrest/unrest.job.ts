import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { UnrestService, type UnrestScanSummary } from "./unrest.service";

@Injectable()
export class UnrestJob {
  private readonly logger = new Logger(UnrestJob.name);
  private running: Promise<UnrestScanSummary> | null = null;

  constructor(private readonly unrest: UnrestService) {}

  @Cron("*/5 * * * *", { timeZone: "Asia/Tashkent" })
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = this.unrest
      .runScan()
      .catch((error) => {
        this.logger.warn(`Unrest radar xatosi: ${(error as Error).message}`);
        return {
          groupsChecked: 0,
          groupsFlaggedLocal: 0,
          aiCalls: 0,
          alertsCreated: 0,
          alertsEscalated: 0,
          alertsUpdated: 0,
        };
      })
      .finally(() => {
        this.running = null;
      });
    await this.running;
  }

  async runManualScan(): Promise<UnrestScanSummary> {
    if (this.running) return this.running;
    this.running = this.unrest.runScan({ force: true, windowHours: 12 }).finally(() => {
      this.running = null;
    });
    return this.running;
  }
}
