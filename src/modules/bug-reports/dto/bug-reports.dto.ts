import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export const BUG_REPORT_STATUSES = ["new", "in_progress", "resolved"] as const;
export type BugReportStatus = (typeof BUG_REPORT_STATUSES)[number];

export class CreateBugReportDto {
  @IsString()
  @MinLength(5, { message: "Muammoni kamida 5 ta belgi bilan tushuntirib yozing" })
  @MaxLength(4000)
  description!: string;

  @IsString()
  @MaxLength(1000)
  pageUrl!: string;

  @IsString()
  @MaxLength(500)
  pagePath!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsString({ each: true })
  attachmentTokens?: string[];

  @IsOptional()
  @IsObject()
  clientMeta?: Record<string, unknown>;
}

export class ListBugReportsQuery {
  @IsOptional()
  @IsIn(["all", ...BUG_REPORT_STATUSES])
  status?: "all" | BugReportStatus;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 20;
}

export class UpdateBugReportDto {
  @IsOptional()
  @IsIn(BUG_REPORT_STATUSES)
  status?: BugReportStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  ownerNote?: string;
}
