import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { CurrentUser, type RequestUser } from "../../common/decorators";
import { MAX_FILE_SIZE } from "../uploads/uploads.constants";
import { UploadsService } from "../uploads/uploads.service";
import { BugReportsService } from "./bug-reports.service";
import {
  CreateBugReportDto,
  ListBugReportsQuery,
  UpdateBugReportDto,
} from "./dto/bug-reports.dto";

@Controller("bug-reports")
export class BugReportsController {
  constructor(
    private readonly service: BugReportsService,
    private readonly uploads: UploadsService,
  ) {}

  @Post("upload")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_FILE_SIZE } }))
  async uploadScreenshot(
    @UploadedFile() file: { buffer: Buffer; size: number; originalname?: string } | undefined,
  ) {
    if (!file) throw new BadRequestException("Skrinshot fayli tanlanmadi");
    return this.uploads.save(file, ["photo"]);
  }

  @Post()
  create(@CurrentUser() user: RequestUser, @Body() dto: CreateBugReportDto) {
    return this.service.create(user, dto);
  }

  @Get("count")
  unreadCount(@CurrentUser() user: RequestUser) {
    return this.service.unreadCount(user);
  }

  @Get()
  list(@CurrentUser() user: RequestUser, @Query() query: ListBugReportsQuery) {
    return this.service.list(user, query);
  }

  @Patch(":id")
  update(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
    @Body() dto: UpdateBugReportDto,
  ) {
    return this.service.update(user, id, dto);
  }

  @Delete(":id")
  remove(@CurrentUser() user: RequestUser, @Param("id") id: string) {
    return this.service.remove(user, id);
  }
}
