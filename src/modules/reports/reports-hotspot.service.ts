import { ForbiddenException, Injectable, Logger } from "@nestjs/common";
import { IssueStatus, SignalStatus, type Prisma } from "@prisma/client";
import OpenAI from "openai";
import { TASHKENT_OFFSET_MINUTES, tashkentDayStart } from "../../common/date.util";
import { isProvinceWide, type ScopeContext } from "../../common/scope.util";
import { buildXlsx, xlsxText } from "../../common/xlsx";
import { env } from "../../config/env.config";
import { PrismaService } from "../../prisma/prisma.service";
import { MODEL } from "../signals/ai/signal-ai.constants";
import type { HotspotAdviceQuery, TerritoryMatrixQuery } from "./dto/reports.dto";
import type { ExportResult } from "./reports-export.service";

const DAY_MS = 24 * 60 * 60 * 1000;
const OPEN_ISSUE_STATUSES: IssueStatus[] = [IssueStatus.new, IssueStatus.in_progress];
const OPEN_SIGNAL_STATUSES: SignalStatus[] = [SignalStatus.new, SignalStatus.dismiss_pending];
const AI_CACHE_TTL_MS = 15 * 60 * 1000;
const AI_CACHE_MAX = 150;
const UNASSIGNED_KEY = "__unassigned__";

export interface MatrixColumn {
  id: string;
  name: string;
  shortName: string;
  color: string | null;
  total: number;
}

export interface MatrixCell {
  count: number;
  open: number;
  overdue: number;
}

export interface MatrixRow {
  id: string | null;
  name: string;
  districtId: string | null;
  districtName: string | null;
  mahallaCount?: number;
  total: number;
  open: number;
  overdue: number;
  cells: Record<string, MatrixCell>;
}

export interface HotspotFocusArea {
  area: string;
  level: "district" | "mahalla";
  issueCount: number;
  direction: string;
  urgency: "high" | "medium";
  action: string;
}

export interface HotspotAdviceResult {
  meta: {
    period: "today" | "week";
    periodLabel: string;
    isDistrictScoped: boolean;
    districtId: string | null;
    districtName: string | null;
    generatedAt: string;
    cached: boolean;
    mode: "ai" | "heuristic";
  };
  totals: {
    total: number;
    prevTotal: number;
    deltaPct: number | null;
    open: number;
    overdue: number;
  };
  topDistricts: Array<{
    districtId: string;
    districtName: string;
    total: number;
    prevTotal: number;
    deltaPct: number | null;
    open: number;
    overdue: number;
    topDirection: string | null;
    topMahalla: string | null;
  }>;
  topMahallas: Array<{
    mahallaId: string | null;
    mahallaName: string;
    districtId: string | null;
    districtName: string;
    total: number;
    prevTotal: number;
    deltaPct: number | null;
    open: number;
    overdue: number;
    topDirection: string | null;
  }>;
  topDirections: Array<{
    categoryId: string;
    name: string;
    color: string | null;
    total: number;
    prevTotal: number;
    deltaPct: number | null;
    open: number;
  }>;
  advice: {
    headline: string;
    summary: string;
    focusAreas: HotspotFocusArea[];
    recommendations: string[];
  };
}

function shortenCategoryName(name: string): string {
  const s = name.trim();
  const map: Array<[RegExp, string]> = [
    [/tabiiy.*gaz|suyultirilgan.*gaz|\bgaz\b/i, "Gaz"],
    [/elektr/i, "Elektr"],
    [/ichimlik\s*suvi|suv.*kanaliz/i, "Suv / kanal."],
    [/toza\s*hudud|chiqindi/i, "Chiqindi"],
    [/yo.?l|transport|ko.?cha/i, "Yo‘l / transp."],
    [/issiqlik/i, "Issiqlik"],
    [/sog.?liq|tibbiy/i, "Sog‘liq"],
    [/maktab|ta.?lim/i, "Ta’lim"],
    [/ijtimoiy/i, "Ijtimoiy"],
    [/uy-?joy|kommunal|jkx/i, "Uy-joy / JKX"],
    [/ekologiya|daraxt/i, "Ekologiya"],
    [/xavfsizlik|iib|milits/i, "Xavfsizlik"],
    [/mahalla/i, "Mahalla"],
    [/bandlik|mehnat/i, "Bandlik"],
    [/qurilish|kadastr|yer/i, "Qurilish / yer"],
    [/aloqa|internet/i, "Aloqa"],
  ];
  for (const [re, short] of map) {
    if (re.test(s)) return short;
  }
  return s.length <= 15 ? s : s.slice(0, 14) + "…";
}

function calcDeltaPct(cur: number, prev: number): number | null {
  if (prev <= 0) return cur > 0 ? 100 : 0;
  return Math.round(((cur - prev) / prev) * 100);
}

function todayTashkentIso(): string {
  const now = new Date(Date.now() + TASHKENT_OFFSET_MINUTES * 60_000);
  return now.toISOString().slice(0, 10);
}

const HOTSPOT_AI_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "summary", "focusAreas", "recommendations"],
  properties: {
    headline: { type: "string" },
    summary: { type: "string" },
    focusAreas: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["area", "level", "issueCount", "direction", "urgency", "action"],
        properties: {
          area: { type: "string" },
          level: { type: "string", enum: ["district", "mahalla"] },
          issueCount: { type: "number" },
          direction: { type: "string" },
          urgency: { type: "string", enum: ["high", "medium"] },
          action: { type: "string" },
        },
      },
    },
    recommendations: {
      type: "array",
      items: { type: "string" },
    },
  },
};

@Injectable()
export class ReportsHotspotService {
  private readonly log = new Logger(ReportsHotspotService.name);
  private readonly adviceCache = new Map<
    string,
    { expiresAt: number; payload: HotspotAdviceResult }
  >();

  constructor(private readonly prisma: PrismaService) {}

  assertCanAccess(user: { role: string }): void {
    if (!["owner", "admin", "operator"].includes(user.role)) {
      throw new ForbiddenException("Bu tahlil faqat tuman operatori va administratorlar uchun");
    }
  }

  private periodStart(period: "today" | "week" | "month" | "all"): Date | undefined {
    const todayStart = tashkentDayStart(0);
    if (period === "today") return todayStart;
    if (period === "week") return new Date(todayStart.getTime() - 6 * DAY_MS);
    if (period === "month") return new Date(todayStart.getTime() - 29 * DAY_MS);
    return undefined;
  }

  private async loadCategoryCollapseMap() {
    const cats = await this.prisma.issueCategory.findMany({
      select: {
        id: true,
        name: true,
        color: true,
        parentId: true,
        parent: { select: { id: true, name: true, color: true } },
      },
    });
    const map = new Map<string, { id: string; name: string; color: string | null }>();
    for (const c of cats) {
      const top = c.parent ?? c;
      map.set(c.id, { id: top.id, name: top.name, color: top.color });
    }
    return map;
  }

  async territoryMatrix(scope: ScopeContext, query: TerritoryMatrixQuery) {
    const province = isProvinceWide(scope);
    const level: "district" | "mahalla" = province
      ? query.level === "mahalla"
        ? "mahalla"
        : "district"
      : "mahalla";
    const stream: "issues" | "signals" = query.stream === "signals" ? "signals" : "issues";
    const period: "today" | "week" | "month" | "all" =
      query.period === "today" ||
      query.period === "week" ||
      query.period === "month" ||
      query.period === "all"
        ? query.period
        : "week";

    const effectiveDistrictId = province
      ? query.districtId?.trim() || undefined
      : (scope.districtId ?? undefined);
    const since = this.periodStart(period);
    const searchQ = query.search?.trim().toLowerCase() || "";
    const now = new Date();

    const [catMap, districtObj] = await Promise.all([
      this.loadCategoryCollapseMap(),
      effectiveDistrictId
        ? this.prisma.district.findUnique({
            where: { id: effectiveDistrictId },
            select: { id: true, name: true },
          })
        : Promise.resolve(null),
    ]);

    type RawPoint = {
      rowKey: string;
      rowId: string | null;
      rowName: string;
      districtId: string | null;
      districtName: string | null;
      mahallaIdForCount: string | null;
      catId: string;
      catName: string;
      catColor: string | null;
      isOpen: boolean;
      isOverdue: boolean;
    };

    const points: RawPoint[] = [];

    if (stream === "issues") {
      const where: Prisma.IssueWhereInput = {};
      if (since) where.createdAt = { gte: since };
      if (effectiveDistrictId) where.mahalla = { districtId: effectiveDistrictId };

      const issues = await this.prisma.issue.findMany({
        where,
        select: {
          status: true,
          dueAt: true,
          categoryId: true,
          mahallaId: true,
          mahalla: {
            select: {
              id: true,
              name: true,
              district: { select: { id: true, name: true } },
            },
          },
        },
      });

      for (const item of issues) {
        const topCat = catMap.get(item.categoryId) ?? {
          id: item.categoryId,
          name: "Boshqa",
          color: null,
        };
        const isOpen = OPEN_ISSUE_STATUSES.includes(item.status);
        const isOverdue = isOpen && item.dueAt !== null && item.dueAt < now;

        if (level === "district") {
          const dId = item.mahalla?.district.id ?? null;
          const dName = item.mahalla?.district.name ?? "Hududi belgilanmagan";
          points.push({
            rowKey: dId ?? UNASSIGNED_KEY,
            rowId: dId,
            rowName: dName,
            districtId: dId,
            districtName: dName,
            mahallaIdForCount: item.mahallaId,
            catId: topCat.id,
            catName: topCat.name,
            catColor: topCat.color,
            isOpen,
            isOverdue,
          });
        } else {
          const mId = item.mahalla?.id ?? null;
          const mName = item.mahalla?.name ?? "MFY belgilanmagan";
          const dId = item.mahalla?.district.id ?? null;
          const dName = item.mahalla?.district.name ?? "—";
          points.push({
            rowKey: mId ?? `${UNASSIGNED_KEY}:${dId ?? "none"}`,
            rowId: mId,
            rowName: mName,
            districtId: dId,
            districtName: dName,
            mahallaIdForCount: mId,
            catId: topCat.id,
            catName: topCat.name,
            catColor: topCat.color,
            isOpen,
            isOverdue,
          });
        }
      }
    } else {
      const where: Prisma.GroupSignalWhereInput = {
        status: { not: SignalStatus.dismissed },
      };
      if (since) where.createdAt = { gte: since };
      if (effectiveDistrictId) {
        where.group = { mahalla: { districtId: effectiveDistrictId } };
      }

      const signals = await this.prisma.groupSignal.findMany({
        where,
        select: {
          status: true,
          categoryId: true,
          group: {
            select: {
              title: true,
              mahalla: {
                select: {
                  id: true,
                  name: true,
                  district: { select: { id: true, name: true } },
                },
              },
            },
          },
        },
      });

      for (const sig of signals) {
        const catLookup = sig.categoryId ? catMap.get(sig.categoryId) : undefined;
        const topCat = catLookup ?? { id: "__uncat__", name: "Aniqlanmagan", color: null };
        const isOpen = OPEN_SIGNAL_STATUSES.includes(sig.status);

        if (level === "district") {
          const dId = sig.group.mahalla?.district.id ?? null;
          const dName = sig.group.mahalla?.district.name ?? "Hududi belgilanmagan";
          points.push({
            rowKey: dId ?? UNASSIGNED_KEY,
            rowId: dId,
            rowName: dName,
            districtId: dId,
            districtName: dName,
            mahallaIdForCount: sig.group.mahalla?.id ?? null,
            catId: topCat.id,
            catName: topCat.name,
            catColor: topCat.color,
            isOpen,
            isOverdue: false,
          });
        } else {
          const mId = sig.group.mahalla?.id ?? null;
          const mName = sig.group.mahalla?.name ?? sig.group.title ?? "Guruh (MFY bog‘lanmagan)";
          const dId = sig.group.mahalla?.district.id ?? null;
          const dName = sig.group.mahalla?.district.name ?? "—";
          points.push({
            rowKey: mId ?? `grp:${mName}`,
            rowId: mId,
            rowName: mName,
            districtId: dId,
            districtName: dName,
            mahallaIdForCount: mId,
            catId: topCat.id,
            catName: topCat.name,
            catColor: topCat.color,
            isOpen,
            isOverdue: false,
          });
        }
      }
    }

    const colAcc = new Map<string, MatrixColumn>();
    const rowAcc = new Map<string, MatrixRow & { mahallaIds: Set<string> }>();

    for (const pt of points) {
      if (searchQ) {
        const hay = `${pt.rowName} ${pt.districtName ?? ""}`.toLowerCase();
        if (!hay.includes(searchQ)) continue;
      }

      let col = colAcc.get(pt.catId);
      if (!col) {
        col = {
          id: pt.catId,
          name: pt.catName,
          shortName: shortenCategoryName(pt.catName),
          color: pt.catColor,
          total: 0,
        };
        colAcc.set(pt.catId, col);
      }
      col.total += 1;

      let row = rowAcc.get(pt.rowKey);
      if (!row) {
        row = {
          id: pt.rowId,
          name: pt.rowName,
          districtId: pt.districtId,
          districtName: pt.districtName,
          total: 0,
          open: 0,
          overdue: 0,
          cells: {},
          mahallaIds: new Set<string>(),
        };
        rowAcc.set(pt.rowKey, row);
      }
      row.total += 1;
      if (pt.isOpen) row.open += 1;
      if (pt.isOverdue) row.overdue += 1;
      if (pt.mahallaIdForCount) row.mahallaIds.add(pt.mahallaIdForCount);

      let cell = row.cells[pt.catId];
      if (!cell) {
        cell = { count: 0, open: 0, overdue: 0 };
        row.cells[pt.catId] = cell;
      }
      cell.count += 1;
      if (pt.isOpen) cell.open += 1;
      if (pt.isOverdue) cell.overdue += 1;
    }

    const columns = Array.from(colAcc.values()).sort((a, b) => b.total - a.total);
    let maxCell = 0;
    let total = 0;
    let open = 0;
    let overdue = 0;

    const rows: MatrixRow[] = Array.from(rowAcc.values())
      .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
      .map(({ mahallaIds, ...r }) => {
        total += r.total;
        open += r.open;
        overdue += r.overdue;
        for (const c of Object.values(r.cells)) {
          if (c.count > maxCell) maxCell = c.count;
        }
        return {
          ...r,
          ...(level === "district" ? { mahallaCount: mahallaIds.size } : {}),
        };
      });

    return {
      meta: {
        level,
        stream,
        period,
        isDistrictScoped: !province,
        districtId: effectiveDistrictId ?? null,
        districtName: districtObj?.name ?? null,
        generatedAt: now.toISOString(),
      },
      summary: {
        total,
        open,
        overdue,
        rowCount: rows.length,
        maxCell,
        topRow: rows[0] ? { name: rows[0].name, total: rows[0].total } : null,
        topDirection: columns[0] ? { name: columns[0].name, total: columns[0].total } : null,
      },
      columns,
      rows,
    };
  }

  async exportTerritoryMatrixXlsx(
    scope: ScopeContext,
    query: TerritoryMatrixQuery,
  ): Promise<ExportResult> {
    const data = await this.territoryMatrix(scope, query);
    const isDist = data.meta.level === "district";
    const headers = [
      "№",
      isDist ? "Tuman / shahar" : "MFY",
      ...(isDist ? ["Faol MFY soni"] : ["Tuman / shahar"]),
      "Jami",
      "Ochiq",
      ...(data.meta.stream === "issues" ? ["Muddati o‘tgan"] : []),
      ...data.columns.map((c) => c.name),
    ];

    const matrixRows = data.rows.map((r, idx) => [
      idx + 1,
      xlsxText(r.name),
      ...(isDist ? [r.mahallaCount ?? 0] : [xlsxText(r.districtName ?? "—")]),
      r.total,
      r.open,
      ...(data.meta.stream === "issues" ? [r.overdue] : []),
      ...data.columns.map((c) => r.cells[c.id]?.count ?? 0),
    ]);

    const colSummaryRows = data.columns.map((c, idx) => [
      idx + 1,
      xlsxText(c.name),
      c.total,
      data.summary.total > 0 ? `${Math.round((c.total / data.summary.total) * 1000) / 10}%` : "0%",
    ]);

    const file = buildXlsx([
      {
        name: isDist ? "Tuman x Yo'nalish" : "MFY x Yo'nalish",
        headers,
        rows: matrixRows,
      },
      {
        name: "Yo'nalishlar jamlanmasi",
        headers: ["№", "Yo‘nalish", "Jami", "Ulushi"],
        rows: colSummaryRows,
      },
    ]);

    const filename = `hudud-matritsa-${data.meta.level}-${data.meta.period}-${todayTashkentIso()}.xlsx`;
    return { filename, file };
  }

  async hotspotAdvice(
    scope: ScopeContext,
    query: HotspotAdviceQuery,
  ): Promise<HotspotAdviceResult> {
    const province = isProvinceWide(scope);
    const period: "today" | "week" = query.period === "week" ? "week" : "today";
    const effectiveDistrictId = province
      ? query.districtId?.trim() || null
      : (scope.districtId ?? null);

    const cacheKey = `${province ? "prov" : "dist"}:${effectiveDistrictId ?? "all"}:${period}`;
    const nowMs = Date.now();
    if (!query.refresh) {
      const hit = this.adviceCache.get(cacheKey);
      if (hit && hit.expiresAt > nowMs) {
        return { ...hit.payload, meta: { ...hit.payload.meta, cached: true } };
      }
    }

    const todayStart = tashkentDayStart(0);
    const curStart = period === "today" ? todayStart : new Date(todayStart.getTime() - 6 * DAY_MS);
    const prevStart =
      period === "today"
        ? new Date(todayStart.getTime() - DAY_MS)
        : new Date(curStart.getTime() - 7 * DAY_MS);
    const now = new Date();

    const baseWhere: Prisma.IssueWhereInput = effectiveDistrictId
      ? { mahalla: { districtId: effectiveDistrictId } }
      : {};

    const [catMap, districtObj, curIssues, prevIssues] = await Promise.all([
      this.loadCategoryCollapseMap(),
      effectiveDistrictId
        ? this.prisma.district.findUnique({
            where: { id: effectiveDistrictId },
            select: { id: true, name: true },
          })
        : Promise.resolve(null),
      this.prisma.issue.findMany({
        where: { ...baseWhere, createdAt: { gte: curStart } },
        select: {
          status: true,
          dueAt: true,
          categoryId: true,
          mahallaId: true,
          mahalla: {
            select: {
              id: true,
              name: true,
              district: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.issue.findMany({
        where: { ...baseWhere, createdAt: { gte: prevStart, lt: curStart } },
        select: {
          categoryId: true,
          mahallaId: true,
          mahalla: { select: { district: { select: { id: true } } } },
        },
      }),
    ]);

    const prevDistCounts = new Map<string, number>();
    const prevMahallaCounts = new Map<string, number>();
    const prevDirCounts = new Map<string, number>();
    for (const p of prevIssues) {
      const dId = p.mahalla?.district.id;
      if (dId) prevDistCounts.set(dId, (prevDistCounts.get(dId) ?? 0) + 1);
      if (p.mahallaId) prevMahallaCounts.set(p.mahallaId, (prevMahallaCounts.get(p.mahallaId) ?? 0) + 1);
      const topCat = catMap.get(p.categoryId)?.id ?? p.categoryId;
      prevDirCounts.set(topCat, (prevDirCounts.get(topCat) ?? 0) + 1);
    }

    type DistAcc = {
      districtId: string;
      districtName: string;
      total: number;
      open: number;
      overdue: number;
      dirCounts: Map<string, number>;
      mahallaCounts: Map<string, number>;
    };
    type MahAcc = {
      mahallaId: string | null;
      mahallaName: string;
      districtId: string | null;
      districtName: string;
      total: number;
      open: number;
      overdue: number;
      dirCounts: Map<string, number>;
    };
    type DirAcc = {
      categoryId: string;
      name: string;
      color: string | null;
      total: number;
      open: number;
    };

    const distMap = new Map<string, DistAcc>();
    const mahMap = new Map<string, MahAcc>();
    const dirMap = new Map<string, DirAcc>();

    let openTotal = 0;
    let overdueTotal = 0;

    for (const item of curIssues) {
      const topCat = catMap.get(item.categoryId) ?? {
        id: item.categoryId,
        name: "Boshqa",
        color: null,
      };
      const isOpen = OPEN_ISSUE_STATUSES.includes(item.status);
      const isOverdue = isOpen && item.dueAt !== null && item.dueAt < now;
      if (isOpen) openTotal += 1;
      if (isOverdue) overdueTotal += 1;

      let dAcc = dirMap.get(topCat.id);
      if (!dAcc) {
        dAcc = { categoryId: topCat.id, name: topCat.name, color: topCat.color, total: 0, open: 0 };
        dirMap.set(topCat.id, dAcc);
      }
      dAcc.total += 1;
      if (isOpen) dAcc.open += 1;

      if (item.mahalla?.district) {
        const dId = item.mahalla.district.id;
        let dist = distMap.get(dId);
        if (!dist) {
          dist = {
            districtId: dId,
            districtName: item.mahalla.district.name,
            total: 0,
            open: 0,
            overdue: 0,
            dirCounts: new Map(),
            mahallaCounts: new Map(),
          };
          distMap.set(dId, dist);
        }
        dist.total += 1;
        if (isOpen) dist.open += 1;
        if (isOverdue) dist.overdue += 1;
        dist.dirCounts.set(topCat.name, (dist.dirCounts.get(topCat.name) ?? 0) + 1);
        dist.mahallaCounts.set(item.mahalla.name, (dist.mahallaCounts.get(item.mahalla.name) ?? 0) + 1);
      }

      const mKey = item.mahalla?.id ?? UNASSIGNED_KEY;
      let mah = mahMap.get(mKey);
      if (!mah) {
        mah = {
          mahallaId: item.mahalla?.id ?? null,
          mahallaName: item.mahalla?.name ?? "MFY belgilanmagan",
          districtId: item.mahalla?.district.id ?? null,
          districtName: item.mahalla?.district.name ?? "Hududi belgilanmagan",
          total: 0,
          open: 0,
          overdue: 0,
          dirCounts: new Map(),
        };
        mahMap.set(mKey, mah);
      }
      mah.total += 1;
      if (isOpen) mah.open += 1;
      if (isOverdue) mah.overdue += 1;
      mah.dirCounts.set(topCat.name, (mah.dirCounts.get(topCat.name) ?? 0) + 1);
    }

    const maxEntry = (m: Map<string, number>): string | null => {
      let best: string | null = null;
      let bestN = 0;
      for (const [k, v] of m.entries()) {
        if (v > bestN) {
          bestN = v;
          best = k;
        }
      }
      return best;
    };

    const topDistricts = Array.from(distMap.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 6)
      .map((d) => {
        const prev = prevDistCounts.get(d.districtId) ?? 0;
        return {
          districtId: d.districtId,
          districtName: d.districtName,
          total: d.total,
          prevTotal: prev,
          deltaPct: calcDeltaPct(d.total, prev),
          open: d.open,
          overdue: d.overdue,
          topDirection: maxEntry(d.dirCounts),
          topMahalla: maxEntry(d.mahallaCounts),
        };
      });

    const topMahallas = Array.from(mahMap.values())
      .filter((m) => m.mahallaId !== null)
      .sort((a, b) => b.total - a.total)
      .slice(0, 8)
      .map((m) => {
        const prev = m.mahallaId ? (prevMahallaCounts.get(m.mahallaId) ?? 0) : 0;
        return {
          mahallaId: m.mahallaId,
          mahallaName: m.mahallaName,
          districtId: m.districtId,
          districtName: m.districtName,
          total: m.total,
          prevTotal: prev,
          deltaPct: calcDeltaPct(m.total, prev),
          open: m.open,
          overdue: m.overdue,
          topDirection: maxEntry(m.dirCounts),
        };
      });

    const topDirections = Array.from(dirMap.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
      .map((d) => {
        const prev = prevDirCounts.get(d.categoryId) ?? 0;
        return {
          ...d,
          prevTotal: prev,
          deltaPct: calcDeltaPct(d.total, prev),
        };
      });

    const totals = {
      total: curIssues.length,
      prevTotal: prevIssues.length,
      deltaPct: calcDeltaPct(curIssues.length, prevIssues.length),
      open: openTotal,
      overdue: overdueTotal,
    };

    const periodLabel = period === "today" ? "Bugun" : "Oxirgi 7 kun";
    const isDistrictView = !province || Boolean(effectiveDistrictId);

    const buildHeuristic = (): HotspotAdviceResult["advice"] => {
      if (totals.total === 0) {
        return {
          headline: `${periodLabel} uchun yangi murojaatlar qayd etilmagan.`,
          summary: districtObj
            ? `${districtObj.name} bo‘yicha ${periodLabel.toLowerCase()} davrida yangi murojaat kelib tushmadi.`
            : `Viloyat bo‘yicha ${periodLabel.toLowerCase()} davrida yangi murojaat kelib tushmadi.`,
          focusAreas: [],
          recommendations: ["Avvalgi davrlardan qolgan ochiq va muddati o‘tgan murojaatlarni nazorat qiling."],
        };
      }

      const focusAreas: HotspotFocusArea[] = [];
      if (!isDistrictView) {
        for (const d of topDistricts.slice(0, 2)) {
          focusAreas.push({
            area: d.districtName,
            level: "district",
            issueCount: d.total,
            direction: d.topDirection ?? "Asosiy yo‘nalish",
            urgency: d.overdue > 0 || (d.deltaPct ?? 0) >= 30 ? "high" : "medium",
            action: `${d.topDirection ?? "Asosiy"} bo‘yicha ${d.open} ta ochiq murojaatni nazoratga olish${d.topMahalla ? ` (${d.topMahalla} MFYda eng yuqori yuklama)` : ""}.`,
          });
        }
        for (const m of topMahallas.slice(0, 2)) {
          focusAreas.push({
            area: `${m.mahallaName} (${m.districtName})`,
            level: "mahalla",
            issueCount: m.total,
            direction: m.topDirection ?? "Asosiy yo‘nalish",
            urgency: m.overdue > 0 || m.total >= 5 ? "high" : "medium",
            action: `${m.mahallaName}da ${m.topDirection ?? "muammolar"} bo‘yicha tezkor brigada biriktirish.`,
          });
        }
      } else {
        for (const m of topMahallas.slice(0, 4)) {
          focusAreas.push({
            area: m.mahallaName,
            level: "mahalla",
            issueCount: m.total,
            direction: m.topDirection ?? "Asosiy yo‘nalish",
            urgency: m.overdue > 0 || m.open >= 3 ? "high" : "medium",
            action: `${m.topDirection ?? "Asosiy"} bo‘yicha ${m.open} ta ochiq murojaatni bugun yopishga ustuvorlik bering.`,
          });
        }
      }

      const lead = !isDistrictView ? topDistricts[0] : topMahallas[0];
      const leadName = !isDistrictView
        ? topDistricts[0]?.districtName
        : topMahallas[0]?.mahallaName;
      const topDir = topDirections[0];

      const headline = leadName
        ? `${periodLabel}: eng yuqori yuklama ${leadName}da (${lead?.total ?? 0} ta), asosiy yo‘nalish — ${topDir?.name ?? "—"}.`
        : `${periodLabel}: jami ${totals.total} ta murojaat, ${totals.open} tasi ochiq.`;

      const summary = `${periodLabel} davomida ${districtObj ? `${districtObj.name} bo‘yicha` : "viloyat bo‘yicha"} jami ${totals.total} ta murojaat tushdi (${totals.open} ta ochiq${totals.overdue > 0 ? `, ${totals.overdue} ta muddati o‘tgan` : ""}). Eng ko‘p murojaat ${topDir ? `«${topDir.name}» (${topDir.total} ta)` : "asosiy yo‘nalish"} bo‘yicha kuzatilmoqda.`;

      const recs: string[] = [];
      if (topMahallas[0]) {
        recs.push(
          `Birinchi navbatda ${topMahallas[0].mahallaName}${!isDistrictView ? ` (${topMahallas[0].districtName})` : ""} MFYga e’tibor qarating — ${topMahallas[0].total} ta murojaat (${topMahallas[0].topDirection ?? "asosiy yo‘nalish"}).`,
        );
      }
      if (topDir) {
        recs.push(
          `«${topDir.name}» mas’ul tashkiloti bilan kunlik nazoratni kuchaytiring: ${topDir.open} ta ochiq murojaat yechim kutmoqda.`,
        );
      }
      if (totals.overdue > 0) {
        recs.push(`Muddati o‘tgan ${totals.overdue} ta murojaat bo‘yicha ijrochilardan bugun aniq natija talab qiling.`);
      } else {
        recs.push("Ochiq murojaatlar muddatidan oshib ketmasligi uchun eng gavjum MFYlardagi ijrochilarni taqsimlang.");
      }

      return { headline, summary, focusAreas, recommendations: recs };
    };

    let advice = buildHeuristic();
    let mode: "ai" | "heuristic" = "heuristic";

    if (env.aiApiKey && totals.total > 0) {
      try {
        const ai = new OpenAI({
          apiKey: env.aiApiKey,
          baseURL: env.aiBaseUrl,
          timeout: 18_000,
          maxRetries: 1,
        });
        const roleInstruction = isDistrictView
          ? `Foydalanuvchi — tuman operatori (${districtObj?.name ?? "tuman"}). Asosiy e’tiborni AYNAN QAYSI MFYlarda muammo ko‘paygani va qaysi yo‘nalishga tezkor chora kerakligiga qarat. focusAreas ichida faqat shu tumandagi eng muammoli MFYlarni (level: "mahalla") ko‘rsat.`
          : "Foydalanuvchi — viloyat ma’muri (admin). Asosiy e’tiborni QAYSI TUMANLARDA va QAYSI ANIQ MFYlarda muammolar eng ko‘p yig‘ilganiga qarat. focusAreas ichida 2 ta eng muammoli tuman (level: 'district') va 2 ta eng muammoli MFY (level: 'mahalla') ko‘rsat.";

        const completion = await ai.chat.completions.create({
          model: MODEL,
          temperature: 0.1,
          max_tokens: 1400,
          messages: [
            {
              role: "system",
              content: [
                "Sen Andijon viloyati E-Murojaat tizimining tezkor tahlilchi AI maslahatchisisan. Faqat o‘zbek tilida (lotin yozuvida) va faqat JSON qaytar.",
                roleInstruction,
                "QAT’IY QOIDA: Faqat berilgan JSON raqamlari va nomlariga tayan. Hech qachon mavjud bo‘lmagan MFY, tuman yoki son to‘qima! Qisqa, aniq, rahbar darajasida amaliy maslahat ber.",
              ].join("\n"),
            },
            {
              role: "user",
              content: JSON.stringify({
                davr: periodLabel,
                hudud: districtObj?.name ?? "Butun viloyat",
                umumiy: totals,
                top_tumanlar: isDistrictView ? [] : topDistricts,
                top_mfylar: topMahallas,
                top_yonalishlar: topDirections,
              }),
            },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "hotspot_advice", schema: HOTSPOT_AI_SCHEMA },
          },
        });

        const raw = completion.choices[0]?.message?.content;
        if (raw) {
          const parsed = JSON.parse(raw) as HotspotAdviceResult["advice"];
          if (parsed.headline && parsed.summary && Array.isArray(parsed.recommendations)) {
            advice = {
              headline: parsed.headline.trim(),
              summary: parsed.summary.trim(),
              focusAreas: Array.isArray(parsed.focusAreas) ? parsed.focusAreas.slice(0, 4) : [],
              recommendations: parsed.recommendations.map((r) => r.trim()).filter(Boolean).slice(0, 4),
            };
            mode = "ai";
          }
        }
      } catch (err) {
        this.log.warn(`Hotspot AI advice fallback: ${(err as Error).message}`);
      }
    }

    const payload: HotspotAdviceResult = {
      meta: {
        period,
        periodLabel,
        isDistrictScoped: isDistrictView,
        districtId: effectiveDistrictId,
        districtName: districtObj?.name ?? null,
        generatedAt: now.toISOString(),
        cached: false,
        mode,
      },
      totals,
      topDistricts: isDistrictView ? [] : topDistricts,
      topMahallas,
      topDirections,
      advice,
    };

    if (this.adviceCache.size >= AI_CACHE_MAX) {
      const oldestKey = this.adviceCache.keys().next().value;
      if (oldestKey) this.adviceCache.delete(oldestKey);
    }
    this.adviceCache.set(cacheKey, { expiresAt: nowMs + AI_CACHE_TTL_MS, payload });

    return payload;
  }
}
