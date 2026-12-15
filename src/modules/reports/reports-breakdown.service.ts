import { Injectable } from "@nestjs/common";
import { IssueStatus, SignalSeverity, SignalStatus, type Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { isProvinceWide, type ScopeContext } from "../../common/scope.util";
import { TASHKENT_OFFSET_MINUTES } from "../../common/date.util";
import type { ReportQuery } from "./dto/reports.dto";

const CLOSED_STATUSES: IssueStatus[] = [IssueStatus.resolved, IssueStatus.rejected];

export interface DirectionBreakdownRow {
  categoryId: string;
  name: string;
  orgName: string | null;
  color: string | null;
  assignee: {
    id: string;
    firstName: string;
    lastName: string;
    username: string;
    phone: string | null;
  } | null;
  issues: {
    total: number;
    open: number;
    resolved: number;
    overdue: number;
    rejected: number;
    rejectPending: number;
    resolveRate: number;
  };
  signals: {
    total: number;
    newCount: number;
    highSeverity: number;
    attached: number;
    dismissPending: number;
    dismissed: number;
  };
}

export interface DirectionBreakdownResponse {
  district: { id: string; name: string } | null;
  isDistrictScoped: boolean;
  rows: DirectionBreakdownRow[];
  totals: {
    issues: DirectionBreakdownRow["issues"];
    signals: DirectionBreakdownRow["signals"];
  };
}

function parseDateBound(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw?.trim()) return undefined;
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const utcMs = Date.UTC(y!, m! - 1, d!, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
    return new Date(utcMs - TASHKENT_OFFSET_MINUTES * 60_000);
  }
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? undefined : dt;
}

@Injectable()
export class ReportsBreakdownService {
  constructor(private readonly prisma: PrismaService) {}

  async directionBreakdown(
    scope: ScopeContext,
    query: Pick<ReportQuery, "districtId" | "from" | "to"> = {},
  ): Promise<DirectionBreakdownResponse> {
    const provinceWide = isProvinceWide(scope);
    const effectiveDistrictId = provinceWide
      ? query.districtId?.trim() || null
      : scope.districtId ?? null;

    const fromDate = parseDateBound(query.from, false);
    const toDate = parseDateBound(query.to, true);
    const createdAtFilter =
      fromDate || toDate
        ? {
            createdAt: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            },
          }
        : {};

    const [activeDirections, allCats, district, assignees] = await Promise.all([
      this.prisma.issueCategory.findMany({
        where: { isActive: true, parentId: null, id: scope.viewCategoryId ?? undefined },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        select: { id: true, name: true, orgName: true, color: true },
      }),
      this.prisma.issueCategory.findMany({
        select: { id: true, parentId: true },
      }),
      effectiveDistrictId
        ? this.prisma.district.findUnique({
            where: { id: effectiveDistrictId },
            select: { id: true, name: true },
          })
        : Promise.resolve(null),
      effectiveDistrictId
        ? this.prisma.districtAssignee.findMany({
            where: { districtId: effectiveDistrictId },
            select: {
              categoryId: true,
              user: {
                select: {
                  id: true,
                  firstName: true,
                  lastName: true,
                  username: true,
                  phone: true,
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    const parentMap = new Map<string, string | null>(allCats.map((c) => [c.id, c.parentId]));
    const activeSet = new Set(activeDirections.map((c) => c.id));
    const resolveRootDirection = (catId: string | null): string | null => {
      if (!catId) return null;
      if (activeSet.has(catId)) return catId;
      const p = parentMap.get(catId) ?? null;
      if (p && activeSet.has(p)) return p;
      return null;
    };

    const assigneeByCategory = new Map(assignees.map((a) => [a.categoryId, a.user]));

    const rowMap = new Map<string, DirectionBreakdownRow>(
      activeDirections.map((dir) => [
        dir.id,
        {
          categoryId: dir.id,
          name: dir.name,
          orgName: dir.orgName ?? null,
          color: dir.color ?? null,
          assignee: assigneeByCategory.get(dir.id) ?? null,
          issues: {
            total: 0,
            open: 0,
            resolved: 0,
            overdue: 0,
            rejected: 0,
            rejectPending: 0,
            resolveRate: 0,
          },
          signals: {
            total: 0,
            newCount: 0,
            highSeverity: 0,
            attached: 0,
            dismissPending: 0,
            dismissed: 0,
          },
        },
      ]),
    );

    if (provinceWide || effectiveDistrictId) {
      const issueWhere: Prisma.IssueWhereInput = {
        ...(effectiveDistrictId ? { mahalla: { districtId: effectiveDistrictId } } : {}),
        categoryId: scope.viewCategoryId ?? undefined,
        ...createdAtFilter,
      };
      const signalWhere: Prisma.GroupSignalWhereInput = {
        ...(effectiveDistrictId ? { group: { mahalla: { districtId: effectiveDistrictId } } } : {}),
        categoryId: scope.viewCategoryId ?? undefined,
        ...createdAtFilter,
      };
      const now = new Date();

      const [issueByStatus, issueOverdue, issueRejectPending, signalByStatus, signalHighNew] =
        await Promise.all([
          this.prisma.issue.groupBy({
            by: ["categoryId", "status"],
            where: issueWhere,
            _count: { _all: true },
          }),
          this.prisma.issue.groupBy({
            by: ["categoryId"],
            where: {
              ...issueWhere,
              status: { notIn: CLOSED_STATUSES },
              dueAt: { lt: now },
            },
            _count: { _all: true },
          }),
          this.prisma.issue.groupBy({
            by: ["categoryId"],
            where: {
              ...issueWhere,
              status: { notIn: CLOSED_STATUSES },
              rejectPending: true,
            },
            _count: { _all: true },
          }),
          this.prisma.groupSignal.groupBy({
            by: ["categoryId", "status"],
            where: signalWhere,
            _count: { _all: true },
          }),
          this.prisma.groupSignal.groupBy({
            by: ["categoryId"],
            where: {
              ...signalWhere,
              status: SignalStatus.new,
              severity: SignalSeverity.high,
            },
            _count: { _all: true },
          }),
        ]);

      for (const r of issueByStatus) {
        const key = resolveRootDirection(r.categoryId);
        const row = key ? rowMap.get(key) : undefined;
        if (!row) continue;
        const n = r._count._all;
        row.issues.total += n;
        if (r.status === IssueStatus.new || r.status === IssueStatus.in_progress) row.issues.open += n;
        else if (r.status === IssueStatus.resolved) row.issues.resolved += n;
        else if (r.status === IssueStatus.rejected) row.issues.rejected += n;
      }
      for (const r of issueOverdue) {
        const key = resolveRootDirection(r.categoryId);
        const row = key ? rowMap.get(key) : undefined;
        if (row) row.issues.overdue += r._count._all;
      }
      for (const r of issueRejectPending) {
        const key = resolveRootDirection(r.categoryId);
        const row = key ? rowMap.get(key) : undefined;
        if (row) row.issues.rejectPending += r._count._all;
      }
      for (const r of signalByStatus) {
        const key = resolveRootDirection(r.categoryId);
        const row = key ? rowMap.get(key) : undefined;
        if (!row) continue;
        const n = r._count._all;
        row.signals.total += n;
        if (r.status === SignalStatus.new) row.signals.newCount += n;
        else if (r.status === SignalStatus.attached) row.signals.attached += n;
        else if (r.status === SignalStatus.dismiss_pending) row.signals.dismissPending += n;
        else if (r.status === SignalStatus.dismissed) row.signals.dismissed += n;
      }
      for (const r of signalHighNew) {
        const key = resolveRootDirection(r.categoryId);
        const row = key ? rowMap.get(key) : undefined;
        if (row) row.signals.highSeverity += r._count._all;
      }
    }

    const rows = Array.from(rowMap.values());
    const totals: DirectionBreakdownResponse["totals"] = {
      issues: { total: 0, open: 0, resolved: 0, overdue: 0, rejected: 0, rejectPending: 0, resolveRate: 0 },
      signals: { total: 0, newCount: 0, highSeverity: 0, attached: 0, dismissPending: 0, dismissed: 0 },
    };

    for (const row of rows) {
      const denom = row.issues.total - row.issues.rejected;
      row.issues.resolveRate = denom > 0 ? Math.round((row.issues.resolved / denom) * 1000) / 10 : 0;
      totals.issues.total += row.issues.total;
      totals.issues.open += row.issues.open;
      totals.issues.resolved += row.issues.resolved;
      totals.issues.overdue += row.issues.overdue;
      totals.issues.rejected += row.issues.rejected;
      totals.issues.rejectPending += row.issues.rejectPending;
      totals.signals.total += row.signals.total;
      totals.signals.newCount += row.signals.newCount;
      totals.signals.highSeverity += row.signals.highSeverity;
      totals.signals.attached += row.signals.attached;
      totals.signals.dismissPending += row.signals.dismissPending;
      totals.signals.dismissed += row.signals.dismissed;
    }

    const totalDenom = totals.issues.total - totals.issues.rejected;
    totals.issues.resolveRate = totalDenom > 0 ? Math.round((totals.issues.resolved / totalDenom) * 1000) / 10 : 0;

    return { district, isDistrictScoped: !provinceWide, rows, totals };
  }
}
