/**
 * REKLAMA — PANEL ENDPOINT'LARI.
 *
 * ⚠️ FUQARO ENDPOINT'LARI BU YERDA EMAS (`mobile.controller.ts`):
 * ularning hammasi `@CitizenOnly()` bilan BITTA faylda turadi va
 * "fuqaroga nima ochiq" degan savolga bir qarashda javob bo'ladi.
 * Bu yerdagi hamma narsa esa XODIM tokenini talab qiladi.
 */

import {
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

import {
  CurrentUser,
  RequirePermissions,
  type RequestUser,
} from "../../common/decorators";
import { MAX_FILE_SIZE } from "../uploads/uploads.constants";
import { UploadsService } from "../uploads/uploads.service";
import { CreatePromoDto, ListPromosQuery, UpdatePromoDto } from "./dto/promos.dto";
import { PromosService } from "./promos.service";

@Controller("promos")
export class PromosController {
  constructor(
    private readonly promos: PromosService,
    private readonly uploads: UploadsService,
  ) {}

  /**
   * REKLAMA SURATINI YUKLASH — XODIM TOMONI.
   *
   * ⚠️ FAQAT `photo` (`["photo"]`): reklama ilova ochilganda
   * DARHOL chiqadi va video sekin mobil tarmoqda birinchi
   * ekranni kutishga aylanardi. Cheklov bu yerda ham, service
   * ichida ham bor — token boshqa endpoint'dan kelishi mumkin.
   *
   * ⚠️ JAVOB — IMZOLANGAN TOKEN, yo'l emas: `image` ga aynan shu
   * token yuboriladi (`promos.service.ts#resolveImage`).
   */
  @Post("uploads")
  @RequirePermissions("promos.manage")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: MAX_FILE_SIZE },
    }),
  )
  upload(@UploadedFile() file: Express.Multer.File) {
    return this.uploads.save(file, ["photo"]);
  }

  @Get()
  @RequirePermissions("promos.manage")
  list(@Query() query: ListPromosQuery) {
    return this.promos.list(query);
  }

  @Post()
  @RequirePermissions("promos.manage")
  create(@Body() dto: CreatePromoDto, @CurrentUser() user: RequestUser) {
    return this.promos.create(dto, user.id);
  }

  @Patch(":id")
  @RequirePermissions("promos.manage")
  update(@Param("id") id: string, @Body() dto: UpdatePromoDto) {
    return this.promos.update(id, dto);
  }

  @Delete(":id")
  @RequirePermissions("promos.manage")
  remove(@Param("id") id: string) {
    return this.promos.remove(id);
  }
}
