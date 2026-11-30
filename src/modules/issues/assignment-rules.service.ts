/**
 * IJROCHI QOIDASI — TUMAN × YO'NALISH → XODIM.
 *
 * ── MUAMMO ────────────────────────────────────────────────────────────
 *
 * Murojaat kelganda u NAVBATGA tushadi va kimdir uni ochib, ijrochi
 * tanlashi kerak. Amalda bu qadam KECHIKADI: hudud ko'p, yo'nalish ko'p
 * va "bu kimning ishi" degan savolga javob har safar qo'lda
 * izlanadi. SLA esa murojaat YARATILGAN paytdan hisoblanadi — ya'ni
 * kechikkan taqsimot muddatni yeb qo'yadi.
 *
 * ── YECHIM ────────────────────────────────────────────────────────────
 *
 * Javob aslida OLDINDAN MA'LUM: "Asaka tumanidagi ichimlik suvi —
 * Aliyev". Shuning uchun u jadvalga yoziladi va murojaat yaratilishi
 * bilan ijrochi O'ZI qo'yiladi.
 *
 * ── NIMA UCHUN TUMAN, MFY EMAS ────────────────────────────────────────
 *
 * ⚠️ AVVAL QOIDA MFY DARAJASIDA EDI (`mahalla_assignees`) va u OLIB
 * TASHLANDI. Sabab o'lchovda: viloyatda 878 MFY va 22 ta eng aniq
 * yo'nalish bor — to'liq jadval 19 000 ga yaqin katakcha bo'lardi va
 * uni hech kim oxirigacha to'ldirmasdi. To'ldirilmagan katakcha esa
 * avtomatik taqsimotni JIMGINA o'chirib qo'yadi: murojaat ijrochisiz
 * navbatda qoladi va panelda hammasi joyidek ko'rinadi.
 *
 * ⚠️ VA JAVOB AMALDA HAM TUMAN DARAJASIDA: ichimlik suvi bilan
 * tumandagi filial shug'ullanadi, har mahallada alohida odam yo'q.
 * MFY darajasidagi jadval o'sha bitta odamni 54 marta yozib
 * qo'yishni talab qilardi — va yangi xodim kelganda 54 katakchani
 * qo'lda almashtirish kerak bo'lardi.
 *
 * ⚠️ KALIT — TUMAN VA YO'NALISH BIRGALIKDA: faqat tuman bo'yicha
 * qoida bo'lsa, bitta odamga tumanning HAMMA muammosi tushardi; faqat
 * yo'nalish bo'yicha bo'lsa, viloyatdagi barcha suv muammosi bitta
 * xodimga ketardi.
 *
 * ⚠️ MUROJAAT BARIBIR MFY NI SAQLAYDI (`Issue.mahallaId`): qoida tuman
 * darajasida, hisobot esa MFY darajasida qoladi. "Qaysi mahallada ko'p"
 * va "kim hal qiladi" — ikki boshqa savol.
 *
 * ── NIMA UCHUN HOLAT `new` BO'LIB QOLADI ──────────────────────────────
 *
 * ⚠️ AVTOMATIK BIRIKTIRISH `in_progress` QILMAYDI, garchi QO'LDA
 * biriktirish shunday qilsa ham (`issues.service.ts#assign`). Farq
 * ma'noda: qo'lda biriktirishda ODAM murojaatni O'QIGAN va kimgadir
 * bergan — ya'ni ish boshlangan. Avtomatik biriktirishda esa uni hali
 * HECH KIM ko'rmagan. Holatni `in_progress` qilish "ish ketyapti"
 * degan YOLG'ON ko'rsatkich berardi va yangi murojaatlar ro'yxati
 * bo'sh bo'lib qolardi.
 *
 * ── NIMA UCHUN QOIDA JONLI O'QILMAYDI ─────────────────────────────────
 *
 * ⚠️ `Issue.assigneeId` — NUSXA. Qoida keyin o'zgartirilsa, ALLAQACHON
 * yaratilgan murojaatning ijrochisi O'ZGARMAYDI. Aks holda "o'tgan oy
 * kim ishlagan" degan savolga javob yo'qolardi (`Issue.mahallaId`
 * muhrlangani bilan AYNI sabab).
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";

import { ScopeKind } from "@prisma/client";

import {
  canTouchDistrict,
  districtScopeWhere,
  type ScopeContext,
} from "../../common/scope.util";
import { PrismaService } from "../../prisma/prisma.service";
import type {
  ListAssignmentRulesQuery,
  SaveAssignmentRuleDto,
} from "./dto/issues.dto";

/** Topilgan qoida — murojaat yaratishda ishlatiladigan qism. */
export interface ResolvedAssignment {
  userId: string;
  /** Qoidada ko'rsatilgan muddat (soat) — bo'lmasa yo'nalishniki. */
  slaHours: number | null;
}

@Injectable()
export class AssignmentRulesService {
  private readonly logger = new Logger(AssignmentRulesService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * TUMAN va yo'nalish bo'yicha ijrochini topadi.
   *
   * ⚠️ `null` — QOIDA YO'Q va bu BUTUNLAY NORMAL holat: murojaat
   * avvalgidek navbatda qoladi. Avtomatik taqsimot — QULAYLIK, oqimning
   * sharti emas.
   *
   * ⚠️ XODIM FAOLLIGI TEKSHIRILADI: arxivlangan xodim panelga kira
   * olmaydi va unga biriktirilgan murojaat hech kim ko'rmaydigan joyda
   * qolib ketardi (`issues.service.ts#assign` dagi ayni tekshiruv).
   */
  async resolve(
    districtId: string | null | undefined,
    categoryId: string,
  ): Promise<ResolvedAssignment | null> {
    if (!districtId) return null;

    try {
      const rule = await this.prisma.districtAssignee.findUnique({
        where: { districtId_categoryId: { districtId, categoryId } },
        select: {
          slaHours: true,
          isActive: true,
          user: { select: { id: true, isActive: true, isArchived: true } },
        },
      });

      if (!rule || !rule.isActive) return null;
      if (!rule.user.isActive || rule.user.isArchived) return null;

      return { userId: rule.user.id, slaHours: rule.slaHours };
    } catch (error) {
      /**
       * ⚠️ XATO YUTILADI: avtomatik taqsimot MUROJAATNI YO'QOTMASLIGI
       * kerak. Qoida o'qilmasa, murojaat ijrochisiz yaratiladi va
       * odam uni qo'lda biriktiradi — bu eski, ishlaydigan yo'l.
       */
      this.logger.warn(
        `Ijrochi qoidasi o'qilmadi (${districtId}/${categoryId}): ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * MUROJAAT YARATISHDA QO'YILADIGAN MAYDONLAR.
   *
   * ⚠️ MFY QABUL QILINADI, TUMAN ESA SHU YERDA TOPILADI: murojaatda
   * `Issue.mahallaId` bor, `districtId` esa YO'Q (hudud bir joyda
   * saqlanadi — doktrina). Chaqiruvchilarga tumanni o'zlari topish
   * yuklatilsa, uchta joyda (signal, panel, mobil) ayni so'rov
   * takrorlanardi va bittasi albatta unutilardi.
   *
   * ⚠️ MFY BO'LMASA QIDIRILMAYDI: botdan kelgan murojaatda hudud bo'sh
   * bo'lishi mumkin va o'shanda "qaysi tumanning ijrochisi" degan savol
   * javobsiz. Taxmin qilib biriktirish murojaatni BEGONA xodimga
   * yuborardi.
   *
   * ⚠️ MUDDAT SHU YERDA HISOBLANADI: qoidada o'z SLA'si bo'lsa, u
   * yo'nalishnikidan USTUN. Sabab amaliy — bir tumanda suv muammosi
   * 24 soatda, boshqasida 72 soatda hal bo'lishi mumkin.
   */
  async fieldsFor(
    mahallaId: string | null | undefined,
    categoryId: string,
    categorySlaHours: number,
  ): Promise<{ assigneeId: string; dueAt: Date } | null> {
    if (!mahallaId) return null;

    let districtId: string | null = null;

    try {
      const mahalla = await this.prisma.mahalla.findUnique({
        where: { id: mahallaId },
        select: { districtId: true },
      });
      districtId = mahalla?.districtId ?? null;
    } catch (error) {
      // ⚠️ XATO YUTILADI (`resolve` dagi ayni sabab): murojaat
      // ijrochisiz yaratiladi, lekin YO'QOLMAYDI.
      this.logger.warn(
        `MFY tumani o'qilmadi (${mahallaId}): ${(error as Error).message}`,
      );
      return null;
    }

    const rule = await this.resolve(districtId, categoryId);
    if (!rule) return null;

    const hours = rule.slaHours ?? categorySlaHours;

    return {
      assigneeId: rule.userId,
      dueAt: new Date(Date.now() + hours * 60 * 60 * 1000),
    };
  }

  // ═══════════════════════════════════════════════════════════════
  //  PANEL TOMONI — QOIDALARNI BOSHQARISH
  // ═══════════════════════════════════════════════════════════════

  /**
   * TUMANLAR VA ULARGA QO'YILGAN QOIDALAR.
   *
   * ⚠️ RO'YXAT TUMANDAN BOSHLANADI, QOIDADAN EMAS: panel "shu tumanda
   * qaysi yo'nalish KIMSIZ qolgan" degan savolga javob berishi kerak.
   * Faqat mavjud qoidalar ko'rsatilsa, BO'SH joylar ko'rinmay qolardi
   * — aynan ular esa muammo.
   *
   * ⚠️ TUMAN TANLASH SHART EMAS (MFY darajasidan farqi): 16 tuman ×
   * 22 yo'nalish bir so'rovga sig'adi va "avval tumanni tanlang"
   * degan qadam shunchaki keraksiz bosish bo'lardi. MFY darajasida u
   * majburiy edi — yuzlab yozuv × yo'nalish sahifani sekinlashtirardi.
   *
   * ⚠️ QAMROV MAJBURIY: tuman xodimi boshqa tumanning taqsimotini
   * ko'rmasligi kerak (`districtScopeWhere`).
   */
  async list(scope: ScopeContext, query: ListAssignmentRulesQuery) {
    const where: Record<string, unknown> = {
      isArchived: false,
      ...this.districtWhere(scope),
    };

    if (query.districtId) {
      /**
       * ⚠️ QAMROVDAN TASHQARI TUMAN SO'RALSA — RAD ETILADI, jim bo'sh
       * ro'yxat qaytarilmaydi: "ma'lumot yo'q" va "ruxsat yo'q" — ikki
       * boshqa javob va ularni aralashtirish xatoni yashirardi.
       */
      if (!canTouchDistrict(scope, query.districtId)) {
        throw new ForbiddenException("Bu tuman sizning qamrovingizda emas");
      }
      where.id = query.districtId;
    }

    const districts = await this.prisma.district.findMany({
      where,
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      select: {
        id: true,
        name: true,
        assignees: {
          where: { isActive: true },
          select: {
            id: true,
            categoryId: true,
            slaHours: true,
            category: { select: { id: true, name: true, icon: true, slaHours: true } },
            user: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                isActive: true,
                isArchived: true,
              },
            },
          },
        },
      },
    });

    return districts.map((district) => ({
      id: district.id,
      name: district.name,
      rules: district.assignees.map((rule) => ({
        id: rule.id,
        categoryId: rule.categoryId,
        category: rule.category,
        slaHours: rule.slaHours,
        user: rule.user,
        /**
         * ⚠️ "XODIM ARXIVLANGAN" HOLATI KO'RSATILADI: qoida bazada
         * turibdi, lekin ishlamaydi (`resolve` uni o'tkazmaydi).
         * Yashirilsa, ma'muriyat "ijrochi belgilangan" deb o'ylab
         * yuraverardi.
         */
        isBroken: !rule.user.isActive || rule.user.isArchived,
      })),
    }));
  }

  /**
   * ⚠️ `districtScopeWhere` TO'G'RIDAN-TO'G'RI ISHLAMAYDI: u
   * `districtId` ustuni bo'yicha filtrlaydi, bu yerda esa
   * `District` NING O'ZI so'raladi va kalit `id`. Yagona manba
   * o'zgartirilmaydi — shart shu yerda qayta yoziladi.
   */
  private districtWhere(scope: ScopeContext): Record<string, unknown> {
    const base = districtScopeWhere(scope);
    if (!("districtId" in base)) return {};
    return { id: base.districtId };
  }

  /**
   * QOIDANI QO'YADI YOKI O'ZGARTIRADI.
   *
   * ⚠️ `upsert`: bitta (tuman, yo'nalish) juftligiga BITTA ijrochi
   * (`@@unique`). Ikkitasi bo'lsa "qaysi biri" degan savol har
   * murojaatda TASODIFIY hal bo'lardi.
   *
   * ⚠️ MAVJUD MUROJAATLARGA TEGMAYDI: qoida KELAJAK uchun. O'tgan
   * murojaatlarni qayta taqsimlash "kim ishlagan" tarixini
   * o'chirardi.
   */
  async save(dto: SaveAssignmentRuleDto, scope: ScopeContext) {
    const district = await this.prisma.district.findUnique({
      where: { id: dto.districtId },
      select: { id: true, name: true, isArchived: true },
    });
    if (!district) throw new NotFoundException("Tuman topilmadi");

    /**
     * ⚠️ ARXIVLANGAN TUMANGA QOIDA QO'YILMAYDI: u ishlatilmaydi va
     * qoida jadvalda abadiy turib, hech qachon ishlamasdi.
     */
    if (district.isArchived) {
      throw new BadRequestException("Bu tuman arxivlangan");
    }

    if (!canTouchDistrict(scope, district.id)) {
      throw new ForbiddenException("Bu tuman sizning qamrovingizda emas");
    }

    const category = await this.prisma.issueCategory.findUnique({
      where: { id: dto.categoryId },
      select: {
        id: true,
        isActive: true,
        name: true,
        _count: { select: { children: true } },
      },
    });
    if (!category) throw new NotFoundException("Yo'nalish topilmadi");
    if (!category.isActive) throw new BadRequestException("Yo'nalish faol emas");

    /**
     * ⚠️ ICHIDA BOLALARI BOR YO'NALISHGA QOIDA QO'YILMAYDI
     * (doktrina: "ichida bolalari bor yo'nalish tanlanmaydi").
     * Murojaat HAR DOIM eng aniq yo'nalishga yoziladi, ya'ni
     * "Kommunal xizmatlar" ga qo'yilgan qoida HECH QACHON
     * ishlamasdi — panelda esa "ijrochi belgilangan" bo'lib
     * ko'rinardi va bu eng yomon holat.
     */
    if (category._count.children > 0) {
      throw new BadRequestException(
        "Bu yo'nalish ichida kichiklari bor — qoida eng aniq yo'nalishga qo'yiladi",
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: dto.userId },
      select: {
        id: true,
        isActive: true,
        isArchived: true,
        districtId: true,
        scopeKind: true,
        role: true,
        firstName: true,
        lastName: true,
      },
    });
    if (!user) throw new NotFoundException("Xodim topilmadi");

    // ⚠️ ARXIVLANGAN XODIMGA QOIDA QO'YILMAYDI (`assign` bilan ayni
    // sabab): u panelga kira olmaydi va murojaat hech kim
    // ko'rmaydigan joyda qolib ketardi.
    if (!user.isActive || user.isArchived) {
      throw new BadRequestException("Bu xodim faol emas");
    }

    /**
     * ⚠️ XODIM O'SHA TUMANNI KO'RA OLADIMI — TEKSHIRILADI. Boshqa
     * tuman xodimiga biriktirilgan murojaat uning ro'yxatida
     * KO'RINMAYDI (`mahallaScopeWhere`): ya'ni ijrochi qo'yilgan,
     * lekin uni hech kim ochmaydi — eng yomon holat, chunki panelda
     * hammasi joyidek ko'rinadi.
     */
    const userSeesDistrict =
      user.role === "owner" ||
      user.scopeKind === ScopeKind.province ||
      user.districtId === district.id;

    if (!userSeesDistrict) {
      throw new BadRequestException(
        "Bu xodimning qamrovi boshqa tuman — unga biriktirilgan murojaat ro'yxatida ko'rinmaydi",
      );
    }

    const rule = await this.prisma.districtAssignee.upsert({
      where: {
        districtId_categoryId: {
          districtId: dto.districtId,
          categoryId: dto.categoryId,
        },
      },
      create: {
        districtId: dto.districtId,
        categoryId: dto.categoryId,
        userId: dto.userId,
        slaHours: dto.slaHours ?? null,
        createdBy: scope.userId,
      },
      update: {
        userId: dto.userId,
        slaHours: dto.slaHours ?? null,
        isActive: true,
      },
      select: { id: true, userId: true, slaHours: true },
    });

    return rule;
  }

  /**
   * QOIDANI OLIB TASHLAYDI.
   *
   * ⚠️ HAQIQIY O'CHIRISH, `isActive: false` EMAS: qoida — SOZLAMA,
   * dalil emas. "Kim qachon qo'ygan, kim olib tashlagan" savoliga
   * javob jurnalga yozilmaydi (audit olib tashlandi).
   */
  async remove(id: string, scope: ScopeContext) {
    const rule = await this.prisma.districtAssignee.findUnique({
      where: { id },
      select: {
        id: true,
        districtId: true,
        category: { select: { name: true } },
      },
    });
    if (!rule) throw new NotFoundException("Qoida topilmadi");

    if (!canTouchDistrict(scope, rule.districtId)) {
      throw new ForbiddenException("Bu tuman sizning qamrovingizda emas");
    }

    await this.prisma.districtAssignee.delete({ where: { id } });

    return { ok: true };
  }
}
