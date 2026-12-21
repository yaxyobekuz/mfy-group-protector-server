/**
 * ILOVA FOYDALANUVCHILARI — MFY KESIMIDA.
 *
 * ── NIMA UCHUN "YUKLAB OLISH" EMAS, "RO'YXATDAN O'TISH" ──────────
 *
 * ⚠️ BU HISOBOT "NECHTA ODAM YUKLAB OLDI" DEGAN SONNI BERMAYDI va
 * bera ham olmaydi. Yuklab olish — DO'KON hodisasi (Play Market /
 * App Store): u bizning serverimizga umuman kelmaydi va do'kon uni
 * faqat MAMLAKAT kesimida ko'rsatadi, MFY kesimida EMAS. Ya'ni
 * rahbar so'ragan "MFY bo'yicha" kesim do'kon hisobotida MAVJUD
 * EMAS.
 *
 * ⚠️ BIZDA BOR YAGONA ISHONCHLI SON — RO'YXATDAN O'TGAN FUQARO
 * (`citizens`): ilovani ochib, Google/Apple yoki Telegram bilan
 * KIRGAN odam. U yuklab olishdan KAM bo'ladi (yuklab olib, kirmay
 * tashlab ketganlar hisobga tushmaydi), lekin aynan SHU son
 * hududga bog'langan va shuning uchun MFY kesimi faqat shundan
 * chiqadi.
 *
 * ⚠️ SHU SABABLI PANELDA HAM "yuklab olish" DEB YOZILMAYDI. Agar
 * yozilsa, rahbar bu sonni do'kon hisoboti bilan solishtirib,
 * farqni XATO deb o'ylardi — holbuki ular BOSHQA-BOSHQA narsani
 * sanaydi.
 *
 * ── IKKI ILOVA, IKKI USTUN ──────────────────────────────────────
 *
 * ⚠️ `mobileApp` va `miniApp` QO'SHIB YUBORILMAYDI, chunki savol
 * "ILOVANI nechta odam oldi" — mini-ilovani esa HECH KIM yuklab
 * olmaydi, u Telegram ichida ochiladi. Ikkisi bitta "foydalanuvchi"
 * ustuniga qo'shilsa, mobil ilova ko'rsatkichi Telegram sonining
 * ichida ko'rinmay ketardi (hozir: 436 va 4214).
 *
 *   mobileApp — `googleId`/`appleId` bor (Flutter, do'kondan)
 *   miniApp   — `telegramId` bor (Telegram mini-ilova / bot)
 *
 * Fuqaroda bu kalitlardan FAQAT BITTASI bo'ladi ("Uch kirish yo'li
 * — bitta fuqaro" doktrinasi, `schema.prisma`), ya'ni ustunlar
 * bir-birini TAKRORLAMAYDI.
 *
 * ── O'CHIRILGAN HISOBLAR ────────────────────────────────────────
 *
 * ⚠️ MFY QATORLARIGA KIRMAYDI va bu majburiy: hisob o'chirilganda
 * `mahallaId` TOZALANADI (`mobile.service.ts#deleteMe`), ya'ni
 * o'sha odamni hududga qaytarib qo'yib bo'lmaydi. Lekin son
 * YASHIRILMAYDI ham — u yig'ma qatorda alohida ko'rsatiladi, aks
 * holda "jami" bilan MFY qatorlari yig'indisi farq qilib, hisobot
 * noto'g'ri deb o'ylanardi.
 */

import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { TASHKENT_OFFSET_MINUTES } from "../../common/date.util";
import { isProvinceWide, type ScopeContext } from "../../common/scope.util";
import { buildXlsx, xlsxText } from "../../common/xlsx";
import { PrismaService } from "../../prisma/prisma.service";
import type { AppInstallsQuery } from "./dto/reports.dto";
import type { ExportResult } from "./reports-export.service";

/** Faollik oynasi — `Citizen.lastSeenAt` izohi bilan ayni 30 kun. */
const ACTIVE_WINDOW_DAYS = 30;

/**
 * HUDUDI KO'RSATILMAGANLAR QATORI.
 *
 * ⚠️ KERAK, CHUNKI MFY — IXTIYORIY (`Citizen.mahallaId`): ilovaga
 * kirgan odam hududni keyin tanlaydi yoki umuman tanlamaydi.
 * Bunday fuqarolar tashlab yuborilsa, MFY qatorlari yig'indisi
 * jamidan kam chiqib, farq TUSHUNTIRILMAGAN bo'lardi.
 */
const UNKNOWN_KEY = "__unknown__";

type ChannelFilter = "all" | "mobile" | "miniapp";

interface RawRow {
  district_id: string | null;
  district_name: string | null;
  mahalla_id: string | null;
  mahalla_name: string | null;
  mobile_app: bigint;
  google: bigint;
  apple: bigint;
  mini_app: bigint;
  total: bigint;
  active: bigint;
  with_appeals: bigint;
  blocked: bigint;
}

interface DailyRow {
  day: Date;
  mobile_app: bigint;
  mini_app: bigint;
  total: bigint;
}

const num = (value: bigint | number | null): number => Number(value ?? 0);

/**
 * SANA CHEGARASI — TOSHKENT KUNI BO'YICHA.
 *
 * ⚠️ UTC'DA KESILSA KUN SURILADI: Toshkent UTC+5, ya'ni mahalliy
 * 00:00 — UTC 19:00 (oldingi kun). Filtrsiz hisobot "1-dekabrdan"
 * desa ham 30-noyabr kechasidagilarni qo'shib yuborardi.
 */
const parseBound = (raw: string | undefined, endOfDay: boolean): Date | undefined => {
  const s = raw?.trim();
  if (!s || s === "all") return undefined;

  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const utcMs = Date.UTC(
      y!,
      m! - 1,
      d!,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0,
    );
    return new Date(utcMs - TASHKENT_OFFSET_MINUTES * 60_000);
  }

  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? undefined : dt;
};

@Injectable()
export class ReportsAppInstallsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * SO'ROV SHARTI — BITTA JOYDA.
   *
   * ⚠️ HAMMA KESIM (yig'ma, MFY qatorlari, dinamika, XLSX) AYNI
   * shartdan quriladi: aks holda jadvaldagi "jami" bilan
   * kartadagi "jami" farq qilib, qaysi biri to'g'riligini hech
   * kim ayta olmasdi.
   *
   * ⚠️ QAMROV SO'ROVDAN EMAS, XODIMDAN: tuman xodimi
   * `districtId` ni o'zgartirib boshqa tumanni ko'ra olmaydi
   * (`scope.util.ts` doktrinasi).
   */
  private buildWhere(scope: ScopeContext, query: AppInstallsQuery): Prisma.Sql {
    const parts: Prisma.Sql[] = [
      // O'chirilgan hisob MFY kesimiga kirmaydi (fayl boshidagi izoh).
      Prisma.sql`c.deleted_at IS NULL`,
    ];

    const channel = (query.channel ?? "all") as ChannelFilter;
    if (channel === "mobile") {
      parts.push(Prisma.sql`(c.google_id IS NOT NULL OR c.apple_id IS NOT NULL)`);
    } else if (channel === "miniapp") {
      parts.push(Prisma.sql`c.telegram_id IS NOT NULL`);
    }

    /*
     * ⚠️ HUDUD `COALESCE` BILAN OLINADI: fuqaro MFY ni tanlagan,
     * lekin tumani yozilmagan holat bazada uchraydi (eski
     * yozuvlar). O'shanda tuman MFY orqali topiladi — aks holda
     * qator "hududi ko'rsatilmagan" ga tushib, MFY kesimi
     * KAMAYIB ketardi.
     */
    const effectiveDistrictId = isProvinceWide(scope)
      ? query.districtId?.trim() || undefined
      : (scope.districtId ?? "__none__");

    if (effectiveDistrictId) {
      parts.push(Prisma.sql`COALESCE(c.district_id, m.district_id) = ${effectiveDistrictId}`);
    }

    if (query.mahallaId?.trim()) {
      parts.push(Prisma.sql`c.mahalla_id = ${query.mahallaId.trim()}`);
    }

    const from = parseBound(query.from, false);
    const to = parseBound(query.to, true);
    if (from) parts.push(Prisma.sql`c.created_at >= ${from}`);
    if (to) parts.push(Prisma.sql`c.created_at <= ${to}`);

    if (query.search?.trim()) {
      const like = `%${query.search.trim()}%`;
      parts.push(Prisma.sql`m.name ILIKE ${like}`);
    }

    return Prisma.join(parts, " AND ");
  }

  async appInstalls(scope: ScopeContext, query: AppInstallsQuery) {
    const where = this.buildWhere(scope, query);
    const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000);

    /*
     * ⚠️ `$queryRaw`, PRISMA `groupBy` EMAS: bitta so'rovda MFY
     * kesimi + kanal bo'yicha bo'linish kerak. `groupBy` da bu
     * olti-yetti alohida so'rov bo'lardi (mobil, Google, Apple,
     * mini, faol, murojaat yuborgan) va ular orasida vaqt o'tib,
     * jami bir-biriga mos kelmay qolishi mumkin edi.
     *
     * ⚠️ QIYMATLAR PARAMETR (`Prisma.sql`), satrga qo'shilmaydi —
     * `search` foydalanuvchidan keladi.
     */
    const rows = await this.prisma.$queryRaw<RawRow[]>`
      SELECT
        COALESCE(c.district_id, m.district_id)                AS district_id,
        COALESCE(d.name, dm.name)                             AS district_name,
        c.mahalla_id                                          AS mahalla_id,
        m.name                                                AS mahalla_name,
        count(*) FILTER (WHERE c.google_id IS NOT NULL
                            OR c.apple_id IS NOT NULL)        AS mobile_app,
        count(*) FILTER (WHERE c.google_id IS NOT NULL)       AS google,
        count(*) FILTER (WHERE c.apple_id IS NOT NULL)        AS apple,
        count(*) FILTER (WHERE c.telegram_id IS NOT NULL)     AS mini_app,
        count(*)                                              AS total,
        count(*) FILTER (WHERE c.last_seen_at >= ${since})    AS active,
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM issues i WHERE i.citizen_id = c.id
        ))                                                    AS with_appeals,
        count(*) FILTER (WHERE c.is_blocked)                  AS blocked
      FROM citizens c
      LEFT JOIN mahallas  m  ON m.id  = c.mahalla_id
      LEFT JOIN districts  d ON d.id  = c.district_id
      LEFT JOIN districts  dm ON dm.id = m.district_id
      WHERE ${where}
      GROUP BY 1, 2, 3, 4
      ORDER BY mobile_app DESC, total DESC
    `;

    /*
     * ⚠️ DINAMIKA ALOHIDA SO'ROV: kunlik kesim MFY qatorlaridan
     * KELIB CHIQMAYDI (u yerda sana yo'q), lekin AYNI `where`
     * ustiga quriladi — grafik va jadval bir xil to'plamni
     * ko'rsatishi uchun.
     */
    const daily = await this.prisma.$queryRaw<DailyRow[]>`
      SELECT
        date_trunc('day', c.created_at AT TIME ZONE 'Asia/Tashkent')  AS day,
        count(*) FILTER (WHERE c.google_id IS NOT NULL
                            OR c.apple_id IS NOT NULL)                AS mobile_app,
        count(*) FILTER (WHERE c.telegram_id IS NOT NULL)             AS mini_app,
        count(*)                                                      AS total
      FROM citizens c
      LEFT JOIN mahallas m ON m.id = c.mahalla_id
      WHERE ${where}
      GROUP BY 1
      ORDER BY 1 ASC
    `;

    /*
     * ⚠️ O'CHIRILGANLAR QAMROVSIZ SANALADI va bu ataylab: kalitlar
     * tozalangani uchun ularning hududi BAZADA YO'Q, ya'ni ularni
     * tumanga ajratish mumkin emas. Tuman xodimiga ko'rsatilsa,
     * "mening tumanimda 11 ta o'chirilgan" degan XATO xulosa
     * chiqardi — shuning uchun faqat viloyat darajasida.
     */
    const deleted = isProvinceWide(scope)
      ? await this.prisma.citizen.count({ where: { deletedAt: { not: null } } })
      : null;

    const mahallas = rows.map((row) => ({
      districtId: row.district_id,
      districtName: row.district_name ?? "Hududi ko‘rsatilmagan",
      mahallaId: row.mahalla_id,
      mahallaName: row.mahalla_name ?? "MFY ko‘rsatilmagan",
      mobileApp: num(row.mobile_app),
      google: num(row.google),
      apple: num(row.apple),
      miniApp: num(row.mini_app),
      total: num(row.total),
      active: num(row.active),
      withAppeals: num(row.with_appeals),
      blocked: num(row.blocked),
    }));

    // ── Tumanlar kesimi — MFY qatorlaridan yig'iladi ──────────────
    const districtMap = new Map<
      string,
      {
        districtId: string | null;
        districtName: string;
        mobileApp: number;
        google: number;
        apple: number;
        miniApp: number;
        total: number;
        active: number;
        withAppeals: number;
        mahallaCount: number;
      }
    >();

    for (const row of mahallas) {
      const key = row.districtId ?? UNKNOWN_KEY;
      const entry = districtMap.get(key) ?? {
        districtId: row.districtId,
        districtName: row.districtName,
        mobileApp: 0,
        google: 0,
        apple: 0,
        miniApp: 0,
        total: 0,
        active: 0,
        withAppeals: 0,
        mahallaCount: 0,
      };

      entry.mobileApp += row.mobileApp;
      entry.google += row.google;
      entry.apple += row.apple;
      entry.miniApp += row.miniApp;
      entry.total += row.total;
      entry.active += row.active;
      entry.withAppeals += row.withAppeals;
      // ⚠️ FAQAT HAQIQIY MFY SANALADI: "MFY ko'rsatilmagan" qatori
      // mahalla EMAS va uni qamrovga qo'shish "nechta MFY da
      // foydalanuvchi bor" degan javobni bittaga shishirardi.
      if (row.mahallaId) entry.mahallaCount += 1;

      districtMap.set(key, entry);
    }

    const districts = [...districtMap.values()].sort((a, b) => b.mobileApp - a.mobileApp);

    const sum = (pick: (row: (typeof mahallas)[number]) => number): number =>
      mahallas.reduce((acc, row) => acc + pick(row), 0);

    const withMahalla = mahallas.filter((row) => row.mahallaId);
    const topMahalla = [...withMahalla].sort((a, b) => b.mobileApp - a.mobileApp)[0] ?? null;

    /*
     * ⚠️ "QAMRAMAGAN MFY" — TESKARI SAVOL VA ENG MUHIMI. "Qaysi
     * MFY da ilova bor" degan ro'yxat o'z-o'zidan to'liq
     * ko'rinadi; haqiqiy ish esa BITTA HAM foydalanuvchi yo'q
     * MFY larda. Shuning uchun umumiy MFY soni ham olinadi.
     */
    const totalMahallas = await this.prisma.mahalla.count({
      where: {
        isArchived: false,
        ...(isProvinceWide(scope)
          ? query.districtId?.trim()
            ? { districtId: query.districtId.trim() }
            : {}
          : { districtId: scope.districtId ?? "__none__" }),
      },
    });

    const coveredMahallas = withMahalla.filter((row) => row.mobileApp > 0).length;

    return {
      meta: {
        channel: (query.channel ?? "all") as ChannelFilter,
        activeWindowDays: ACTIVE_WINDOW_DAYS,
        /**
         * ⚠️ PANEL SHU MATNNI KO'RSATADI: hisobot nomi "yuklab
         * olish" bo'lsa-da, son ro'yxatdan o'tganlarniki ekani
         * EKRANDA turishi kerak (fayl boshidagi izoh).
         */
        note:
          "Son — ilovaga KIRGAN (ro‘yxatdan o‘tgan) fuqarolar. " +
          "Do‘kondagi yuklab olishlar soni bundan ko‘p bo‘ladi va u MFY kesimida berilmaydi.",
      },
      summary: {
        total: sum((row) => row.total),
        mobileApp: sum((row) => row.mobileApp),
        google: sum((row) => row.google),
        apple: sum((row) => row.apple),
        miniApp: sum((row) => row.miniApp),
        active: sum((row) => row.active),
        withAppeals: sum((row) => row.withAppeals),
        blocked: sum((row) => row.blocked),
        deleted,
        mahallaCount: withMahalla.length,
        coveredMahallas,
        totalMahallas,
        unknownMahalla: mahallas
          .filter((row) => !row.mahallaId)
          .reduce((acc, row) => acc + row.total, 0),
        topMahalla: topMahalla
          ? {
              mahallaId: topMahalla.mahallaId,
              mahallaName: topMahalla.mahallaName,
              districtName: topMahalla.districtName,
              mobileApp: topMahalla.mobileApp,
              total: topMahalla.total,
            }
          : null,
      },
      districts,
      mahallas,
      daily: daily.map((row) => ({
        date: row.day.toISOString().slice(0, 10),
        mobileApp: num(row.mobile_app),
        miniApp: num(row.mini_app),
        total: num(row.total),
      })),
    };
  }

  /**
   * XLSX — RAHBARGA BERILADIGAN FAYL.
   *
   * ⚠️ BIRINCHI VARAQDA IZOH QATORI BOR: fayl paneldan uzilib,
   * pochta orqali tarqaladi va o'shanda "bu son nimani bildiradi"
   * degan savolga javob beradigan ekran qolmaydi.
   */
  async exportXlsx(scope: ScopeContext, query: AppInstallsQuery): Promise<ExportResult> {
    const data = await this.appInstalls(scope, query);
    const today = new Date(Date.now() + TASHKENT_OFFSET_MINUTES * 60_000)
      .toISOString()
      .slice(0, 10);

    const mahallaRows: unknown[][] = data.mahallas.map((row, idx) => [
      idx + 1,
      xlsxText(row.districtName),
      xlsxText(row.mahallaName),
      row.mobileApp,
      row.google,
      row.apple,
      row.miniApp,
      row.total,
      row.active,
      row.withAppeals,
    ]);

    const districtRows: unknown[][] = data.districts.map((row, idx) => [
      idx + 1,
      xlsxText(row.districtName),
      row.mahallaCount,
      row.mobileApp,
      row.google,
      row.apple,
      row.miniApp,
      row.total,
      row.active,
      row.withAppeals,
    ]);

    const dailyRows: unknown[][] = data.daily.map((row) => [
      xlsxText(row.date),
      row.mobileApp,
      row.miniApp,
      row.total,
    ]);

    const summaryRows: unknown[][] = [
      [xlsxText("Mobil ilova (Play Market / App Store)"), data.summary.mobileApp],
      [xlsxText("— Google bilan kirgan"), data.summary.google],
      [xlsxText("— Apple bilan kirgan"), data.summary.apple],
      [xlsxText("Telegram mini-ilova"), data.summary.miniApp],
      [xlsxText("Jami foydalanuvchi"), data.summary.total],
      [
        xlsxText(`Oxirgi ${data.meta.activeWindowDays} kunda faol`),
        data.summary.active,
      ],
      [xlsxText("Murojaat yuborganlar"), data.summary.withAppeals],
      [xlsxText("MFY si ko‘rsatilmaganlar"), data.summary.unknownMahalla],
      [
        xlsxText("Mobil ilova foydalanuvchisi bor MFYlar"),
        xlsxText(`${data.summary.coveredMahallas} / ${data.summary.totalMahallas}`),
      ],
      ...(data.summary.deleted === null
        ? []
        : [[xlsxText("O‘chirilgan hisoblar (hududsiz)"), data.summary.deleted]]),
      [xlsxText(""), xlsxText("")],
      [xlsxText("Izoh"), xlsxText(data.meta.note)],
    ];

    const file = buildXlsx([
      {
        name: "Yig‘ma",
        headers: ["Ko‘rsatkich", "Qiymat"],
        rows: summaryRows,
      },
      {
        name: "MFY kesimi",
        headers: [
          "#",
          "Tuman / Shahar",
          "MFY nomi",
          "Mobil ilova",
          "Google",
          "Apple",
          "Telegram mini-ilova",
          "Jami",
          `Faol (${data.meta.activeWindowDays} kun)`,
          "Murojaat yuborgan",
        ],
        rows: mahallaRows,
      },
      {
        name: "Tumanlar",
        headers: [
          "#",
          "Tuman / Shahar",
          "Qamralgan MFY",
          "Mobil ilova",
          "Google",
          "Apple",
          "Telegram mini-ilova",
          "Jami",
          `Faol (${data.meta.activeWindowDays} kun)`,
          "Murojaat yuborgan",
        ],
        rows: districtRows,
      },
      {
        name: "Kunlik",
        headers: ["Sana (Toshkent)", "Mobil ilova", "Telegram mini-ilova", "Jami"],
        rows: dailyRows,
      },
    ]);

    return { filename: `ilova-foydalanuvchilari-${today}.xlsx`, file };
  }
}
