import { Module } from "@nestjs/common";

import { ReportsController } from "./reports.controller";
import { ReportsService } from "./reports.service";
import { ReportsExportService } from "./reports-export.service";
import { ReportsCoverageService } from "./reports-coverage.service";
import { ReportsSvodService } from "./reports-svod.service";
import { ReportsBreakdownService } from "./reports-breakdown.service";

@Module({
  controllers: [ReportsController],
  providers: [
    ReportsService,
    ReportsExportService,
    ReportsCoverageService,
    ReportsSvodService,
    ReportsBreakdownService,
  ],
})
export class ReportsModule {}
