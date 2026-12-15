import { Transform } from "class-transformer";
import {
  IsEnum, IsArray, ArrayUnique, ArrayMinSize, ArrayMaxSize,
  IsIn,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from "class-validator";
import { PaginationQuery } from "../../../common/dto/pagination.dto";
import {
  IssuePriority,
  SignalKind,
  SignalSeverity,
  SignalStatus,
} from "@prisma/client";

export class ListSignalsQuery extends PaginationQuery {
  @IsOptional()
  @IsIn([...Object.values(SignalStatus), "all"])
  status?: SignalStatus | "all";
  @IsOptional() @IsEnum(SignalKind) kind?: SignalKind;
  @IsOptional() @IsEnum(SignalSeverity) severity?: SignalSeverity;
  @IsOptional() @IsString() chatId?: string;
  @IsOptional() @IsString() groupId?: string;
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() districtId?: string;
  @IsOptional() @IsString() mahallaId?: string;
  @IsOptional() @IsString() @MaxLength(32) from?: string;
  @IsOptional() @IsString() @MaxLength(32) to?: string;
  @IsOptional() @IsString() @MaxLength(120) search?: string;
}

export class AttachSignalDto {
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMinSize(1) @ArrayMaxSize(64)
  @IsString({each:true}) @Length(1,80,{each:true}) categoryIds?: string[];
  @IsOptional() @IsString() categoryId?: string;
  @IsOptional() @IsString() @Length(3, 200) title?: string;
  @IsOptional() @IsEnum(IssuePriority) priority?: IssuePriority;
}

export class DismissSignalDto {
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString({ message: "Sabab kiritilishi shart" })
  @Length(10, 2000, { message: "Sabab kamida 10 ta belgidan iborat bo'lishi kerak" })
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  suggestedCategoryId?: string;
}

export class ApproveRerouteSignalDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  categoryId?: string;
}

export class ReturnSignalDismissDto {
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString({ message: "Izoh kiritilishi shart" })
  @Length(5, 2000, { message: "Izoh kamida 5 ta belgidan iborat bo'lishi kerak" })
  note!: string;
}

export class DuplicateSignalDto {
  @IsString({ message: "Yo'nalish tanlanishi shart" })
  @Length(1, 64)
  categoryId!: string;
}
