import { Module } from "@nestjs/common";

import { ReportsController } from "./reports.controller";
import { ReportsService } from "./reports.service";
import { ReportsExportService } from "./reports-export.service";
import { ReportsCoverageService } from "./reports-coverage.service";
import { ReportsSvodService } from "./reports-svod.service";
import { ReportsAxborotService } from "./reports-axborot.service";
import { ReportsBreakdownService } from "./reports-breakdown.service";
import { ReportsRatingsService } from "./reports-ratings.service";
import { ReportsResolutionsService } from "./reports-resolutions.service";
import { ReportsMahallaService } from "./reports-mahalla.service";
import { ReportsHotspotService } from "./reports-hotspot.service";
import { ReportsTimeAiService } from "./reports-time-ai.service";
import { ReportsAppInstallsService } from "./reports-app-installs.service";

@Module({
  controllers: [ReportsController],
  providers: [
    ReportsService,
    ReportsExportService,
    ReportsCoverageService,
    ReportsSvodService,
    ReportsAxborotService,
    ReportsBreakdownService,
    ReportsRatingsService,
    ReportsResolutionsService,
    ReportsMahallaService,
    ReportsHotspotService,
    ReportsTimeAiService,
    ReportsAppInstallsService,
  ],
})
export class ReportsModule {}
