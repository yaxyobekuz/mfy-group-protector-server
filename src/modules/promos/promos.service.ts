/**
 * REKLAMA (INTERSTITIAL) — ILOVA OCHILGANDA EKRANNI TO'SADIGAN SURAT.
 *
 * ⚠️ IKKI TOMON, BITTA XIZMAT: panel (`/promos`, `promos.manage`) va
 * fuqaro (`/mobile/promos`, `@CitizenOnly()`). Fuqaro so'rovi
 * `mobile.service.ts` ga KO'CHIRILMADI (`news` dagidan farqli) va bu
 * ataylab: javobning shakli — ayniqsa `confetti` ob'ekti — ilovaning
 * `Promo` turi bilan BITTA-BITTA mos kelishi kerak
 * (`mini-app/src/shared/api/types.ts`). Ikki joyda qurilsa, paneldagi
 * yangi maydon birida qo'shilib, ikkinchisida unutilardi — va buni
 * faqat fuqaro ilovada sezardi.
 *
 * ⚠️ KIM KO'RGANI SAQLANMAYDI: "ko'rilgan" holati ILOVANING
 * `localStorage` ida turadi (`widgets/promo-interstitial`). Serverda
 * saqlansa, bitta "ko'rsatilsinmi" savoli uchun 800 000 fuqaro × har
 * reklama bo'yicha qator yozish kerak bo'lardi.
 */

import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, Promo } from "@prisma/client";

import { paginate } from "../../common/dto/pagination.dto";
import { PrismaService } from "../../prisma/prisma.service";
import { UploadsService } from "../uploads/uploads.service";
import type {
  CreatePromoDto,
  ListPromosQuery,
  PromoTrackKind,
  UpdatePromoDto,
} from "./dto/promos.dto";

/**
 * FUQAROGA BERILADIGAN ENG KO'P SON.
 *
 * ⚠️ 5 TA: reklama ilova OCHILGANDA chiqadi va ketma-ket beshta
 * modaldan ko'pi fuqaroni ilovadan butunlay quvardi. Chegara
 * SERVERDA — ilovaga "nechta kerak" degan tanlov berilmaydi.
 */
const CITIZEN_LIMIT = 5;

@Injectable()
export class PromosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uploads: UploadsService,
  ) {}

  // ═══════════════════════════════════════════════════════════════
  //  FUQARO TOMONI
  // ═══════════════════════════════════════════════════════════════

  /**
   * HOZIR CHIQISHI KERAK BO'LGAN REKLAMALAR.
   *
   * ⚠️ MUDDAT SERVERDA FILTRLANADI, ilovada emas: telefon soati
   * noto'g'ri qo'yilgan bo'lishi mumkin (yoki ataylab surilgan) va
   * muddati o'tgan reklama o'sha telefonda ko'rinib turardi.
   *
   * ⚠️ `isActive` VA SANOQLAR JAVOBDA YO'Q: ilovaga yetib borgan
   * reklama ta'rifi bo'yicha faol, ko'rish sanog'i esa fuqaroga
   * ko'rsatilmaydi. Ortiqcha maydon har ochilishda tarmoqdan ham
   * o'tardi — bu so'rov ilovaning ENG tez-tez takrorlanadigan
   * so'rovlaridan biri.
   */
  async activeForCitizen() {
    const now = new Date();

    const rows = await this.prisma.promo.findMany({
      where: {
        isActive: true,
        /**
         * ⚠️ `null` — CHEGARASIZ, o'tmish/kelajak emas: muddat
         * qo'yilmagan reklama DOIM amal qiladi. Shart
         * `{ lte: now }` bilangina yozilsa, sanasiz yozuvlar
         * (ya'ni ko'pchiligi) butunlay tushib qolardi.
         */
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
        ],
      },
      // ⚠️ `sortOrder` BIRINCHI: ketma-ketlikni xodim ATAYLAB
      // belgilaydi. Teng bo'lsa — yangisi oldinda.
      orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
      take: CITIZEN_LIMIT,
    });

    return rows.map((row) => this.toCitizenShape(row));
  }

  /**
   * KO'RSATKICH — "OT VA UNUT".
   *
   * ⚠️ YO'Q REKLAMA UCHUN HAM XATO BERILMAYDI
   * (`mobile.service.ts#markNewsViewed` bilan AYNI qoida): bu
   * ko'rsatkich, hisobot emas. Fuqaro ekranida ochiq turgan
   * reklama shu orada paneldan o'chirilgan bo'lishi mumkin va
   * uning yopilishi 404 bilan tugashi ma'nosiz bo'lardi.
   *
   * ⚠️ `increment` — O'QIB-YOZISH EMAS: ikki fuqaro bir vaqtda
   * ko'rsa, o'qib-yozish bittasining sanog'ini yo'qotardi.
   */
  async track(id: string, kind: PromoTrackKind) {
    await this.prisma.promo
      .update({
        where: { id },
        data:
          kind === "click"
            ? { clickCount: { increment: 1 } }
            : { viewCount: { increment: 1 } },
      })
      .catch(() => undefined);

    return { ok: true };
  }

  // ═══════════════════════════════════════════════════════════════
  //  PANEL TOMONI
  // ═══════════════════════════════════════════════════════════════

  async list(query: ListPromosQuery) {
    const where: Prisma.PromoWhereInput = {
      // ⚠️ MUDDATNI TEKSHIRMAYDI (fuqaro yo'lidan FARQLI): xodim
      // "yoqilgan, lekin hali boshlanmagan" reklamani ham ko'rishi
      // kerak — aks holda u yozuvni "yo'qolgan" deb o'ylardi.
      ...(query.activeOnly ? { isActive: true } : {}),
      ...(query.search
        ? { title: { contains: query.search, mode: "insensitive" } }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.promo.findMany({
        where,
        orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
        skip: query.skip,
        take: query.limit,
      }),
      this.prisma.promo.count({ where }),
    ]);

    return paginate(
      items.map((row) => ({
        ...this.toCitizenShape(row),
        // ── PANELGA QO'SHIMCHA ──────────────────────────────
        isActive: row.isActive,
        startsAt: row.startsAt,
        endsAt: row.endsAt,
        sortOrder: row.sortOrder,
        viewCount: row.viewCount,
        clickCount: row.clickCount,
        createdAt: row.createdAt,
      })),
      total,
      query,
    );
  }

  async create(dto: CreatePromoDto, userId: string) {
    const imagePath = this.resolveImage(dto.image);
    const { startsAt, endsAt } = this.resolveWindow(dto.startsAt, dto.endsAt);

    const created = await this.prisma.promo.create({
      data: {
        title: dto.title.trim(),
        imagePath,
        actionLabel: dto.actionLabel?.trim() || null,
        actionUrl: this.resolveActionUrl(dto.actionUrl),
        isActive: dto.isActive ?? false,
        startsAt,
        endsAt,
        sortOrder: dto.sortOrder ?? 0,
        confettiEnabled: dto.confettiEnabled ?? false,
        ...(dto.confettiCount !== undefined ? { confettiCount: dto.confettiCount } : {}),
        ...(dto.confettiDurationMs !== undefined
          ? { confettiDurationMs: dto.confettiDurationMs }
          : {}),
        ...(dto.confettiColors ? { confettiColors: dto.confettiColors } : {}),
        ...(dto.confettiTrigger ? { confettiTrigger: dto.confettiTrigger } : {}),
        createdBy: userId,
      },
      select: { id: true },
    });

    return created;
  }

  async update(id: string, dto: UpdatePromoDto) {
    const existing = await this.prisma.promo.findUnique({
      where: { id },
      select: { id: true, startsAt: true, endsAt: true },
    });
    if (!existing) throw new NotFoundException("Reklama topilmadi");

    /**
     * ⚠️ MUDDAT MAVJUD QIYMAT BILAN BIRGA TEKSHIRILADI: xodim
     * faqat `endsAt` ni o'zgartirsa ham, u BAZADAGI `startsAt`
     * dan oldin bo'lib qolmasligi kerak. Faqat DTO ichidagi
     * ikki maydon solishtirilsa, bu holat o'tib ketardi — va
     * reklama hech qachon chiqmasdi.
     */
    const nextStarts = dto.clearStartsAt
      ? null
      : dto.startsAt !== undefined
        ? new Date(dto.startsAt)
        : existing.startsAt;

    const nextEnds = dto.clearEndsAt
      ? null
      : dto.endsAt !== undefined
        ? new Date(dto.endsAt)
        : existing.endsAt;

    this.assertWindowOrder(nextStarts, nextEnds);

    const updated = await this.prisma.promo.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        // ⚠️ SURAT FAQAT YANGI TOKEN BERILGANDA almashadi.
        ...(dto.image !== undefined ? { imagePath: this.resolveImage(dto.image) } : {}),
        ...(dto.actionLabel !== undefined
          ? { actionLabel: dto.actionLabel.trim() || null }
          : {}),
        ...(dto.actionUrl !== undefined
          ? { actionUrl: this.resolveActionUrl(dto.actionUrl) }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.startsAt !== undefined || dto.clearStartsAt ? { startsAt: nextStarts } : {}),
        ...(dto.endsAt !== undefined || dto.clearEndsAt ? { endsAt: nextEnds } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
        ...(dto.confettiEnabled !== undefined
          ? { confettiEnabled: dto.confettiEnabled }
          : {}),
        ...(dto.confettiCount !== undefined ? { confettiCount: dto.confettiCount } : {}),
        ...(dto.confettiDurationMs !== undefined
          ? { confettiDurationMs: dto.confettiDurationMs }
          : {}),
        ...(dto.confettiColors !== undefined
          ? { confettiColors: dto.confettiColors }
          : {}),
        ...(dto.confettiTrigger !== undefined
          ? { confettiTrigger: dto.confettiTrigger }
          : {}),
      },
      select: { id: true },
    });

    return updated;
  }

  async remove(id: string) {
    const existing = await this.prisma.promo.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException("Reklama topilmadi");

    /**
     * ⚠️ DISKDAGI SURAT O'CHIRILMAYDI (`announcements.service.ts`
     * bilan ayni): bitta fayl bir necha yozuvda ishlatilgan
     * bo'lishi mumkin (xodim ayni suratni nusxalab yangi reklama
     * yaratadi) va uni o'chirish tiriklarini buzardi. Yetim
     * fayllarni tozalash — ALOHIDA ish.
     */
    await this.prisma.promo.delete({ where: { id } });

    return { ok: true };
  }

  // ═══════════════════════════════════════════════════════════════
  //  YORDAMCHILAR
  // ═══════════════════════════════════════════════════════════════

  /**
   * ILOVA KUTGAN SHAKL — `mini-app/src/shared/api/types.ts#Promo`.
   *
   * ⚠️ `confetti` HAR DOIM TO'LIQ YUBORILADI, o'chirilgan holatda
   * ham (`enabled: false`): ilovaning turi uni IXTIYORIY deb
   * e'lon qilmagan va `undefined` kelsa, u yerda tekshirilmagan
   * joyda yiqilardi. "Bo'sh bo'lsa yubormaslik" — bir baytni
   * tejab, bitta ekranni yo'qotish bo'lardi.
   */
  private toCitizenShape(row: Promo) {
    return {
      id: row.id,
      title: row.title,
      imageUrl: row.imagePath,
      actionLabel: row.actionLabel,
      actionUrl: row.actionUrl,
      confetti: {
        enabled: row.confettiEnabled,
        count: row.confettiCount,
        durationMs: row.confettiDurationMs,
        colors: row.confettiColors,
        trigger: row.confettiTrigger,
      },
    };
  }

  /**
   * IMZOLANGAN TOKENDAN SURAT YO'LINI TIKLAYDI.
   *
   * ⚠️ YAROQSIZ TOKEN RAD ETILADI (e'londagi `resolveMedia` dan
   * FARQLI, u jimgina tashlab ketadi): e'londa surat BEZAK va
   * matn o'zi yetadi, reklama esa SURATNING O'ZI — surat
   * yo'qolsa, yozuvning ma'nosi qolmaydi. Jimgina o'tkazilsa,
   * bazada surati yo'q reklama paydo bo'lardi.
   *
   * ⚠️ FAQAT `photo`: reklama ilova ochilganda DARHOL chiqadi va
   * video sekin tarmoqda birinchi ekranni kutishga aylanardi.
   * Yuklash endpoint'i ham shuni cheklaydi — bu IKKINCHI qatlam
   * (token boshqa endpoint'dan olinishi mumkin).
   */
  private resolveImage(token: string): string {
    const ref = this.uploads.resolveToken(token);

    if (!ref) {
      throw new BadRequestException(
        "Surat havolasi yaroqsiz yoki eskirgan — suratni qaytadan yuklang",
      );
    }

    if (ref.kind !== "photo") {
      throw new BadRequestException("Reklama uchun faqat surat yuklanadi");
    }

    return ref.path;
  }

  /**
   * HAVOLANI TEKSHIRADI.
   *
   * ⚠️ FAQAT `http`/`https`: havola ilovada `window.open` ga
   * tushadi va `javascript:` sxemasi o'sha yerda bajarilardi.
   * Ro'yxat OQ (ruxsat etilganlar), qora emas — yangi xavfli
   * sxema paydo bo'lganda ro'yxatni yangilash kerak bo'lmaydi.
   */
  private resolveActionUrl(raw: string | undefined): string | null {
    const value = raw?.trim();
    if (!value) return null;

    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new BadRequestException("Havola to'liq bo'lishi kerak (https://...)");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new BadRequestException("Havola faqat `http` yoki `https` bo'lishi mumkin");
    }

    return parsed.toString();
  }

  private resolveWindow(startsAt: string | undefined, endsAt: string | undefined) {
    const start = startsAt ? new Date(startsAt) : null;
    const end = endsAt ? new Date(endsAt) : null;

    this.assertWindowOrder(start, end);

    return { startsAt: start, endsAt: end };
  }

  /**
   * ⚠️ TARTIB TEKSHIRILADI: `endsAt < startsAt` bo'lgan reklama
   * HECH QACHON chiqmaydi — lekin panelda "faol" bo'lib turadi va
   * xodim uni "ilova ko'rsatmayapti" deb izlab yurardi. Jim
   * o'tib ketadigan xato eng yomoni
   * (`announcements.service.ts#resolveSchedule` dagi ayni fikr).
   */
  private assertWindowOrder(start: Date | null, end: Date | null) {
    if (start && Number.isNaN(start.getTime())) {
      throw new BadRequestException("Boshlanish sanasi noto'g'ri");
    }

    if (end && Number.isNaN(end.getTime())) {
      throw new BadRequestException("Tugash sanasi noto'g'ri");
    }

    if (start && end && end.getTime() <= start.getTime()) {
      throw new BadRequestException(
        "Tugash sanasi boshlanish sanasidan keyin bo'lishi kerak",
      );
    }
  }
}
