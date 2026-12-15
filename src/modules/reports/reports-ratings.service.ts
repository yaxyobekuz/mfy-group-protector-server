import { Injectable } from "@nestjs/common";
import { IssueStatus, SignalStatus } from "@prisma/client";

import { PrismaService } from "../../prisma/prisma.service";
import { isProvinceWide, type ScopeContext } from "../../common/scope.util";
import type { ReportQuery } from "./dto/reports.dto";

const CLOSED_STATUSES: IssueStatus[] = [
  IssueStatus.resolved,
  IssueStatus.rejected,
];

export interface RatingMetrics {
  issues: {
    total: number;
    resolved: number;
    open: number;
    overdue: number;
    rejected: number;
    resolveRate: number;
    avgResolveHours: number | null;
  };
  overallRate: number;
  signals: {
    newCount: number;
    dismissPending: number;
    attached: number;
    dismissed: number;
  };
}

export interface DistrictRatingRow extends RatingMetrics {
  rank: number;
  districtId: string;
  districtName: string;
}

export interface DirectionRatingRow extends RatingMetrics {
  rank: number;
  categoryId: string;
  categoryName: string;
  orgName: string | null;
  icon: string | null;
}

export interface RatingsReportResponse {
  district: { id: string; name: string } | null;
  isDistrictScoped: boolean;
  districts: DistrictRatingRow[];
  directions: DirectionRatingRow[];
}

function parseDateBound(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw?.trim()) return undefined;
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return new Date(s + (endOfDay ? "T23:59:59.999+05:00" : "T00:00:00.000+05:00"));
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

interface Acc {
  total: number;
  resolved: number;
  open: number;
  overdue: number;
  rejected: number;
  resolveHoursSum: number;
  resolveHoursCount: number;
  newCount: number;
  dismissPending: number;
  attached: number;
  dismissed: number;
}

function emptyAcc(): Acc {
  return {
    total: 0,
    resolved: 0,
    open: 0,
    overdue: 0,
    rejected: 0,
    resolveHoursSum: 0,
    resolveHoursCount: 0,
    newCount: 0,
    dismissPending: 0,
    attached: 0,
    dismissed: 0,
  };
}

function toMetrics(a: Acc): RatingMetrics {
  const resolveRate =
    a.total > 0 ? Math.round((a.resolved / a.total) * 1000) / 10 : 0;
  const avgResolveHours =
    a.resolveHoursCount > 0
      ? Math.round((a.resolveHoursSum / a.resolveHoursCount) * 10) / 10
      : null;
  return {
    issues: {
      total: a.total,
      resolved: a.resolved,
      open: a.open,
      overdue: a.overdue,
      rejected: a.rejected,
      resolveRate,
      avgResolveHours,
    },
    overallRate:
      a.open + a.resolved + a.newCount + a.dismissPending > 0
        ? Math.round((a.resolved / (a.open + a.resolved + a.newCount + a.dismissPending)) * 1000) / 10
        : 0,
    signals: {
      newCount: a.newCount,
      dismissPending: a.dismissPending,
      attached: a.attached,
      dismissed: a.dismissed,
    },
  };
}

function compareRatings(
  a: RatingMetrics & { label: string },
  b: RatingMetrics & { label: string },
): number {
  if (b.overallRate !== a.overallRate) {
    return b.overallRate - a.overallRate;
  }
  if (a.signals.newCount !== b.signals.newCount) {
    return a.signals.newCount - b.signals.newCount;
  }
  if (b.issues.resolved !== a.issues.resolved) {
    return b.issues.resolved - a.issues.resolved;
  }
  if (b.issues.total !== a.issues.total) {
    return b.issues.total - a.issues.total;
  }
  return a.label.localeCompare(b.label, "uz");
}

@Injectable()
export class ReportsRatingsService {
  constructor(private readonly prisma: PrismaService) {}

  async ratings(
    scope: ScopeContext,
    query: ReportQuery,
  ): Promise<RatingsReportResponse> {
    const isDistrictScoped = !isProvinceWide(scope);
    const effectiveDistrictId = isDistrictScoped
      ? scope.districtId ?? "__hech-qanday-tuman__"
      : query.districtId?.trim() || null;

    const fromDate = parseDateBound(query.from, false);
    const toDate = parseDateBound(query.to, true);
    const dateFilter =
      fromDate || toDate
        ? {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          }
        : undefined;

    const nowMs = Date.now();

    const [allDistricts, activeCategories, allIssues, allSignals] =
      await Promise.all([
        this.prisma.district.findMany({
          where: { isArchived: false },
          orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
          select: { id: true, name: true },
        }),
        this.prisma.issueCategory.findMany({
          where: { isActive: true, parentId: null, id: scope.viewCategoryId ?? undefined },
          orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
          select: { id: true, name: true, orgName: true, icon: true },
        }),
        this.prisma.issue.findMany({
          where: { categoryId: scope.viewCategoryId ?? undefined, createdAt: dateFilter ?? undefined },
          select: {
            status: true,
            categoryId: true,
            dueAt: true,
            createdAt: true,
            reviewedAt: true,
            mahalla: { select: { districtId: true } },
          },
        }),
        this.prisma.groupSignal.findMany({
          where: { categoryId: scope.viewCategoryId ?? undefined, createdAt: dateFilter ?? undefined },
          select: {
            status: true,
            isDuplicate: true,
            categoryId: true,
            group: { select: { mahalla: { select: { districtId: true } } } },
          },
        }),
      ]);

    const distMap = new Map<string, Acc>();
    for (const d of allDistricts) distMap.set(d.id, emptyAcc());

    const dirMap = new Map<string, Acc>();
    for (const c of activeCategories) dirMap.set(c.id, emptyAcc());

    const accumulateIssue = (
      acc: Acc,
      issue: (typeof allIssues)[number],
    ) => {
      acc.total += 1;
      if (issue.status === IssueStatus.resolved) {
        acc.resolved += 1;
        if (issue.reviewedAt) {
          const hrs =
            Math.max(
              0,
              issue.reviewedAt.getTime() - issue.createdAt.getTime(),
            ) / 3_600_000;
          acc.resolveHoursSum += hrs;
          acc.resolveHoursCount += 1;
        }
      } else if (issue.status === IssueStatus.rejected) {
        acc.rejected += 1;
      } else {
        acc.open += 1;
        if (
          issue.dueAt &&
          issue.dueAt.getTime() < nowMs &&
          !CLOSED_STATUSES.includes(issue.status)
        ) {
          acc.overdue += 1;
        }
      }
    };

    const accumulateSignal = (
      acc: Acc,
      sig: (typeof allSignals)[number],
    ) => {
      if (sig.status === SignalStatus.new) acc.newCount += 1;
      else if (sig.status === SignalStatus.dismiss_pending) acc.dismissPending += 1;
      else if (sig.status === SignalStatus.attached) acc.attached += 1;
      else if (sig.status === SignalStatus.dismissed) acc.dismissed += 1;
    };

    for (const issue of allIssues) {
      const dId = issue.mahalla?.districtId ?? null;
      if (dId) {
        const dAcc = distMap.get(dId);
        if (dAcc) accumulateIssue(dAcc, issue);
      }
      if (!effectiveDistrictId || dId === effectiveDistrictId) {
        const cAcc = dirMap.get(issue.categoryId);
        if (cAcc) accumulateIssue(cAcc, issue);
      }
    }

    for (const sig of allSignals) {
      const dId = sig.group?.mahalla?.districtId ?? null;
      if (!sig.isDuplicate && dId) {
        const dAcc = distMap.get(dId);
        if (dAcc) accumulateSignal(dAcc, sig);
      }
      if (!effectiveDistrictId || dId === effectiveDistrictId) {
        if (sig.categoryId) {
          const cAcc = dirMap.get(sig.categoryId);
          if (cAcc) accumulateSignal(cAcc, sig);
        }
      }
    }

    const districtsSorted = allDistricts
      .map((d) => ({
        districtId: d.id,
        districtName: d.name,
        label: d.name,
        ...toMetrics(distMap.get(d.id)!),
      }))
      .sort(compareRatings)
      .map(({ label: _label, ...row }, idx) => ({
        rank: idx + 1,
        ...row,
      }));

    const directionsSorted = activeCategories
      .map((c) => ({
        categoryId: c.id,
        categoryName: c.name,
        orgName: c.orgName ?? null,
        icon: c.icon ?? null,
        label: c.name,
        ...toMetrics(dirMap.get(c.id)!),
      }))
      .sort(compareRatings)
      .map(({ label: _label, ...row }, idx) => ({
        rank: idx + 1,
        ...row,
      }));

    const district = effectiveDistrictId
      ? allDistricts.find((d) => d.id === effectiveDistrictId) ?? null
      : null;

    return {
      district,
      isDistrictScoped,
      districts: districtsSorted,
      directions: directionsSorted,
    };
  }
}
