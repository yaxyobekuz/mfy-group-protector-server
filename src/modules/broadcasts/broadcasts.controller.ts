/**
 * TARQATMA ENDPOINT'LARI.
 *
 *   `/api/broadcasts/*`      →  PANEL (xodim tokeni + ruxsat)
 *   `/api/bot/admin/*`       →  BOT (X-Bot-Key + `User.telegramId`)
 *
 * ⚠️ IKKI CONTROLLER, BITTA XIZMAT: hudud tekshiruvi, manzil
 * to'plash, Telegram chegarasi va holat yozuvi — hammasi
 * `BroadcastsService` da. Bot yo'li uchun nusxa yozilsa, "paneldan
 * yuborilgani MFY siz guruhlarni chetlab o'tadi, botdan yuborilgani
 * esa yo'q" kabi ajralishlar paydo bo'lardi.
 *
 * ⚠️ FARQ FAQAT BITTA SAVOLDA: KIM so'rayapti. Panelda — JWT,
 * botda — `telegramId` bo'yicha topilgan xodim.
 */

import { randomBytes } from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { diskStorage } from "multer";

import {
  BotOnly,
  CurrentUser,
  RequireAnyPermission,
  RequirePermissions,
  type RequestUser,
} from "../../common/decorators";
import { toScope } from "../../common/scope.util";
import { BotAdminService } from "./bot-admin.service";
import { BroadcastsService } from "./broadcasts.service";
import {
  BotAdminDto,
  BotAudienceQueryDto,
  BotBroadcastDto,
  BotBroadcastIdDto,
  BotBroadcastListDto,
  CreateBroadcastDto,
  ListBroadcastsQuery,
  ListRecipientsQuery,
  PreviewBroadcastDto,
} from "./dto/broadcasts.dto";
import {
  BotScheduleActiveDto,
  BotScheduleDto,
  BotScheduleIdDto,
  CreateScheduleDto,
  ListSchedulesQuery,
  SetScheduleActiveDto,
  UpdateScheduleDto,
} from "./dto/schedules.dto";
import { SchedulesService } from "./schedules.service";

const BROADCAST_UPLOAD_DIR = "/var/www/e-murojaat/uploads/broadcasts";
const PHOTO_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm"]);
const DOC_EXTS = new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".zip", ".txt"]);

@Controller("broadcasts")
export class BroadcastsController {
  constructor(
    private readonly broadcasts: BroadcastsService,
    private readonly schedules: SchedulesService,
  ) {}

  @Get()
  @RequireAnyPermission("broadcast.send", "broadcast.district_remind")
  list(@CurrentUser() user: RequestUser, @Query() query: ListBroadcastsQuery) {
    return this.broadcasts.list(toScope(user), query);
  }

  /**
   * ⚠️ `POST`, `GET` EMAS: auditoriya hajmini so'rash uchun hudud va
   * auditoriya tanasi kerak va ularni URL ga yozish filtrlarni
   * server loglariga tarqatardi.
   *
   * ⚠️ HECH NARSA YUBORMAYDI — faqat sanaydi.
   */
  @Post("upload")
  @HttpCode(200)
  @RequirePermissions("broadcast.send")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({
        destination: (_req, _file, cb) => {
          fs.mkdirSync(BROADCAST_UPLOAD_DIR, { recursive: true });
          cb(null, BROADCAST_UPLOAD_DIR);
        },
        filename: (_req, file, cb) => {
          const ext = path.extname(file.originalname || "").toLowerCase();
          cb(null, `${Date.now()}_${randomBytes(8).toString("hex")}${ext}`);
        },
      }),
      limits: { fileSize: 50 * 1024 * 1024 },
    }),
  )
  uploadMedia(@UploadedFile() file?: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException("Fayl yuklanmadi");
    }
    const ext = path.extname(file.originalname || file.filename || "").toLowerCase();
    let mediaType: "photo" | "video" | "document" | null = null;
    if (PHOTO_EXTS.has(ext)) mediaType = "photo";
    else if (VIDEO_EXTS.has(ext)) mediaType = "video";
    else if (DOC_EXTS.has(ext)) mediaType = "document";
    if (!mediaType) {
      fs.unlink(file.path, () => undefined);
      throw new BadRequestException("Ruxsat etilmagan fayl turi");
    }
    return {
      mediaType,
      mediaPath: file.path,
      mediaName: file.originalname,
      size: file.size,
    };
  }

  @Post("preview")
  @HttpCode(200)
  @RequireAnyPermission("broadcast.send", "broadcast.district_remind")
  preview(@Body() dto: PreviewBroadcastDto, @CurrentUser() user: RequestUser) {
    return this.broadcasts.preview(dto, toScope(user));
  }

  /**
   * SINOV XABARI — FAQAT YUBORUVCHIGA.
   *
   * ⚠️ `@Post("test")` `@Post(":id/...")` DAN OLDIN TURISHI SHART:
   * NestJS yo'llarni E'LON TARTIBIDA solishtiradi va pastda qolsa,
   * "test" so'zi `id` bo'lib o'qilardi (`export/unassigned-groups`
   * dagi ayni tuzoq).
   *
   * ⚠️ YOZUV YARATILMAYDI: sinov — tarqatma emas va u tarixga
   * tushsa, "nechta tarqatma yuborildi" degan son buzilardi.
   */
  @Post("test")
  @HttpCode(200)
  @RequirePermissions("broadcast.send")
  test(@Body() dto: CreateBroadcastDto, @CurrentUser() user: RequestUser) {
    return this.broadcasts.testSend(dto, user.id);
  }

  @Post()
  @RequireAnyPermission("broadcast.send", "broadcast.district_remind")
  create(@Body() dto: CreateBroadcastDto, @CurrentUser() user: RequestUser) {
    return this.broadcasts.create(dto, toScope(user), "panel");
  }

  // ═══════════════════════════════════════════════════════════════
  //  TAKRORIY TARQATMA — QOIDALAR
  // ═══════════════════════════════════════════════════════════════

  /**
   * ⚠️ HAMMA `schedules` YO'LI `:id` DAN OLDIN TURISHI SHART:
   * NestJS yo'llarni E'LON TARTIBIDA solishtiradi va pastda
   * qolsa, "schedules" so'zi tarqatma `id` si bo'lib o'qilardi —
   * javob 404 bo'lib, sababi ko'rinmasdi (`@Post("test")` va
   * `export/unassigned-groups` dagi ayni tuzoq).
   */
  @Get("schedules")
  @RequirePermissions("broadcast.send")
  listSchedules(@CurrentUser() user: RequestUser, @Query() query: ListSchedulesQuery) {
    return this.schedules.list(toScope(user), query);
  }

  @Post("schedules")
  @RequirePermissions("broadcast.send")
  createSchedule(@Body() dto: CreateScheduleDto, @CurrentUser() user: RequestUser) {
    return this.schedules.create(dto, toScope(user));
  }

  @Get("schedules/:id")
  @RequirePermissions("broadcast.send")
  findSchedule(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.schedules.findOne(id, toScope(user));
  }

  @Patch("schedules/:id")
  @RequirePermissions("broadcast.send")
  updateSchedule(
    @Param("id") id: string,
    @Body() dto: UpdateScheduleDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.schedules.update(id, dto, toScope(user));
  }

  /**
   * TO'XTATADI YOKI QAYTA YOQADI.
   *
   * ⚠️ O'CHIRISHDAN ALOHIDA AMAL: to'xtatish qaytarib bo'ladigan
   * qaror, o'chirish esa yo'q. Bitta tugmada bo'lsa, "bir kunga
   * to'xtatib qo'yaman" degan odam qoidani butunlay yo'qotardi.
   */
  @Post("schedules/:id/active")
  @HttpCode(200)
  @RequirePermissions("broadcast.send")
  setScheduleActive(
    @Param("id") id: string,
    @Body() dto: SetScheduleActiveDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.schedules.setActive(id, dto.isActive, toScope(user));
  }

  @Delete("schedules/:id")
  @RequirePermissions("broadcast.send")
  removeSchedule(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.schedules.remove(id, toScope(user));
  }

  /**
   * ⚠️ HOLAT SO'RALIB TURILADI: tarqatma fon'da ketadi va panel
   * "qancha yuborildi" degan savolga javobni shu yerdan oladi.
   */
  @Get(":id")
  @RequireAnyPermission("broadcast.send", "broadcast.district_remind")
  findOne(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.broadcasts.findOne(id, toScope(user));
  }

  /**
   * YETKAZISH JURNALI.
   *
   * ⚠️ AYNI RUXSAT (`broadcast.send`): jurnalda chat id'lari va
   * nomlari bor, ya'ni u tarqatma yuborgan odamning o'z ishi —
   * alohida ruxsat qo'shilsa, u hech kimga berilmay, funksiya
   * o'lik qolardi.
   */
  @Get(":id/recipients")
  @RequireAnyPermission("broadcast.send", "broadcast.district_remind")
  recipients(
    @Param("id") id: string,
    @CurrentUser() user: RequestUser,
    @Query() query: ListRecipientsQuery,
  ) {
    return this.broadcasts.recipients(id, toScope(user), query);
  }

  /**
   * TO'XTATADI.
   *
   * ⚠️ YUBORILGANLARNI QAYTARIB BO'LMAYDI: to'xtatish faqat
   * QOLGANLARINI to'xtatadi va panel buni ochiq aytadi.
   */
  @Post(":id/cancel")
  @HttpCode(200)
  @RequireAnyPermission("broadcast.send", "broadcast.district_remind")
  cancel(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.broadcasts.cancel(id, toScope(user));
  }

  /**
   * YETIB BORMAGANLARIGA QAYTA YUBORADI.
   *
   * ⚠️ YANGI TARQATMA YARATILADI: eskisi append-only dalil va
   * uning sonlarini o'zgartirish yozuvni soxtalashtirardi.
   */
  @Post(":id/retry")
  @HttpCode(200)
  @RequirePermissions("broadcast.send")
  retry(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.broadcasts.retry(id, toScope(user));
  }
}

/**
 * BOTDAGI ADMIN PANELI.
 *
 * ⚠️ HAMMA ENDPOINT `@BotOnly()`: bu yerda xodim JWT'si YO'Q va
 * bo'lmaydi — bot `X-Bot-Key` bilan kiradigan ishonchli XIZMAT
 * (`bot-citizens.controller.ts` izohi).
 *
 * ⚠️ `@RequirePermissions` QO'YILMAYDI: u `request.user` ni talab
 * qiladi, bot so'rovida esa u to'ldirilmaydi. Huquq
 * `BotAdminService.resolve` ichida, `telegramId` bo'yicha topilgan
 * xodimda tekshiriladi.
 */
@Controller("bot/admin")
export class BotAdminController {
  constructor(
    private readonly admins: BotAdminService,
    private readonly broadcasts: BroadcastsService,
    private readonly schedules: SchedulesService,
  ) {}

  /**
   * "MEN KIMMAN" — botdagi panel shu javobga qarab ochiladi.
   *
   * ⚠️ 403 ODATIY JAVOB, XATO EMAS: `/admin` ni istalgan fuqaro
   * yozishi mumkin va bot o'shanda shunchaki "bu bo'lim siz uchun
   * emas" deydi.
   */
  @BotOnly()
  @Post("me")
  @HttpCode(200)
  async me(@Body() dto: BotAdminDto) {
    const admin = await this.admins.resolve(dto.telegramId);

    return {
      firstName: admin.firstName,
      lastName: admin.lastName,
      districtName: admin.districtName,
      provinceWide: admin.provinceWide,
    };
  }

  @BotOnly()
  @Post("territory")
  @HttpCode(200)
  async territory(@Body() dto: BotAdminDto) {
    const admin = await this.admins.resolve(dto.telegramId);
    return this.admins.territory(admin.scope);
  }

  @BotOnly()
  @Post("broadcasts/preview")
  @HttpCode(200)
  async preview(@Body() dto: BotAudienceQueryDto) {
    const admin = await this.admins.resolve(dto.telegramId);

    return this.broadcasts.preview(
      {
        audience: dto.audience,
        districtId: dto.districtId,
        mahallaId: dto.mahallaId,
        activeDays: dto.activeDays,
      },
      admin.scope,
    );
  }

  @BotOnly()
  @Post("broadcasts")
  async create(@Body() dto: BotBroadcastDto) {
    const admin = await this.admins.resolve(dto.telegramId);

    /*
     * ⚠️ MAYDONLAR SANAB O'TILMAYDI: avval ular qo'lda
     * ko'chirilardi va tarqatmaga yangi imkoniyat (tugma, ovozsiz,
     * rejalashtirish) qo'shilganda botdan kelgani JIMGINA tushib
     * qolardi — bot "tugma qo'ydim" deb o'ylab, xabar tugmasiz
     * ketardi.
     *
     * ⚠️ `telegramId` CHIQARIB TASHLANADI: u faqat adminni topish
     * uchun edi (`resolve`) va tarqatma yozuviga tushishi kerak
     * emas — kim yuborgani `createdBy` da, xodim id'si bilan.
     */
    const { telegramId: _admin, ...content } = dto;

    return this.broadcasts.create(content, admin.scope, "bot");
  }

  @BotOnly()
  @Post("broadcasts/list")
  @HttpCode(200)
  async list(@Body() dto: BotBroadcastListDto) {
    const admin = await this.admins.resolve(dto.telegramId);

    return this.broadcasts.list(admin.scope, {
      page: 1,
      limit: dto.limit ?? 5,
      skip: 0,
    } as ListBroadcastsQuery);
  }

  /**
   * ⚠️ BITTA TARQATMA HOLATI: bot "yuborildi/yuborilmadi" sonini
   * ko'rsatish uchun so'raydi. Tarqatma fon'da ketadi, ya'ni darhol
   * javob bo'lmaydi.
   */
  /**
   * ⚠️ `broadcasts/cancel` `broadcasts/:id` DAN OLDIN: NestJS
   * yo'llarni e'lon tartibida solishtiradi va pastda qolsa,
   * "cancel" so'zi `id` bo'lib o'qilardi.
   */
  @BotOnly()
  @Post("broadcasts/cancel")
  @HttpCode(200)
  async cancel(@Body() dto: BotBroadcastIdDto) {
    const admin = await this.admins.resolve(dto.telegramId);
    return this.broadcasts.cancel(dto.broadcastId, admin.scope);
  }

  // ═══════════════════════════════════════════════════════════════
  //  TAKRORIY TARQATMA — BOTDAN
  // ═══════════════════════════════════════════════════════════════

  /**
   * ⚠️ `broadcasts/schedules*` `broadcasts/:id` DAN OLDIN:
   * ikkalasi ham ikki bo'lakli va NestJS birinchi mos kelganini
   * oladi — pastda qolsa, "schedules" so'zi tarqatma id'si bo'lib
   * o'qilardi.
   *
   * ⚠️ BOTDA HAM BOR, CHUNKI PANEL HAR DOIM QO'L OSTIDA EMAS:
   * rais telefonida "ertalabki e'lon chiqdimi, keyingisi
   * qachon" degan savolga javob kerak bo'ladi. Xizmat esa
   * AYNI (`SchedulesService`) — nusxa yozilsa, vaqt hisobi ikki
   * joyda ajralib ketardi.
   */
  @BotOnly()
  @Post("broadcasts/schedules/list")
  @HttpCode(200)
  async listSchedules(@Body() dto: BotAdminDto) {
    const admin = await this.admins.resolve(dto.telegramId);
    return this.schedules.list(admin.scope, {});
  }

  @BotOnly()
  @Post("broadcasts/schedules/active")
  @HttpCode(200)
  async setScheduleActive(@Body() dto: BotScheduleActiveDto) {
    const admin = await this.admins.resolve(dto.telegramId);
    return this.schedules.setActive(dto.scheduleId, dto.isActive, admin.scope);
  }

  @BotOnly()
  @Post("broadcasts/schedules/delete")
  @HttpCode(200)
  async removeSchedule(@Body() dto: BotScheduleIdDto) {
    const admin = await this.admins.resolve(dto.telegramId);
    return this.schedules.remove(dto.scheduleId, admin.scope);
  }

  @BotOnly()
  @Post("broadcasts/schedules")
  async createSchedule(@Body() dto: BotScheduleDto) {
    const admin = await this.admins.resolve(dto.telegramId);

    const { telegramId: _admin, ...content } = dto;

    return this.schedules.create(content, admin.scope);
  }

  @BotOnly()
  @Post("broadcasts/:id")
  @HttpCode(200)
  async findOne(@Param("id") id: string, @Body() dto: BotAdminDto) {
    const admin = await this.admins.resolve(dto.telegramId);
    return this.broadcasts.findOne(id, admin.scope);
  }
}
