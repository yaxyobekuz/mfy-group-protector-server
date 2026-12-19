import { Module } from "@nestjs/common";
import { UploadsModule } from "../uploads/uploads.module";
import { BugReportsController } from "./bug-reports.controller";
import { BugReportsService } from "./bug-reports.service";

@Module({
  imports: [UploadsModule],
  controllers: [BugReportsController],
  providers: [BugReportsService],
})
export class BugReportsModule {}
