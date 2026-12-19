import { ForbiddenException, Injectable } from "@nestjs/common";
import { IssueSource, IssueStatus, type Prisma } from "@prisma/client";
import { TASHKENT_OFFSET_MINUTES } from "../../common/date.util";
import { isProvinceWide, type ScopeContext } from "../../common/scope.util";
import { buildXlsx, xlsxText } from "../../common/xlsx";
import { PrismaService } from "../../prisma/prisma.service";
import type { MahallaAnalyticsQuery } from "./dto/reports.dto";
import type { ExportResult } from "./reports-export.service";

const OPEN_STATUSES: IssueStatus[] = [IssueStatus.new, IssueStatus.in_progress];
const UNASSIGNED_KEY = "__unassigned__";

function parseDateBound(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw?.trim() || raw.trim() === "all") return undefined;
  const s = raw.trim();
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
}

function tashkentHourOf(date: Date): number {
  const shifted = new Date(date.getTime() + TASHKENT_OFFSET_MINUTES * 60_000);
  return shifted.getUTCHours();
}

function hourLabel(h: number): string {
  return `${String(h).padStart(2, "0")}:00`;
}

function hourRangeLabel(h: number): string {
  const next = (h + 1) % 24;
  return `${String(h).padStart(2, "0")}:00–${String(next).padStart(2, "0")}:00`;
}

function todayTashkentIso(): string {
  const now = new Date(Date.now() + TASHKENT_OFFSET_MINUTES * 60_000);
  return now.toISOString().slice(0, 10);
}

function peakOf(hours: number[]): { hour: number; count: number } {
  let bestHour = 0;
  let bestCount = 0;
  for (let h = 0; h < 24; h++) {
    if (hours[h]! > bestCount) {
      bestCount = hours[h]!;
      bestHour = h;
    }
  }
  return { hour: bestHour, count: bestCount };
}

@Injectable()
export class ReportsMahallaService {
  constructor(private readonly prisma: PrismaService) {}

  assertCanAccess(user: { role: string }): void {
    if (!["owner", "admin", "operator"].includes(user.role)) {
      throw new ForbiddenException("MFY tahlili faqat tuman operatori va administratorlar uchun");
    }
  }

  private buildWhere(scope: ScopeContext, query: MahallaAnalyticsQuery): Prisma.IssueWhereInput {
    const where: Prisma.IssueWhereInput = {};

    // Territory scope enforcement
    const effectiveDistrictId = isProvinceWide(scope)
      ? query.districtId?.trim() || undefined
      : (scope.districtId ?? undefined);

    if (query.mahallaId?.trim()) {
      where.mahallaId = query.mahallaId.trim();
      if (effectiveDistrictId) {
        where.mahalla = { districtId: effectiveDistrictId };
      }
    } else if (effectiveDistrictId) {
      where.mahalla = { districtId: effectiveDistrictId };
    }

    if (query.categoryId?.trim()) {
      where.categoryId = query.categoryId.trim();
    }

    if (query.source && Object.values(IssueSource).includes(query.source as IssueSource)) {
      where.source = query.source as IssueSource;
    }

    const fromDate = parseDateBound(query.from, false);
    const toDate = parseDateBound(query.to, true);
    if (fromDate || toDate) {
      where.createdAt = {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}),
      };
    } else if (query.from !== "all") {
      // Default to last 30 days
      const defaultFrom = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      where.createdAt = { gte: defaultFrom };
    }

    if (query.search?.trim()) {
      const q = query.search.trim();
      where.mahalla = {
        ...(effectiveDistrictId ? { districtId: effectiveDistrictId } : {}),
        name: { contains: q, mode: "insensitive" },
      };
    }

    return where;
  }

  async analyze(scope: ScopeContext, query: MahallaAnalyticsQuery) {
    const where = this.buildWhere(scope, query);
    const now = new Date();

    const rows = await this.prisma.issue.findMany({
      where,
      select: {
        id: true,
        createdAt: true,
        status: true,
        dueAt: true,
        mahallaId: true,
        categoryId: true,
        mahalla: {
          select: {
            id: true,
            name: true,
            district: { select: { id: true, name: true } },
          },
        },
        category: { select: { id: true, name: true } },
      },
    });

    type CatAgg = {
      categoryId: string;
      categoryName: string;
      total: number;
      open: number;
      resolved: number;
      rejected: number;
      hours: number[];
    };

    type MahallaCatAgg = {
      categoryId: string;
      categoryName: string;
      count: number;
      open: number;
      resolved: number;
      hours: number[];
    };

    type MahallaAgg = {
      mahallaId: string | null;
      mahallaName: string;
      districtId: string | null;
      districtName: string;
      total: number;
      open: number;
      resolved: number;
      rejected: number;
      overdue: number;
      hours: number[];
      cats: Map<string, MahallaCatAgg>;
    };

    const mahallaMap = new Map<string, MahallaAgg>();
    const catMap = new Map<string, CatAgg>();
    const globalHours = new Array<number>(24).fill(0);
    const hourByCat: Array<Record<string, number>> = Array.from({ length: 24 }, () => ({}));

    let openTotal = 0;
    let resolvedTotal = 0;
    let rejectedTotal = 0;
    let overdueTotal = 0;
    let unassignedCount = 0;

    for (const row of rows) {
      const hour = tashkentHourOf(row.createdAt);
      const isOpen = OPEN_STATUSES.includes(row.status);
      const isResolved = row.status === IssueStatus.resolved;
      const isRejected = row.status === IssueStatus.rejected;
      const isOverdue = isOpen && Boolean(row.dueAt && row.dueAt < now);

      if (isOpen) openTotal += 1;
      if (isResolved) resolvedTotal += 1;
      if (isRejected) rejectedTotal += 1;
      if (isOverdue) overdueTotal += 1;
      if (!row.mahallaId) unassignedCount += 1;

      globalHours[hour] = (globalHours[hour] ?? 0) + 1;
      hourByCat[hour]![row.categoryId] = (hourByCat[hour]![row.categoryId] ?? 0) + 1;

      // Category aggregation
      let cat = catMap.get(row.categoryId);
      if (!cat) {
        cat = {
          categoryId: row.categoryId,
          categoryName: row.category.name,
          total: 0,
          open: 0,
          resolved: 0,
          rejected: 0,
          hours: new Array<number>(24).fill(0),
        };
        catMap.set(row.categoryId, cat);
      }
      cat.total += 1;
      if (isOpen) cat.open += 1;
      if (isResolved) cat.resolved += 1;
      if (isRejected) cat.rejected += 1;
      cat.hours[hour] = (cat.hours[hour] ?? 0) + 1;

      // Mahalla aggregation
      const mKey = row.mahalla?.id ?? UNASSIGNED_KEY;
      let m = mahallaMap.get(mKey);
      if (!m) {
        m = {
          mahallaId: row.mahalla?.id ?? null,
          mahallaName: row.mahalla?.name ?? "Hududi belgilanmagan",
          districtId: row.mahalla?.district?.id ?? null,
          districtName: row.mahalla?.district?.name ?? "—",
          total: 0,
          open: 0,
          resolved: 0,
          rejected: 0,
          overdue: 0,
          hours: new Array<number>(24).fill(0),
          cats: new Map(),
        };
        mahallaMap.set(mKey, m);
      }
      m.total += 1;
      if (isOpen) m.open += 1;
      if (isResolved) m.resolved += 1;
      if (isRejected) m.rejected += 1;
      if (isOverdue) m.overdue += 1;
      m.hours[hour] = (m.hours[hour] ?? 0) + 1;

      let mc = m.cats.get(row.categoryId);
      if (!mc) {
        mc = {
          categoryId: row.categoryId,
          categoryName: row.category.name,
          count: 0,
          open: 0,
          resolved: 0,
          hours: new Array<number>(24).fill(0),
        };
        m.cats.set(row.categoryId, mc);
      }
      mc.count += 1;
      if (isOpen) mc.open += 1;
      if (isResolved) mc.resolved += 1;
      mc.hours[hour] = (mc.hours[hour] ?? 0) + 1;
    }

    const mahallas = Array.from(mahallaMap.values())
      .map((m) => {
        const categories = Array.from(m.cats.values())
          .map((c) => {
            const pk = peakOf(c.hours);
            return {
              categoryId: c.categoryId,
              categoryName: c.categoryName,
              count: c.count,
              open: c.open,
              resolved: c.resolved,
              peakHour: pk.hour,
              peakHourLabel: hourLabel(pk.hour),
            };
          })
          .sort((a, b) => b.count - a.count);
        const topCat = categories[0] ?? null;
        const pk = peakOf(m.hours);
        return {
          mahallaId: m.mahallaId,
          mahallaName: m.mahallaName,
          districtId: m.districtId,
          districtName: m.districtName,
          total: m.total,
          open: m.open,
          resolved: m.resolved,
          rejected: m.rejected,
          overdue: m.overdue,
          topCategoryName: topCat?.categoryName ?? "—",
          topCategoryCount: topCat?.count ?? 0,
          peakHour: pk.hour,
          peakHourLabel: hourLabel(pk.hour),
          peakHourRange: hourRangeLabel(pk.hour),
          peakHourCount: pk.count,
          hours: m.hours,
          categories,
        };
      })
      .sort((a, b) => b.total - a.total || a.mahallaName.localeCompare(b.mahallaName));

    const byCategory = Array.from(catMap.values())
      .map((c) => {
        const pk = peakOf(c.hours);
        return {
          categoryId: c.categoryId,
          categoryName: c.categoryName,
          total: c.total,
          open: c.open,
          resolved: c.resolved,
          rejected: c.rejected,
          peakHour: pk.hour,
          peakHourLabel: hourLabel(pk.hour),
          peakHourRange: hourRangeLabel(pk.hour),
          peakHourCount: pk.count,
          hours: c.hours,
        };
      })
      .sort((a, b) => b.total - a.total);

    const byHour = globalHours.map((total, hour) => ({
      hour,
      label: hourLabel(hour),
      rangeLabel: hourRangeLabel(hour),
      total,
      byCategory: hourByCat[hour]!,
    }));

    const globalPeak = peakOf(globalHours);
    const topMappedMahalla = mahallas.find((m) => m.mahallaId !== null) ?? mahallas[0] ?? null;
    const topCategory = byCategory[0] ?? null;

    return {
      summary: {
        total: rows.length,
        mahallaCount: mahallas.filter((m) => m.mahallaId !== null).length,
        unassignedCount,
        open: openTotal,
        resolved: resolvedTotal,
        rejected: rejectedTotal,
        overdue: overdueTotal,
        topMahalla: topMappedMahalla
          ? {
              mahallaId: topMappedMahalla.mahallaId,
              mahallaName: topMappedMahalla.mahallaName,
              districtName: topMappedMahalla.districtName,
              total: topMappedMahalla.total,
            }
          : null,
        peakHour:
          rows.length > 0
            ? {
                hour: globalPeak.hour,
                label: hourLabel(globalPeak.hour),
                rangeLabel: hourRangeLabel(globalPeak.hour),
                count: globalPeak.count,
              }
            : null,
        topCategory: topCategory
          ? {
              categoryId: topCategory.categoryId,
              categoryName: topCategory.categoryName,
              count: topCategory.total,
            }
          : null,
      },
      mahallas,
      byHour,
      byCategory,
    };
  }

  async exportXlsx(scope: ScopeContext, query: MahallaAnalyticsQuery): Promise<ExportResult> {
    const data = await this.analyze(scope, query);
    const today = todayTashkentIso();
    const filename = `mfy-soat-tahlili-${today}.xlsx`;

    // Sheet 1: MFY reytingi
    const sheet1Rows: unknown[][] = data.mahallas.map((m, idx) => [
      idx + 1,
      xlsxText(m.districtName),
      xlsxText(m.mahallaName),
      m.total,
      m.open,
      m.resolved,
      m.rejected,
      m.overdue,
      xlsxText(m.topCategoryName),
      m.topCategoryCount,
      xlsxText(m.total > 0 ? m.peakHourRange : "—"),
      m.peakHourCount,
    ]);

    // Sheet 2: MFY × Yo'nalish
    const sheet2Rows: unknown[][] = [];
    let s2Idx = 1;
    for (const m of data.mahallas) {
      for (const c of m.categories) {
        const share = m.total > 0 ? Math.round((c.count / m.total) * 1000) / 10 : 0;
        sheet2Rows.push([
          s2Idx++,
          xlsxText(m.districtName),
          xlsxText(m.mahallaName),
          xlsxText(c.categoryName),
          c.count,
          c.open,
          c.resolved,
          xlsxText(`${share}%`),
          xlsxText(hourRangeLabel(c.peakHour)),
        ]);
      }
    }

    // Sheet 3: MFY × Soatlar (00–23)
    const hourHeaders = Array.from({ length: 24 }, (_, h) => hourLabel(h));
    const sheet3Rows: unknown[][] = data.mahallas.map((m, idx) => [
      idx + 1,
      xlsxText(m.districtName),
      xlsxText(m.mahallaName),
      m.total,
      xlsxText(m.total > 0 ? m.peakHourRange : "—"),
      ...Array.from({ length: 24 }, (_, h) => m.hours[h] ?? 0),
    ]);

    // Sheet 4: Soatlar × Yo'nalish
    const catHeaders = data.byCategory.map((c) => c.categoryName);
    const sheet4Rows: unknown[][] = data.byHour.map((row) => [
      xlsxText(row.rangeLabel),
      row.total,
      ...data.byCategory.map((c) => row.byCategory[c.categoryId] ?? 0),
    ]);

    const file = buildXlsx([
      {
        name: "MFY reytingi",
        headers: [
          "#",
          "Tuman / Shahar",
          "MFY nomi",
          "Jami murojaat",
          "Ochiq",
          "Hal qilingan",
          "Rad etilgan",
          "Muddati o‘tgan",
          "Asosiy yo‘nalish",
          "Yo‘nalish soni",
          "Pik soat (Toshkent)",
          "Pik soat soni",
        ],
        rows: sheet1Rows,
      },
      {
        name: "MFY x Yo‘nalish",
        headers: [
          "#",
          "Tuman / Shahar",
          "MFY nomi",
          "Yo‘nalish",
          "Jami",
          "Ochiq",
          "Hal qilingan",
          "MFYdagi ulushi",
          "Pik soat",
        ],
        rows: sheet2Rows,
      },
      {
        name: "MFY x Soatlar",
        headers: ["#", "Tuman / Shahar", "MFY nomi", "Jami", "Pik soat", ...hourHeaders],
        rows: sheet3Rows,
      },
      {
        name: "Soatlar x Yo‘nalish",
        headers: ["Soat (Toshkent)", "Jami", ...catHeaders],
        rows: sheet4Rows,
      },
    ]);

    return { filename, file };
  }
}
