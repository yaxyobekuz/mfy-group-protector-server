/**
 * TAKRORIY TARQATMA — QOIDALAR.
 *
 * ⚠️ QOIDA VA YUBORILGAN XABAR — IKKI ALOHIDA JADVAL
 * (`BroadcastSchedule` / `Broadcast`). Qoida har ishga tushganda
 * YANGI `Broadcast` yozuvini yaratadi, ya'ni har yuborishning o'z
 * soni, o'z yetkazish jurnali va o'z vaqti bo'ladi.
 *
 * Bitta qatorda saqlansa, har aylanishda sonlar qayta yozilib,
 * "kecha nechta odam oldi" degan savolga javob YO'QOLARDI —
 * `Broadcast` esa append-only dalil (doktrina).
 *
 * ⚠️ MAZMUN NUSXA SIFATIDA KO'CHIRILADI, HAVOLA QILINMAYDI:
 * qoidani keyin tahrirlash o'tgan yuborishlarning matnini ham
 * o'zgartirib yuborardi.
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import {
  BroadcastAudience,
  BroadcastRepeat,
  BroadcastStatus,
  Prisma,
} from "@prisma/client";

import {
  canTouchDistrict,
  districtScopeWhere,
  isProvinceWide,
  type ScopeContext,
} from "../../common/scope.util";
import { PrismaService } from "../../prisma/prisma.service";
import { BroadcastsService } from "./broadcasts.service";
import { nextRunAt, validateRepeat, type RepeatRule } from "./next-run";
import type {
  CreateScheduleDto,
  ListSchedulesQuery,
  UpdateScheduleDto,
} from "./dto/schedules.dto";

@Injectable()
export class SchedulesService {
  private readonly logger = new Logger(SchedulesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly broadcasts: BroadcastsService,
  ) {}

  // ═══════════════════════════════════════════════════════════════
  //  YARATISH VA TAHRIRLASH
  // ═══════════════════════════════════════════════════════════════

  /**
   * ⚠️ HUDUD TEKSHIRUVI `BroadcastsService` DAGI BILAN AYNI
   * QOIDADAN: tuman qamrovli xodim butun viloyatga takroriy
   * tarqatma ham qo'ya olmaydi — aks holda bir martalik
   * cheklovni aylanib o'tish yo'li paydo bo'lardi.
   */
  private async resolveScope(
    dto: { districtId?: string; mahallaId?: string },
    scope: ScopeContext,
  ): Promise<{ districtId: string | null; mahallaId: string | null }> {
    let districtId = dto.districtId ?? null;
    let mahallaId = dto.mahallaId ?? null;

    if (mahallaId) {
      const mahalla = await this.prisma.mahalla.findUnique({
        where: { id: mahallaId },
        select: { id: true, districtId: true },
      });
      if (!mahalla) throw new NotFoundException("MFY topilmadi");

      if (districtId && districtId !== mahalla.districtId) {
        throw new BadRequestException("Tanlangan MFY bu tumanga tegishli emas");
      }
      districtId = mahalla.districtId;
    }

    if (!isProvinceWide(scope)) {
      if (!districtId) {
        throw new ForbiddenException(
          "Butun viloyatga yuborish uchun viloyat qamrovi kerak — tuman yoki MFY tanlang",
        );
      }
      if (!canTouchDistrict(scope, districtId)) {
        throw new ForbiddenException("Bu tuman sizning qamrovingizda emas");
      }
    } else if (districtId && !canTouchDistrict(scope, districtId)) {
      throw new ForbiddenException("Bu tuman sizning qamrovingizda emas");
    }

    return { districtId, mahallaId };
  }

  /** Qoidadan vaqt hisobi uchun shakl yasaydi. */
  private toRule(row: {
    repeat: BroadcastRepeat;
    times: string[];
    weekdays: number[];
    minute: number | null;
    startsAt: Date | null;
    endsAt: Date | null;
  }): RepeatRule {
    return {
      repeat: row.repeat,
      times: row.times,
      weekdays: row.weekdays,
      minute: row.minute,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
    };
  }

  async create(dto: CreateScheduleDto, scope: ScopeContext) {
    const { districtId, mahallaId } = await this.resolveScope(dto, scope);

    const rule: RepeatRule = {
      repeat: dto.repeat,
      times: dto.times ?? [],
      weekdays: dto.weekdays ?? [],
      minute: dto.minute ?? 0,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : null,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : null,
    };

    /**
     * ⚠️ TEKSHIRUV YOZUVDAN OLDIN: nosoz qoida bazada "hech qachon
     * ishlamaydigan" qator bo'lib qolardi va xodim uni panelda
     * ko'rib, nega chiqmayotganini izlab yurardi.
     */
    const problem = validateRepeat(rule);
    if (problem) throw new BadRequestException(problem);

    const first = nextRunAt(rule, new Date());

    /**
     * ⚠️ BIRINCHI VAQT TOPILMASA RAD ETILADI: "tugash muddati
     * o'tib ketgan" qoida yaratilib, hech qachon ishlamasdi.
     */
    if (!first) {
      throw new BadRequestException(
        "Bu qoida hech qachon ishga tushmaydi — muddatni tekshiring",
      );
    }

    const pin = this.allowPin(dto.audience, dto.pinMessage);

    return this.prisma.broadcastSchedule.create({
      data: {
        title: dto.title?.trim() || null,
        audience: dto.audience,
        mode: dto.mode,
        text: dto.message?.trim() || null,
        fromChatId: dto.fromChatId ?? null,
        sourceMessageId: dto.sourceMessageId ?? null,
        districtId,
        mahallaId,
        activeDays:
          dto.audience === BroadcastAudience.citizens_active
            ? (dto.activeDays ?? 30)
            : null,
        chatIds: dto.audience === BroadcastAudience.chats ? (dto.chatIds ?? []) : [],
        parseMode: dto.parseMode ?? undefined,
        disablePreview: dto.disablePreview ?? true,
        silent: dto.silent ?? false,
        pinMessage: pin,
        buttons: dto.buttons?.length
          ? (dto.buttons as unknown as Prisma.InputJsonValue)
          : undefined,
        repeat: dto.repeat,
        times: rule.times,
        weekdays: rule.weekdays,
        minute: dto.minute ?? 0,
        startsAt: rule.startsAt,
        endsAt: rule.endsAt,
        nextRunAt: first,
        createdBy: scope.userId,
      },
      select: this.select,
    });
  }

  /**
   * ⚠️ QADASH FAQAT CHAT AUDITORIYASIDA (bir martalik tarqatmadagi
   * ayni qoida): shaxsiy chatda Telegram uni rad etadi va
   * hisobotda yolg'on "xato" paydo bo'lardi.
   */
  private allowPin(audience: BroadcastAudience, requested?: boolean): boolean {
    return (
      requested === true &&
      audience !== BroadcastAudience.citizens &&
      audience !== BroadcastAudience.citizens_active
    );
  }

  async update(id: string, dto: UpdateScheduleDto, scope: ScopeContext) {
    const current = await this.findOne(id, scope);

    const rule: RepeatRule = {
      repeat: dto.repeat ?? current.repeat,
      times: dto.times ?? current.times,
      weekdays: dto.weekdays ?? current.weekdays,
      minute: dto.minute ?? current.minute,
      startsAt: dto.startsAt ? new Date(dto.startsAt) : current.startsAt,
      endsAt: dto.endsAt ? new Date(dto.endsAt) : current.endsAt,
    };

    const problem = validateRepeat(rule);
    if (problem) throw new BadRequestException(problem);

    /**
     * ⚠️ KEYINGI VAQT QAYTA HISOBLANADI: vaqt o'zgartirilgandan
     * keyin eski `nextRunAt` qolib ketsa, e'lon ESKI vaqtda bir
     * marta chiqib, keyin yangisiga o'tardi — va buni hech narsa
     * tushuntirmasdi.
     */
    const next = nextRunAt(rule, new Date());

    return this.prisma.broadcastSchedule.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title?.trim() || null } : {}),
        ...(dto.message !== undefined ? { text: dto.message?.trim() || null } : {}),
        ...(dto.parseMode !== undefined ? { parseMode: dto.parseMode } : {}),
        ...(dto.disablePreview !== undefined
          ? { disablePreview: dto.disablePreview }
          : {}),
        ...(dto.silent !== undefined ? { silent: dto.silent } : {}),
        ...(dto.pinMessage !== undefined
          ? { pinMessage: this.allowPin(current.audience, dto.pinMessage) }
          : {}),
        ...(dto.buttons !== undefined
          ? {
              buttons: dto.buttons.length
                ? (dto.buttons as unknown as Prisma.InputJsonValue)
                : Prisma.DbNull,
            }
          : {}),
        repeat: rule.repeat,
        times: rule.times,
        weekdays: rule.weekdays,
        minute: rule.minute ?? 0,
        startsAt: rule.startsAt,
        endsAt: rule.endsAt,
        nextRunAt: next,
        // ⚠️ ESKI NOSOZLIK TOZALANADI: xodim qoidani tuzatgandan
        // keyin ham panelda qizil xato turib qolardi.
        lastError: null,
      },
      select: this.select,
    });
  }

  /**
   * TO'XTATADI YOKI QAYTA YOQADI.
   *
   * ⚠️ O'CHIRISH EMAS: qoida o'chirilsa, u yaratgan tarqatmalar
   * tarixda "qayerdan kelgani" noma'lum bo'lib qolardi.
   *
   * ⚠️ QAYTA YOQILGANDA VAQT HOZIRDAN HISOBLANADI: eski
   * `nextRunAt` saqlansa, uch kun to'xtab turgan qoida yoqilishi
   * bilan DARHOL chiqib ketardi.
   */
  async setActive(id: string, isActive: boolean, scope: ScopeContext) {
    const current = await this.findOne(id, scope);

    const next = isActive ? nextRunAt(this.toRule(current), new Date()) : null;

    if (isActive && !next) {
      throw new BadRequestException(
        "Qoidaning muddati tugagan — avval vaqtini o'zgartiring",
      );
    }

    return this.prisma.broadcastSchedule.update({
      where: { id },
      data: { isActive, nextRunAt: next, lastError: null },
      select: this.select,
    });
  }

  async remove(id: string, scope: ScopeContext) {
    await this.findOne(id, scope);
    await this.prisma.broadcastSchedule.delete({ where: { id } });
    return { id };
  }

  // ═══════════════════════════════════════════════════════════════
  //  O'QISH
  // ═══════════════════════════════════════════════════════════════

  /**
   * ⚠️ RO'YXAT VA TAFSILOT BITTA SHAKLDAN: ikki joyda yozilsa,
   * maydon qo'shilganda bittasi unutilardi.
   */
  private readonly select = {
    id: true,
    title: true,
    audience: true,
    mode: true,
    text: true,
    districtId: true,
    activeDays: true,
    parseMode: true,
    disablePreview: true,
    silent: true,
    pinMessage: true,
    buttons: true,
    repeat: true,
    times: true,
    weekdays: true,
    minute: true,
    startsAt: true,
    endsAt: true,
    isActive: true,
    nextRunAt: true,
    lastRunAt: true,
    runCount: true,
    lastError: true,
    createdAt: true,
    district: { select: { id: true, name: true } },
    mahalla: { select: { id: true, name: true } },
    author: { select: { id: true, firstName: true, lastName: true } },
  } satisfies Prisma.BroadcastScheduleSelect;

  async list(scope: ScopeContext, query: ListSchedulesQuery) {
    return this.prisma.broadcastSchedule.findMany({
      where: {
        ...(isProvinceWide(scope) ? {} : districtScopeWhere(scope)),
        ...(query.isActive !== undefined ? { isActive: query.isActive } : {}),
      },
      /**
       * ⚠️ FAOLLARI YUQORIDA, KEYIN KEYINGI VAQT BO'YICHA:
       * to'xtatilgan qoidalar ro'yxat boshini egallasa, xodim
       * "bugun nima chiqadi" degan savolga javob izlab, pastga
       * surib yurardi.
       */
      orderBy: [{ isActive: "desc" }, { nextRunAt: "asc" }, { createdAt: "desc" }],
      select: this.select,
    });
  }

  async findOne(id: string, scope: ScopeContext) {
    const row = await this.prisma.broadcastSchedule.findUnique({
      where: { id },
      select: this.select,
    });
    if (!row) throw new NotFoundException("Takroriy tarqatma topilmadi");

    if (!isProvinceWide(scope) && !canTouchDistrict(scope, row.districtId)) {
      throw new ForbiddenException("Bu qoida sizning qamrovingizda emas");
    }

    return row;
  }

  // ═══════════════════════════════════════════════════════════════
  //  ISHGA TUSHIRISH — JOB UCHUN
  // ═══════════════════════════════════════════════════════════════

  /**
   * VAQTI KELGAN QOIDALAR.
   *
   * ⚠️ FAQAT FAOLLARI VA FAQAT VAQTI KELGANLARI: indeks aynan shu
   * ikki maydon bo'yicha (`isActive`, `nextRunAt`).
   */
  async due(): Promise<string[]> {
    const rows = await this.prisma.broadcastSchedule.findMany({
      where: { isActive: true, nextRunAt: { lte: new Date() } },
      select: { id: true },
      orderBy: { nextRunAt: "asc" },
      take: 20,
    });

    return rows.map((row) => row.id);
  }

  /**
   * QOIDANI ISHGA TUSHIRADI — BIR MARTA.
   *
   * ⚠️ O'TKAZIB YUBORILGAN VAQTLAR QUVIB YETILMAYDI: server uch
   * soat yiqilib tursa, soatlik qoida UCH MARTA emas, BIR marta
   * chiqadi va keyingi vaqt HOZIRDAN hisoblanadi. Aks holda
   * aholiga ketma-ket uchta bir xil xabar borardi — va bu eng
   * yomon turdagi nosozlik, chunki uni qaytarib bo'lmaydi.
   *
   * ⚠️ KEYINGI VAQT YUBORISHDAN OLDIN YOZILADI: yuborish uzoq
   * davom etadi (minglab xabar) va shu orada job yana urilsa,
   * AYNI qoida ikkinchi marta ishga tushardi.
   */
  async fire(id: string): Promise<void> {
    const schedule = await this.prisma.broadcastSchedule.findUnique({ where: { id } });
    if (!schedule || !schedule.isActive) return;

    const now = new Date();
    const next = nextRunAt(this.toRule(schedule), now);

    await this.prisma.broadcastSchedule.update({
      where: { id },
      data: {
        nextRunAt: next,
        lastRunAt: now,
        runCount: { increment: 1 },
        /**
         * ⚠️ KEYINGI VAQT YO'Q — QOIDA O'ZI TO'XTAYDI: muddati
         * tugagan qoida ro'yxatda "faol" bo'lib turib, hech
         * qachon chiqmasdi.
         */
        ...(next ? {} : { isActive: false }),
        lastError: null,
      },
    });

    /**
     * ⚠️ TARQATMA YOZUVI TO'G'RIDAN-TO'G'RI YARATILADI, `create`
     * ORQALI EMAS: `create` qamrovni qayta tekshiradi va
     * `scope.userId` talab qiladi — bu yerda esa "kim yuborgani"
     * allaqachon ma'lum (qoida muallifi) va qamrov qoida
     * yaratilganda tekshirilgan.
     */
    const broadcast = await this.prisma.broadcast.create({
      data: {
        title: schedule.title,
        audience: schedule.audience,
        mode: schedule.mode,
        text: schedule.text,
        fromChatId: schedule.fromChatId,
        sourceMessageId: schedule.sourceMessageId,
        districtId: schedule.districtId,
        mahallaId: schedule.mahallaId,
        activeDays: schedule.activeDays,
        chatIds: schedule.chatIds,
        parseMode: schedule.parseMode,
        disablePreview: schedule.disablePreview,
        silent: schedule.silent,
        pinMessage: schedule.pinMessage,
        buttons: schedule.buttons ?? Prisma.DbNull,
        status: BroadcastStatus.pending,
        createdBy: schedule.createdBy,
        via: "schedule",
        scheduleId: schedule.id,
      },
      select: { id: true },
    });

    await this.broadcasts.run(broadcast.id).catch(async (error: Error) => {
      this.logger.error(`Takroriy tarqatma ${id} yiqildi: ${error.message}`);

      /**
       * ⚠️ NOSOZLIK QOIDAGA YOZILADI, LEKIN U TO'XTAMAYDI: bir
       * martalik tarmoq uzilishi butun qoidani o'chirib qo'yardi
       * va xodim buni haftalar o'tib sezardi.
       */
      await this.prisma.broadcastSchedule
        .update({ where: { id }, data: { lastError: error.message } })
        .catch(() => undefined);
    });
  }
}
