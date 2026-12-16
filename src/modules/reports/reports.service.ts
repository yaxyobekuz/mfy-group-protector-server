/**
 * HISOBOTLAR — "nima bo'lyapti" degan savolga raqam bilan javob.
 *
 * ⚠️ HAMMA RAQAM BIR MANBADAN. Panelda bir nechta kesim bor
 * (hudud, kategoriya, manba, vaqt) va ularning JAMI bir xil
 * bo'lishi shart. Shuning uchun har kesim AYNI `where` ustiga
 * quriladi: `baseWhere()` bitta joyda yasaladi va hamma yerda
 * ishlatiladi. Aks holda ikki tab ikki xil "jami" ko'rsatardi.
 *
 * ⚠️ HISOBOT `Issue.mahallaId` BO'YICHA, guruhdan jonli
 * O'QILMAYDI. Muammoda hudud MUHRLANGAN (schema izohi): guruhning
 * MFY biriktirishi keyin o'zgarsa, o'tgan oy hisoboti
 * O'ZGARMASLIGI kerak.
 *
 * ⚠️ SIGNAL VA MUAMMO ALOHIDA SANALADI. "Nechta muammo bor" degan
 * savolga signallar qo'shilmaydi: signal — AI taxmini, muammo esa
 * rasmiy fakt. Ularni qo'shib ko'rsatish hisobotni ishonchsiz
 * qilardi.
 */

import { Injectable } from "@nestjs/common";

import { PrismaService } from "../../prisma/prisma.service";
import {
  districtScopeWhere,
  isProvinceWide,
  mahallaScopeWhere,
  signalScopeWhere,
  type ScopeContext,
} from "../../common/scope.util";
import { TASHKENT_OFFSET_MINUTES, tashkentDayStart } from "../../common/date.util";
import {
  IssueSource,
  IssueStatus,
  SignalSeverity,
  SignalStatus,
  type Prisma,
} from "@prisma/client";
import type { MapQuery, ReportQuery } from "./dto/reports.dto";

/**
 * XARITAGA QAYTADIGAN NUQTALAR SONI — HAR SO'ROVGA ALOHIDA.
 *
 * ⚠️ CHEGARA KERAK: Leaflet har nuqta uchun DOM elementi yasaydi va
 * o'n minglab marker brauzerni muzlatib qo'yardi.
 *
 * ⚠️ IKKI SO'ROVGA ALOHIDA QO'LLANADI (aniq va taxminiy), ya'ni
 * `includeNoLocation` yoqilganda jami ikki barobar bo'lishi mumkin.
 * Umumiy chegara qo'yilsa, taxminiy nuqtalar aniqlarini SIQIB
 * chiqarardi — holbuki aniq koordinata qimmatliroq.
 */
const MAP_POINT_LIMIT = 2000;

/**
 * MFY ICHIDA NUQTANI TARQATISH.
 *
 * ⚠️ NEGA UMUMAN TARQATILADI: koordinatasiz murojaatlarning
 * hammasi MFY markaziga qo'yilsa, ular bir-birining USTIGA tushib,
 * 40 ta murojaat bitta nuqta bo'lib ko'rinardi — issiqlik qatlami
 * ham o'sha joyda bitta kuchsiz dog' berardi. Tarqatilganda esa
 * ZICHLIK haqiqiy sonni ko'rsatadi.
 *
 * ⚠️ TARTIB RAQAMI BO'YICHA SPIRAL, TASODIF EMAS: tasodifiy siljish
 * har so'rovda boshqa chiqib, nuqtalar sahifa yangilanganda
 * SAKRARDI. Oltin burchak esa ularni bir tekis yoyadi va AYNI
 * tartibda ayni joyga qo'yadi.
 *
 * ⚠️ MFY CHEGARASI HISOBGA OLINMAYDI — u bazada YO'Q (hamma MFY da
 * `geoJson` bo'sh). Shuning uchun "ichida" degani amalda "markazi
 * atrofida, ~400 m radiusda": MFY o'lchamiga yaqin, lekin qo'shni
 * MFY ga o'tib ketmaydigan masofa.
 */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** Bir qadam ≈ 50 m (gradusda). */
const SPREAD_STEP = 0.00045;
/** Eng chekka nuqta ≈ 390 m — undan nari qo'shni MFY boshlanadi. */
const SPREAD_MAX = 0.0035;

const spreadAround = (
  center: { lat: number; lng: number },
  index: number,
): { lat: number; lng: number } => {
  if (index === 0) return center;

  /**
   * ⚠️ `sqrt` — DOIRANI BIR TEKIS TO'LDIRISH UCHUN: radius to'g'ri
   * proporsional o'sса, nuqtalar markazda quyuqlashib, chetida
   * siyraklashardi.
   */
  const radius = Math.min(SPREAD_MAX, SPREAD_STEP * Math.sqrt(index));
  const angle = index * GOLDEN_ANGLE;

  /**
   * ⚠️ UZUNLIK GRADUSI KENGLIKKA BO'LINADI: Andijon kengligida
   * (~40.8°) bir gradus uzunlik bir gradus kenglikdan ~24% qisqa va
   * tuzatilmasa, "doira" cho'zilgan OVAL bo'lib chiqardi.
   */
  const latitudeScale = Math.cos((center.lat * Math.PI) / 180) || 1;

  return {
    lat: center.lat + radius * Math.sin(angle),
    lng: center.lng + (radius * Math.cos(angle)) / latitudeScale,
  };
};

const CLOSED: IssueStatus[] = [IssueStatus.resolved, IssueStatus.rejected];

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** KATEGORIYA KESIMI — nima haqida ko'proq yozyapti. */
  async byCategory(scope: ScopeContext, query: ReportQuery) {
    const where = this.baseWhere(scope, query);

    /**
     * ⚠️ MUDDATI O'TGANLAR AYNI KESIMDA SANALADI va bu TIRIK
     * sinovda topilgan bo'shliq edi: hisobot yordamchisiga
     * "muddati o'tganlar qaysi yo'nalishda ko'p" deb savol
     * berilganda, u "jadvalda bu kesim yo'q" deb javob berdi —
     * to'g'ri qildi, lekin savol eng ko'p so'raladiganlardan
     * biri.
     *
     * ⚠️ IKKINCHI `groupBy`, `where` GA SHART QO'SHISH EMAS:
     * ikkisi BIR VAQTDA kerak ("jami" va "undan muddati
     * o'tgani"). Bitta so'rovga shart qo'shilsa, jami son
     * yo'qolardi.
     */
    const [rows, overdueRows] = await Promise.all([
      this.prisma.issue.groupBy({
        by: ["categoryId"],
        where,
        _count: { _all: true },
      }),
      this.prisma.issue.groupBy({
        by: ["categoryId"],
        // ⚠️ `overview` DAGI AYNI SHART: "muddati o'tgan" degani
        // — muddat o'tgan VA hali yopilmagan. Yopilganini
        // qo'shish "kech bo'lsa ham hal qilindi" ni muammo deb
        // ko'rsatardi.
        where: { ...where, dueAt: { lt: new Date() }, status: { notIn: CLOSED } },
        _count: { _all: true },
      }),
    ]);

    const overdueById = new Map(
      overdueRows.map((row) => [row.categoryId, row._count._all]),
    );

    const categories = await this.prisma.issueCategory.findMany({
      where: { id: { in: rows.map((row) => row.categoryId) } },
      // ⚠️ `icon` HAM: boshqaruv paneli yo'nalishlarni belgisi
      // bilan ko'rsatadi (xarita va ilova bilan AYNI belgi).
      //
      // ⚠️ `parent` HAM: yakka "Ichimlik suvi" kontekstsiz qolardi
      // va uni "Tozalik" bilan adashtirish mumkin edi (AI
      // promptidagi ayni sabab).
      select: {
        id: true,
        name: true,
        color: true,
        icon: true,
        parent: { select: { name: true } },
      },
    });
    const byId = new Map(categories.map((category) => [category.id, category]));

    return rows
      .map((row) => ({
        categoryId: row.categoryId,
        name: byId.get(row.categoryId)?.name ?? "—",
        parentName: byId.get(row.categoryId)?.parent?.name ?? null,
        color: byId.get(row.categoryId)?.color ?? null,
        icon: byId.get(row.categoryId)?.icon ?? null,
        count: row._count._all,
        overdue: overdueById.get(row.categoryId) ?? 0,
      }))
      .sort((a, b) => b.count - a.count);
  }

  /**
   * KUNLIK DINAMIKA — oxirgi N kun.
   *
   * ⚠️ `$queryRaw` ISHLATILADI, chunki Prisma `groupBy` sana
   * bo'yicha KUNGA kesishni qo'llab-quvvatlamaydi. Qiymatlar
   * PARAMETR sifatida uzatiladi (`Prisma.sql`), satrga
   * qo'shilmaydi — SQL injection imkoni yo'q.
   *
   * ⚠️ `AT TIME ZONE 'Asia/Tashkent'`: `date_trunc` ni UTC'da
   * qilsak, kechqurun 20:00 dan keyingi murojaatlar ERTANGI kunga
   * tushardi (Toshkent UTC+5).
   */
  async daily(scope: ScopeContext, days: number) {
    const from = tashkentDayStart(-(days - 1));

    const scopeWhere = mahallaScopeWhere(scope, {
      includeUnassigned: isProvinceWide(scope),
    });

    // Qamrovni raw so'rovda takrorlamaslik uchun id'lar oldin
    // olinadi. Tuman xodimida bu bir necha o'nlab MFY — kichik
    // ro'yxat.
    const allowed = isProvinceWide(scope)
      ? null
      : await this.prisma.mahalla.findMany({
          where: { districtId: scope.districtId ?? "__none__" },
          select: { id: true },
        });

    const issues = await this.prisma.issue.findMany({
      where: {
        ...scopeWhere, categoryId: scope.viewCategoryId ?? undefined,
        createdAt: { gte: from },
        ...(allowed ? { mahallaId: { in: allowed.map((row) => row.id) } } : {}),
      },
      /*
       * ⚠️ `dueAt` HAM OLINADI: boshqaruv panelidagi dinamika
       * grafigida uchinchi chiziq — KECHIKKANLAR. Usiz "kelgan
       * va hal qilingan" degan ikki chiziq bir-biriga yaqin
       * ketaversa ham, ularning ostida kechikish o'sib
       * borayotganini hech narsa ko'rsatmasdi.
       */
      select: { createdAt: true, status: true, dueAt: true },
    });

    // ⚠️ GURUHLASH KODDA, SQL'DA EMAS: kun soni 90 dan oshmaydi
    // (DTO chegarasi) va bu hajmda xotirada guruhlash raw
    // so'rovdan ko'ra oddiy va xavfsiz.
    const buckets = new Map<
      string,
      { date: string; total: number; resolved: number; overdue: number }
    >();

    /**
     * TOSHKENT KUNI KALITI — IKKALA TOMON UCHUN BITTA FUNKSIYA.
     *
     * ⚠️ AVVAL IKKI XIL HISOBLANARDI va kalitlar HAR DOIM bir
     * kunga farq qilardi: savat `tashkentDayStart()` qaytargan
     * INSTANT'ni (`...T19:00Z` — Toshkent yarim tunining UTC
     * ko'rinishi) kesib olardi, ya'ni "kecha"ni; murojaat esa
     * `+5 soat` bilan to'g'ri "bugun"ni berardi.
     *
     * Natijasi: bugungi murojaatlar hech qanday savatga
     * tushmasdi va grafikda JIMGINA yo'qolardi — xato emas,
     * shunchaki doim nol.
     */
    const tashkentDayKey = (value: Date): string =>
      new Date(value.getTime() + TASHKENT_OFFSET_MINUTES * 60_000)
        .toISOString()
        .slice(0, 10);

    for (let offset = 0; offset < days; offset += 1) {
      // ⚠️ `tashkentDayStart` INSTANT qaytaradi — uni ham AYNI
      // funksiya bilan kalitga aylantiramiz.
      const key = tashkentDayKey(tashkentDayStart(-(days - 1 - offset)));
      buckets.set(key, { date: key, total: 0, resolved: 0, overdue: 0 });
    }

    for (const issue of issues) {
      const key = tashkentDayKey(issue.createdAt);
      const bucket = buckets.get(key);
      if (!bucket) continue;

      bucket.total += 1;
      if (issue.status === IssueStatus.resolved) bucket.resolved += 1;

      /**
       * ⚠️ KECHIKKAN — MUROJAAT KELGAN KUNGA YOZILADI,
       * muddati o'tgan kunga EMAS: grafikning o'qi "qachon
       * kelgan" degan savolga qurilgan va ikki xil sana bitta
       * chiziqda aralashsa, uchinchi chiziq qolgan ikkitasidan
       * SURILIB ketardi.
       *
       * ⚠️ YOPILGANLARI SANALMAYDI: hal qilingan yoki rad
       * etilgan murojaat kech bajarilgan bo'lsa ham endi
       * KUTMAYDI. Sanalsa, chiziq oyma-oy faqat o'sib borardi va
       * "hozir qancha kechikyapti" degan savolga javob
       * bermasdi (`IssueStats.overdue` bilan ayni qoida).
       */
      const open =
        issue.status === IssueStatus.new || issue.status === IssueStatus.in_progress;

      if (open && issue.dueAt && issue.dueAt.getTime() < Date.now()) {
        bucket.overdue += 1;
      }
    }

    return [...buckets.values()];
  }

  /**
   * MINI APP ANALITIKASI — fuqaro murojaatlari kesimi.
   *
   * ⚠️ FAQAT `source=mobile`: bu hisobot ilovadan kelgan oqimni
   * o'lchaydi, bot/signal/manual EMAS. Fuqaro faolligi, yo'nalishlar,
   * SLA bajarilishi va fuqaroga javob vaqti shu yerda.
   */
  async mobileMetrics(scope: ScopeContext, query: ReportQuery) {
    const where: Prisma.IssueWhereInput = {
      ...this.baseWhere(scope, query),
      source: IssueSource.mobile,
    };

    const [byStatus, resolved, overdue, byCategory, citizenAgg, topCitizens] =
      await Promise.all([
        this.prisma.issue.groupBy({ by: ["status"], where, _count: { _all: true } }),
        // Hal qilingan mobil murojaatlar — javob vaqti + SLA uchun.
        this.prisma.issue.findMany({
          where: { ...where, status: { in: CLOSED }, reviewedAt: { not: null } },
          select: { createdAt: true, reviewedAt: true, dueAt: true },
        }),
        this.prisma.issue.count({
          where: { ...where, dueAt: { lt: new Date() }, status: { notIn: CLOSED } },
        }),
        this.prisma.issue.groupBy({ by: ["categoryId"], where, _count: { _all: true } }),
        // ⚠️ FUQARO SANOG'I QAMROVGA BOG'LANMAYDI: fuqaro hududiy
        // obyekt emas (`Citizen` da MFY/tuman ixtiyoriy). Jami /
        // bloklangan sanoq butun tizim bo'yicha.
        this.prisma.citizen.aggregate({ where: scope.viewCategoryId ? {issues:{some:where}} : {}, _count: { _all: true } }),
        this.prisma.citizen.findMany({
          where: { points: { gt: 0 }, isBlocked: false, ...(scope.viewCategoryId ? { id: { in: [] } } : {}) },
          orderBy: { points: "desc" },
          take: 5,
          select: {
            id: true,
            firstName: true,
            lastName: true,
            points: true,
            _count: { select: { issues: true } },
          },
        }),
      ]);

    /**
     * ⚠️ "OBUNACHI" DEGAN BITTA SON YO'Q va bo'lishi ham mumkin
     * emas — shuning uchun bu yerda UCHTA alohida sanoq:
     *
     *   total     — ro'yxatdan o'tganlar (botga ham, ilovaga ham)
     *   telegram  — Telegram orqali XABAR YUBORSA BO'LADIGANLAR
     *   recent    — oxirgi 30 kunda ishlatganlar
     *
     * ⚠️ `telegram` ≠ `total`: Google bilan kirgan fuqaroda
     * `telegramId` YO'Q va unga tarqatma bormaydi
     * (`broadcasts.service.ts` dagi filtr bilan ayni sabab).
     *
     * ⚠️ `recent` KERAK, CHUNKI `total` MA'NOSINI YO'QOTADI: botni
     * bir marta ochib tashlab ketgan odam ro'yxatda abadiy qoladi va
     * son yildan-yilga o'sib boradi.
     */
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const [blockedCitizens, activeCitizens, telegramCitizens, recentCitizens] =
      await Promise.all([
        this.prisma.citizen.count({ where: { ...(scope.viewCategoryId ? {issues:{some:where}} : {}), isBlocked: true } }),
        // "Faol" — kamida bitta murojaat yuborgan.
        this.prisma.citizen.count({ where: { issues: { some: scope.viewCategoryId ? where : {} } } }),
        this.prisma.citizen.count({
          where: { ...(scope.viewCategoryId ? {issues:{some:where}} : {}), telegramId: { not: null }, isBlocked: false, deletedAt: null },
        }),
        this.prisma.citizen.count({
          where: { ...(scope.viewCategoryId ? {issues:{some:where}} : {}), lastSeenAt: { gte: since30d }, deletedAt: null },
        }),
      ]);

    const statusCounts: Record<string, number> = {
      new: 0,
      in_progress: 0,
      resolved: 0,
      rejected: 0,
    };
    for (const row of byStatus) statusCounts[row.status] = row._count._all;
    const total = Object.values(statusCounts).reduce((sum, c) => sum + c, 0);

    // Fuqaroga javob vaqti (soat) + SLA ichida bajarilgani.
    let onTime = 0;
    const avgResponseHours =
      resolved.length > 0
        ? Math.round(
            (resolved.reduce((sum, issue) => {
              if (issue.dueAt && issue.reviewedAt! <= issue.dueAt) onTime += 1;
              return sum + (issue.reviewedAt!.getTime() - issue.createdAt.getTime());
            }, 0) /
              resolved.length /
              3_600_000) *
              10,
          ) / 10
        : null;

    // Yo'nalish nomlarini biriktiramiz.
    const categoryIds = byCategory.map((row) => row.categoryId);
    const categories = await this.prisma.issueCategory.findMany({
      where: { id: { in: categoryIds } },
      select: { id: true, name: true, color: true, icon: true, slaHours: true },
    });
    const catMap = new Map(categories.map((c) => [c.id, c]));

    return {
      total,
      status: statusCounts,
      open: statusCounts.new! + statusCounts.in_progress!,
      overdue,
      resolutionRate:
        total > 0 ? Math.round((statusCounts.resolved! / total) * 1000) / 10 : null,
      avgResponseHours,
      // SLA ichida bajarilgan ulush (hal qilinganlar orasida).
      slaOnTimeRate:
        resolved.length > 0 ? Math.round((onTime / resolved.length) * 1000) / 10 : null,
      citizens: {
        total: citizenAgg._count._all,
        active: activeCitizens,
        blocked: blockedCitizens,
        /** Telegram orqali xabar yuborsa bo'ladiganlar — yuqoridagi izoh. */
        telegram: telegramCitizens,
        /** Oxirgi 30 kunda botni yoki ilovani ishlatganlar. */
        recent: recentCitizens,
      },
      categories: byCategory
        .map((row) => ({
          id: row.categoryId,
          name: catMap.get(row.categoryId)?.name ?? "—",
          color: catMap.get(row.categoryId)?.color ?? null,
          icon: catMap.get(row.categoryId)?.icon ?? null,
          count: row._count._all,
        }))
        .sort((a, b) => b.count - a.count),
      topCitizens: topCitizens.map((c) => ({
        id: c.id,
        name: [c.firstName, c.lastName].filter(Boolean).join(" "),
        points: c.points,
        appeals: c._count.issues,
      })),
    };
  }

  /**
   * XARITA NUQTALARI — koordinatasi bor murojaatlar.
   *
   * ⚠️ QAMROVGA BO'YSUNADI (`baseWhere`): tuman xodimi faqat o'z
   * tumanidagi nuqtalarni ko'radi. Koordinata asosan `mobile`
   * murojaatlarda bor (fuqaro xaritada belgilaydi).
   *
   * ⚠️ CHEGARA BOR (2000): butun jadvalni xaritaga tortish brauzerni
   * yiqitardi. Eng yangilari olinadi.
   */
  /**
   * MFY KESIMI — XARITADAGI ISSIQLIK VA POLIGONLAR UCHUN.
   *
   * ── NIMA UCHUN ALOHIDA SO'ROV ───────────────────────────
   *
   * ⚠️ NUQTALARDAN HISOBLAB BO'LMAYDI. Xaritadagi nuqtalar FAQAT
   * koordinatasi bor murojaatlar (asosan ilovadan kelgani) va ular
   * 2000 ta bilan cheklangan. "Qaysi MFY da muammo ko'p" degan
   * savolga javob esa HAMMA murojaatni sanashni talab qiladi —
   * koordinatasizlarini ham, chunki ular ham MFY ga biriktirilgan.
   *
   * ⚠️ YO'NALISH KESIMI SHU YERDA: "har yo'nalish bo'yicha MFY
   * kesimida filtr" talabi uchun mijozga har MFY ning har yo'nalish
   * bo'yicha soni kerak. Shuning uchun sanoq YO'NALISH BO'YICHA
   * bo'lingan holda qaytadi va filtr mijozda, so'rovsiz ishlaydi.
   *
   * ⚠️ GEOMETRIYA IXTIYORIY: MFY chegaralari rasmiy manbadan
   * keladi va hamma MFY uchun birdan topilmaydi. Chegara bo'lmasa
   * xarita DOIRA chizadi (`lat`/`lng` bo'yicha), ya'ni savol
   * baribir javobsiz qolmaydi.
   */
  async mahallaMap(scope: ScopeContext, query: ReportQuery) {
    const where = this.baseWhere(scope, query);

    const [mahallas, grouped] = await Promise.all([
      this.prisma.mahalla.findMany({
        where: { isArchived: false, ...districtScopeWhere(scope) },
        orderBy: [{ districtId: "asc" }, { sortOrder: "asc" }],
        select: {
          id: true,
          name: true,
          lat: true,
          lng: true,
          geoJson: true,
          district: { select: { id: true, name: true } },
        },
      }),
      this.prisma.issue.groupBy({
        by: ["mahallaId", "categoryId"],
        where: {
          ...where,
          mahallaId: { not: null },
          ...(query.status ? { status: query.status } : {}),
        },
        _count: { _all: true },
      }),
    ]);

    /**
     * ── MARKAZ ZAXIRASI ──────────────────────────────────
     *
     * ⚠️ MFY CHEGARALARI RASMIY MANBADAN KELADI va ular hali
     * import qilinmagan bo'lishi mumkin. Markazsiz MFY xaritada
     * UMUMAN ko'rinmasdi — ya'ni butun kesim bo'sh bo'lib qolardi
     * va mijoz "ishlamayapti" deb o'ylardi.
     *
     * ⚠️ ZAXIRA — O'SHA MFY DAGI MUROJAATLARNING O'RTACHA
     * KOORDINATASI. Bu TAXMINIY markaz va u chegaraning o'rnini
     * bosmaydi, lekin "qaysi mahallada ko'p" savoliga BUGUN javob
     * beradi. Chegara import qilingach, `Mahalla.lat`/`lng` ustun
     * turadi.
     *
     * ⚠️ FAQAT MARKAZI YO'Q MFY LAR UCHUN so'raladi: hammasi
     * uchun hisoblash ortiqcha ish bo'lardi.
     */
    const needCenter = mahallas
      .filter((mahalla) => mahalla.lat === null || mahalla.lng === null)
      .map((mahalla) => mahalla.id);

    const derived = new Map<string, { lat: number; lng: number }>();

    if (needCenter.length > 0) {
      const centers = await this.prisma.issue.groupBy({
        by: ["mahallaId"],
        where: {
          categoryId: scope.viewCategoryId ?? undefined,
          mahallaId: { in: needCenter },
          lat: { not: null },
          lng: { not: null },
        },
        _avg: { lat: true, lng: true },
      });

      for (const row of centers) {
        if (!row.mahallaId || row._avg.lat === null || row._avg.lng === null) continue;
        derived.set(row.mahallaId, { lat: row._avg.lat, lng: row._avg.lng });
      }
    }

    /**
     * ⚠️ YIG'INDI SERVERDA HISOBLANADI: panel yo'nalish bo'yicha
     * filtrlaganda sonni qayta yig'adi, lekin "hammasi" holatidagi
     * son ham kerak — uni har renderda qayta hisoblash ortiqcha ish.
     */
    const byMahalla = new Map<
      string,
      { total: number; byCategory: Record<string, number> }
    >();

    for (const row of grouped) {
      if (!row.mahallaId) continue;

      const entry = byMahalla.get(row.mahallaId) ?? { total: 0, byCategory: {} };
      entry.total += row._count._all;
      entry.byCategory[row.categoryId] =
        (entry.byCategory[row.categoryId] ?? 0) + row._count._all;
      byMahalla.set(row.mahallaId, entry);
    }

    return mahallas.map((mahalla) => {
      const counts = byMahalla.get(mahalla.id);

      const fallback = derived.get(mahalla.id);

      return {
        id: mahalla.id,
        name: mahalla.name,
        district: mahalla.district,
        lat: mahalla.lat ?? fallback?.lat ?? null,
        lng: mahalla.lng ?? fallback?.lng ?? null,
        /**
         * ⚠️ MARKAZ TAXMINIYMI — PANEL BUNI KO'RSATADI (uzuk
         * chiziq): aniq chegara bilan taxminiy nuqtani bir xil
         * ko'rsatish xaritaga ortiqcha ishonch berardi.
         *
         * ⚠️ CHEGARA BOR BO'LSA — TAXMINIY EMAS: xarita o'shanda
         * POLIGONNI chizadi va markaz umuman ishlatilmaydi. Aks
         * holda aniq chegarali MFY ham "taxminiy" deb
         * belgilanardi — ya'ni yozuv yolg'on bo'lardi.
         */
        isApproximate:
          mahalla.geoJson === null &&
          mahalla.lat === null &&
          fallback !== undefined,
        /** GeoJSON `Polygon`/`MultiPolygon` geometriyasi yoki `null`. */
        geoJson: mahalla.geoJson,
        total: counts?.total ?? 0,
        byCategory: counts?.byCategory ?? {},
      };
    });
  }

  /**
   * XARITA NUQTALARI.
   *
   * ⚠️ IKKI XIL NUQTA, BITTA RO'YXAT: aniq koordinatali murojaatlar
   * va (`includeNoLocation` bilan) koordinatasiz, O'Z MFY SI ICHIGA
   * qo'yilganlar. Ikkinchisi `isApproximate: true` bayrog'i bilan
   * keladi — panel ularni ajratib ko'rsatadi
   * (`leaflet-map.tsx#dot`).
   *
   * ⚠️ NEGA BITTA RO'YXAT: panel ularni ham nuqta, ham ISSIQLIK
   * sifatida chizadi va ikkalasi AYNI shaklda kerak. Alohida
   * endpoint bo'lsa, issiqlik qatlami ikki manbani qo'shib, bir
   * murojaatni IKKI MARTA sanash xavfi paydo bo'lardi (avval
   * aynan shunday bo'lgan: `/map` nuqtalari ustiga
   * `/mahalla-map` yig'indisi qo'shilardi).
   */
  async mapPoints(scope: ScopeContext, query: MapQuery) {
    const base = {
      ...this.baseWhere(scope, query),
      ...(query.status ? { status: query.status } : {}),
    };

    const select = {
      id: true,
      publicNo: true,
      title: true,
      lat: true,
      lng: true,
      status: true,
      source: true,
      createdAt: true,
      category: { select: { id: true, name: true, color: true, icon: true } },
    } as const;

    const located = await this.prisma.issue.findMany({
      where: { ...base, lat: { not: null }, lng: { not: null } },
      orderBy: { createdAt: "desc" },
      take: MAP_POINT_LIMIT,
      select,
    });

    const exact = located.map((row) => ({ ...row, isApproximate: false }));

    if (!query.includeNoLocation) return exact;

    /**
     * ⚠️ `mahallaId` MAJBURIY: MFY siz murojaatni xaritaga qo'yish
     * uchun hech qanday tayanch yo'q — uni viloyat markaziga
     * tashlash esa YOLG'ON bo'lardi (o'sha nuqtada hech nima
     * bo'lmagan).
     */
    const loose = await this.prisma.issue.findMany({
      where: {
        ...base,
        mahallaId: { not: null },
        OR: [{ lat: null }, { lng: null }],
      },
      // ⚠️ `id` IKKINCHI MEZON: bir soniyada yaratilgan ikki
      // murojaatning tartibi aks holda so'rovdan so'rovga
      // o'zgarib, nuqtalar MFY ichida SAKRAB yurardi.
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: MAP_POINT_LIMIT,
      select: { ...select, mahallaId: true },
    });

    if (loose.length === 0) return exact;

    const centers = await this.mahallaCenters(
      scope,
      [...new Set(loose.map((row) => row.mahallaId!))],
    );

    /**
     * ⚠️ MFY ICHIDA TARQATILADI: hammasi markazga qo'yilsa, 40 ta
     * murojaat BITTA nuqta bo'lib ko'rinardi — xaritada ham,
     * issiqlikda ham (bitta dog', og'irligi 1). Tartib raqami
     * bo'yicha spiral ularni MFY atrofiga yoyadi va zichlik
     * haqiqiy sonni ko'rsatadi.
     */
    const placedCount = new Map<string, number>();
    const approximate: typeof exact = [];

    for (const row of loose) {
      const center = centers.get(row.mahallaId!);
      // ⚠️ MARKAZI YECHILMAGAN MFY TASHLANADI, markazga emas:
      // qayerga qo'yishni bilmaymiz va taxmin qilish xaritani
      // aldab qo'yardi.
      if (!center) continue;

      const index = placedCount.get(row.mahallaId!) ?? 0;
      placedCount.set(row.mahallaId!, index + 1);

      const { mahallaId: _ignored, ...rest } = row;
      const spread = spreadAround(center, index);

      approximate.push({ ...rest, ...spread, isApproximate: true });
    }

    return [...exact, ...approximate];
  }

  /**
   * MFY MARKAZLARI — `mahallaMap` DAGI AYNI ZAXIRA QOIDASI.
   *
   * ⚠️ AVVAL `Mahalla.lat`/`lng`, KEYIN O'SHA MFY DAGI
   * KOORDINATALI MUROJAATLARNING O'RTACHASI. Ikkinchisi — chegara
   * hali import qilinmaganda yagona tayanch (`mahallaMap` izohi).
   *
   * ⚠️ MFY DA BIROR KOORDINATALI MUROJAAT BO'LMASA, MARKAZ YO'Q va
   * funksiya u MFY ni ro'yxatga umuman qo'shmaydi — chaqiruvchi
   * o'shanda nuqtani tashlaydi.
   */
  private async mahallaCenters(
    scope: ScopeContext,
    mahallaIds: string[],
  ): Promise<Map<string, { lat: number; lng: number }>> {
    const centers = new Map<string, { lat: number; lng: number }>();
    if (mahallaIds.length === 0) return centers;

    const mahallas = await this.prisma.mahalla.findMany({
      where: { id: { in: mahallaIds } },
      select: { id: true, lat: true, lng: true },
    });

    const need: string[] = [];

    for (const mahalla of mahallas) {
      if (mahalla.lat !== null && mahalla.lng !== null) {
        centers.set(mahalla.id, { lat: mahalla.lat, lng: mahalla.lng });
      } else {
        need.push(mahalla.id);
      }
    }

    if (need.length > 0) {
      const derived = await this.prisma.issue.groupBy({
        by: ["mahallaId"],
        where: {
          categoryId: scope.viewCategoryId ?? undefined,
          mahallaId: { in: need },
          lat: { not: null },
          lng: { not: null },
        },
        _avg: { lat: true, lng: true },
      });

      for (const row of derived) {
        if (!row.mahallaId || row._avg.lat === null || row._avg.lng === null) {
          continue;
        }
        centers.set(row.mahallaId, { lat: row._avg.lat, lng: row._avg.lng });
      }
    }

    return centers;
  }

  // ───────────────────────────────────────────────────────────────

  /**
   * ⚠️ BITTA JOYDA YASALADI va hamma kesimda ishlatiladi — fayl
   * boshidagi izoh. Bu yerda qamrov ham, vaqt oynasi ham, panel
   * filtrlari ham birga.
   */
  /**
   * TUMANLAR KESIMI — XARITA UCHUN ("qaysi tumanda nima bo'lyapti").
   *
   * ⚠️ UCH OQIM BIR SO'ROVDA, LEKIN QO'SHILMAYDI: muammo, signal va
   * xavfsizlik hodisasi har biri ALOHIDA raqam bo'lib qaytadi.
   * Ularni bitta "muammolilik" soniga qo'shish doktrinani buzardi —
   * signal AI TAXMINI, muammo RASMIY FAKT, xavfsizlik hodisasi esa
   * QAT'IY QOIDA natijasi. Bitta songa aylantirilsa, xaritadagi
   * rang nimani bildirishini hech kim ayta olmasdi.
   *
   * ⚠️ HAR OQIM O'Z QAMROV FUNKSIYASI BILAN: muammo `Issue.mahallaId`
   * (MUHRLANGAN) bo'yicha, signal va xavfsizlik esa GURUH orqali
   * (jonli) — `scope.util.ts` dagi ayni ajratish. Bitta filtrni
   * hammasiga qo'llash signalni ham "muhrlangan" deb ko'rsatardi.
   *
   * ⚠️ ARXIVLANGAN TUMAN HAM QAYTADI (bayrog'i bilan): uning o'tgan
   * davrdagi murojaatlari tarixda qoladi va xaritadan yo'qolsa, jami
   * raqam tumanlar yig'indisiga teng kelmasdi.
   */
  async byDistrictMap(scope: ScopeContext, query: ReportQuery) {
    const issueWhere = this.baseWhere(scope, query);

    /*
     * ⚠️ SIGNAL/XAVFSIZLIK `categoryId` NI BILMAYDI — u faqat
     * muammoda bor. Kategoriya tanlanganda ularni AYNI filtr bilan
     * cheklab bo'lmaydi, cheklanmagan holda qoldirish esa
     * "kategoriya tanladim, lekin signal soni o'zgarmadi" degan
     * chalkashlik berardi. Shuning uchun ular NOL qaytadi va panel
     * buni foydalanuvchiga AYTADI (`categoryFiltered`).
     */
    const categoryFiltered = Boolean(query.categoryId);

    const period = {
      ...(query.from ? { gte: new Date(query.from) } : {}),
      ...(query.to
        ? {
            // ⚠️ KUN OXIRIGACHA (`security.service.ts` bilan ayni):
            // aks holda oxirgi kun tushib qolardi.
            lte: (() => {
              const end = new Date(query.to);
              end.setUTCHours(23, 59, 59, 999);
              return end;
            })(),
          }
        : {}),
    };
    const hasPeriod = Boolean(query.from || query.to);

    const groupFilter = query.mahallaId
      ? { group: { mahallaId: query.mahallaId } }
      : query.districtId
        ? { group: { mahalla: { districtId: query.districtId } } }
        : {};

    const signalScope = signalScopeWhere(scope, {
      includeUnassigned: isProvinceWide(scope),
    }) as Prisma.GroupSignalWhereInput;
    const signalAnd: Prisma.GroupSignalWhereInput[] = [];
    if (scope.viewCategoryId) signalAnd.push({ categoryId: scope.viewCategoryId });
    if (Object.keys(signalScope).length > 0) signalAnd.push(signalScope);
    if (hasPeriod) signalAnd.push({ createdAt: period });
    if (Object.keys(groupFilter).length > 0) signalAnd.push(groupFilter);
    const signalWhere: Prisma.GroupSignalWhereInput =
      signalAnd.length > 0 ? { AND: signalAnd } : {};

    const securityScope = signalScopeWhere(scope, {
      includeUnassigned: isProvinceWide(scope),
    }) as Prisma.SecurityEventWhereInput;
    const securityAnd: Prisma.SecurityEventWhereInput[] = [];
    if (Object.keys(securityScope).length > 0) securityAnd.push(securityScope);
    if (hasPeriod) securityAnd.push({ createdAt: period });
    if (Object.keys(groupFilter).length > 0) securityAnd.push(groupFilter);
    const securityWhere: Prisma.SecurityEventWhereInput =
      securityAnd.length > 0 ? { AND: securityAnd } : {};

    const now = new Date();

    const [
      districts,
      issuesByMahalla,
      overdueByMahalla,
      resolvedRows,
      signalRows,
      securityRows,
    ] = await Promise.all([
      this.prisma.district.findMany({
        orderBy: { sortOrder: "asc" },
        select: { id: true, code: true, name: true, isArchived: true },
      }),

      this.prisma.issue.groupBy({
        by: ["mahallaId", "status"],
        where: issueWhere,
        _count: { _all: true },
      }),

      this.prisma.issue.groupBy({
        by: ["mahallaId"],
        where: { ...issueWhere, dueAt: { lt: now }, status: { notIn: CLOSED } },
        _count: { _all: true },
      }),

      /*
       * ⚠️ O'RTACHA VAQT UCHUN XOM QATORLAR: Prisma `groupBy` ikki
       * ustun AYIRMASI bo'yicha o'rtacha hisoblay olmaydi
       * (`reviewedAt - createdAt`). To'plam yopilganlar bilan
       * cheklangani uchun kichik qoladi.
       */
      this.prisma.issue.findMany({
        where: { ...issueWhere, status: { in: CLOSED }, reviewedAt: { not: null } },
        select: { mahallaId: true, createdAt: true, reviewedAt: true },
      }),

      categoryFiltered
        ? Promise.resolve([])
        : this.prisma.groupSignal.findMany({
            where: signalWhere,
            select: {
              status: true,
              severity: true,
              group: { select: { mahalla: { select: { districtId: true } } } },
            },
          }),

      categoryFiltered || scope.viewCategoryId
        ? Promise.resolve([])
        : this.prisma.securityEvent.findMany({
            where: securityWhere,
            select: {
              group: { select: { mahalla: { select: { districtId: true } } } },
            },
          }),
    ]);

    /* MFY → tuman: muammolar mahalla bo'yicha guruhlangan. */
    const mahallaIds = new Set<string>();
    for (const row of issuesByMahalla) if (row.mahallaId) mahallaIds.add(row.mahallaId);
    for (const row of overdueByMahalla) if (row.mahallaId) mahallaIds.add(row.mahallaId);
    for (const row of resolvedRows) if (row.mahallaId) mahallaIds.add(row.mahallaId);

    const mahallas = mahallaIds.size
      ? await this.prisma.mahalla.findMany({
          where: { id: { in: [...mahallaIds] } },
          select: { id: true, districtId: true },
        })
      : [];
    const districtOfMahalla = new Map(mahallas.map((m) => [m.id, m.districtId]));

    interface Bucket {
      issues: number;
      open: number;
      inProgress: number;
      resolved: number;
      rejected: number;
      overdue: number;
      signals: number;
      signalsNew: number;
      signalsHigh: number;
      security: number;
      resolutionMs: number;
      resolutionCount: number;
    }

    const empty = (): Bucket => ({
      issues: 0,
      open: 0,
      inProgress: 0,
      resolved: 0,
      rejected: 0,
      overdue: 0,
      signals: 0,
      signalsNew: 0,
      signalsHigh: 0,
      security: 0,
      resolutionMs: 0,
      resolutionCount: 0,
    });

    const buckets = new Map<string, Bucket>();
    for (const district of districts) buckets.set(district.id, empty());

    /*
     * ⚠️ HUDUDI YO'Q YOZUVLAR ALOHIDA JAMLANADI, TASHLANMAYDI:
     * ularning soni "MFY biriktirish ishi qoldi" degan signalning
     * o'zi (`byTerritory` dagi ayni qaror). Xaritada ular hech
     * qaysi tumanni bo'yamaydi, lekin raqam bo'lib ko'rinadi.
     */
    const unassigned = empty();
    const bucketFor = (districtId: string | null | undefined): Bucket =>
      districtId ? (buckets.get(districtId) ?? unassigned) : unassigned;

    for (const row of issuesByMahalla) {
      const bucket = bucketFor(
        row.mahallaId ? districtOfMahalla.get(row.mahallaId) : null,
      );
      const count = row._count._all;
      bucket.issues += count;
      if (row.status === IssueStatus.new) {
        bucket.open += count;
      } else if (row.status === IssueStatus.in_progress) {
        bucket.open += count;
        bucket.inProgress += count;
      } else if (row.status === IssueStatus.resolved) {
        bucket.resolved += count;
      } else if (row.status === IssueStatus.rejected) {
        bucket.rejected += count;
      }
    }

    for (const row of overdueByMahalla) {
      bucketFor(row.mahallaId ? districtOfMahalla.get(row.mahallaId) : null).overdue +=
        row._count._all;
    }

    for (const row of resolvedRows) {
      const bucket = bucketFor(
        row.mahallaId ? districtOfMahalla.get(row.mahallaId) : null,
      );
      bucket.resolutionMs += row.reviewedAt!.getTime() - row.createdAt.getTime();
      bucket.resolutionCount += 1;
    }

    for (const row of signalRows) {
      const bucket = bucketFor(row.group?.mahalla?.districtId ?? null);
      bucket.signals += 1;
      if (row.status === SignalStatus.new) bucket.signalsNew += 1;
      if (row.severity === SignalSeverity.high) bucket.signalsHigh += 1;
    }

    for (const row of securityRows) {
      bucketFor(row.group?.mahalla?.districtId ?? null).security += 1;
    }

    const toRow = (bucket: Bucket) => ({
      issues: bucket.issues,
      open: bucket.open,
      inProgress: bucket.inProgress,
      resolved: bucket.resolved,
      rejected: bucket.rejected,
      overdue: bucket.overdue,
      signals: bucket.signals,
      signalsNew: bucket.signalsNew,
      signalsHigh: bucket.signalsHigh,
      security: bucket.security,
      avgResolutionHours:
        bucket.resolutionCount > 0
          ? Math.round((bucket.resolutionMs / bucket.resolutionCount / 3_600_000) * 10) /
            10
          : null,
      resolutionRate:
        bucket.issues > 0
          ? Math.round((bucket.resolved / bucket.issues) * 1000) / 10
          : null,
    });

    return {
      /**
       * ⚠️ KATEGORIYA FILTRI SIGNAL/XAVFSIZLIKKA TEGMAYDI va panel
       * buni AYTISHI kerak — shuning uchun bayroq javobda.
       */
      categoryFiltered,
      districts: districts.map((district) => ({
        id: district.id,
        code: district.code,
        name: district.name,
        isArchived: district.isArchived,
        ...toRow(buckets.get(district.id)!),
      })),
      unassigned: toRow(unassigned),
    };
  }

  /**
   * ⚠️ EKSPORT UCHUN AYNI FILTR: yuklab olingan fayl EKRANDAGI
   * kesim bilan bir xil bo'lishi kerak. Nusxalansa, hisobotdagi son
   * bilan fayldagi son ajralib ketardi — va qaysi biri to'g'ri
   * ekanini bilib bo'lmasdi.
   */
  exportWhere(scope: ScopeContext, query: ReportQuery): Prisma.IssueWhereInput {
    return this.baseWhere(scope, query);
  }

  private baseWhere(scope: ScopeContext, query: ReportQuery): Prisma.IssueWhereInput {
    const and: Prisma.IssueWhereInput[] = [];
    if (scope.viewCategoryId) and.push({ categoryId: scope.viewCategoryId });
    const scopeClause = mahallaScopeWhere(scope, {
      includeUnassigned: isProvinceWide(scope),
    }) as Prisma.IssueWhereInput;
    if (Object.keys(scopeClause).length > 0) and.push(scopeClause);
    if (query.from || query.to) {
      and.push({
        createdAt: {
          ...(query.from ? { gte: new Date(query.from) } : {}),
          ...(query.to ? { lte: new Date(query.to) } : {}),
        },
      });
    }
    if (query.districtId) and.push({ mahalla: { districtId: query.districtId } });
    if (query.mahallaId) and.push({ mahallaId: query.mahallaId });
    if (query.categoryId) and.push({ categoryId: query.categoryId });
    return and.length > 0 ? { AND: and } : {};
  }
}
