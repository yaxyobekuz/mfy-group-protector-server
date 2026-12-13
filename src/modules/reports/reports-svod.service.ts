import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import ExcelJS from "exceljs";
import { IssueStatus, SignalSeverity, SignalStatus } from "@prisma/client";

import { PrismaService } from "../../prisma/prisma.service";
import type { RequestUser } from "../../common/decorators";
import type { ExportResult } from "./reports-export.service";
import type { SvodQuery } from "./dto/reports.dto";

const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
const MS_PER_DAY = 86_400_000;

export const STALE_SIGNAL_HOURS = 48;
export const BAYES_PRIOR_WEIGHT = 15;
export const SMALL_SAMPLE_MIN = 5;
export const PRESENT_GROUP_STATUSES = ["administrator", "member", "restricted"];

const C_BANNER_BG = "FF0F172A";
const C_SUBTITLE_BG = "FFF1F5F9";
const C_SECTION_BG = "FF334155";
const C_HEADER_BG = "FF1E293B";
const C_ZEBRA_BG = "FFF8FAFC";
const C_TOTAL_BG = "FFE2E8F0";
const C_MUTED_ROW_BG = "FFF8FAFC";
const C_DIVIDER_BG = "FFF1F5F9";
const C_BORDER = "FFCBD5E1";
const C_BORDER_DARK = "FF64748B";
const C_TEXT_DARK = "FF0F172A";
const C_TEXT_MUTED = "FF475569";
const C_WHITE = "FFFFFFFF";

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: C_BORDER } },
  left: { style: "thin", color: { argb: C_BORDER } },
  bottom: { style: "thin", color: { argb: C_BORDER } },
  right: { style: "thin", color: { argb: C_BORDER } },
};

const TOTAL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "medium", color: { argb: C_BORDER_DARK } },
  left: { style: "thin", color: { argb: C_BORDER } },
  bottom: { style: "double", color: { argb: C_BORDER_DARK } },
  right: { style: "thin", color: { argb: C_BORDER } },
};

const STATUS_UZ: Record<string, string> = {
  new: "Yangi",
  assigned: "Biriktirilgan",
  in_progress: "Jarayonda",
  resolved: "Hal qilindi",
  rejected: "Rad etildi",
};

const SEVERITY_UZ: Record<string, string> = {
  high: "Yuqori",
  medium: "O'rtacha",
  low: "Past",
};

export interface MetricsBucket {
  issuesTotal: number;
  issuesActive: number;
  issuesOverdue: number;
  issuesResolved: number;
  issuesRejected: number;
  issuesRejectPending: number;
  signalsTotal: number;
  signalsNew: number;
  signalsNewOver48h: number;
  signalsPending: number;
  signalsHigh: number;
  signalsAttached: number;
  signalsDismissed: number;
}

export const emptyBucket = (): MetricsBucket => ({
  issuesTotal: 0,
  issuesActive: 0,
  issuesOverdue: 0,
  issuesResolved: 0,
  issuesRejected: 0,
  issuesRejectPending: 0,
  signalsTotal: 0,
  signalsNew: 0,
  signalsNewOver48h: 0,
  signalsPending: 0,
  signalsHigh: 0,
  signalsAttached: 0,
  signalsDismissed: 0,
});

export interface UnifiedMetrics {
  activeTotal: number;
  overdueTotal: number;
  resolvedTotal: number;
  rejectedTotal: number;
  grandTotal: number;
  denom: number;
  rate: number | null;
}

export const unifiedOf = (b: MetricsBucket): UnifiedMetrics => {
  const activeTotal = b.issuesActive + b.signalsNew + b.signalsPending;
  const overdueTotal = b.issuesOverdue + b.signalsNewOver48h;
  const resolvedTotal = b.issuesResolved;
  const rejectedTotal = b.issuesRejected + b.signalsDismissed;
  const grandTotal = activeTotal + resolvedTotal + rejectedTotal;
  const denom = activeTotal + resolvedTotal;
  const rate = denom > 0 ? resolvedTotal / denom : null;
  return { activeTotal, overdueTotal, resolvedTotal, rejectedTotal, grandTotal, denom, rate };
};

export const weightedRateOf = (
  b: MetricsBucket,
  pBar: number,
  totalDenom: number,
  m = BAYES_PRIOR_WEIGHT,
): number | null => {
  if (totalDenom <= 0) return null;
  const u = unifiedOf(b);
  if (u.denom <= 0) return null;
  return (u.resolvedTotal + m * pBar) / (u.denom + m);
};

export const issueRateOf = (b: MetricsBucket): number => {
  const denom = b.issuesActive + b.issuesResolved;
  return denom > 0 ? b.issuesResolved / denom : 0;
};

export const overallRateOf = (b: MetricsBucket): number => {
  const denom = b.issuesActive + b.issuesResolved + b.signalsNew + b.signalsPending;
  return denom > 0 ? b.issuesResolved / denom : 0;
};

export function parseBoolFlag(
  raw: boolean | string | undefined,
  defaultValue: boolean,
): boolean {
  if (raw === undefined || raw === null || raw === "") return defaultValue;
  if (typeof raw === "boolean") return raw;
  const s = String(raw).trim().toLowerCase();
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0") return false;
  return defaultValue;
}

type Rgb = [number, number, number];
const PCT_STOPS: Array<{ t: number; fill: Rgb; font: Rgb }> = [
  { t: 0.0, fill: [0xff, 0xc7, 0xce], font: [0x9c, 0x00, 0x06] },
  { t: 0.25, fill: [0xfc, 0xe4, 0xd6], font: [0x9c, 0x3d, 0x00] },
  { t: 0.5, fill: [0xff, 0xeb, 0x9c], font: [0x9c, 0x65, 0x00] },
  { t: 0.75, fill: [0xe2, 0xef, 0xda], font: [0x27, 0x4e, 0x13] },
  { t: 1.0, fill: [0xc6, 0xef, 0xce], font: [0x00, 0x61, 0x00] },
];

const rgbToArgb = (rgb: Rgb): string =>
  "FF" +
  rgb
    .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();

const lerpRgb = (a: Rgb, b: Rgb, u: number): Rgb => [
  a[0] + (b[0] - a[0]) * u,
  a[1] + (b[1] - a[1]) * u,
  a[2] + (b[2] - a[2]) * u,
];

export function pctFillAndFont(rate: number | null): { fillArgb: string; fontArgb: string } {
  if (rate === null || !Number.isFinite(rate)) {
    return { fillArgb: "FFF1F5F9", fontArgb: "FF64748B" };
  }
  const r = Math.max(0, Math.min(1, rate));
  for (let i = 0; i < PCT_STOPS.length - 1; i++) {
    const a = PCT_STOPS[i];
    const b = PCT_STOPS[i + 1];
    if (r <= b.t || i === PCT_STOPS.length - 2) {
      const u = b.t > a.t ? (r - a.t) / (b.t - a.t) : 0;
      return {
        fillArgb: rgbToArgb(lerpRgb(a.fill, b.fill, u)),
        fontArgb: rgbToArgb(lerpRgb(a.font, b.font, u)),
      };
    }
  }
  return { fillArgb: "FFC6EFCE", fontArgb: "FF006100" };
}

export const sumMetricBuckets = (buckets: MetricsBucket[]): MetricsBucket => {
  const t = emptyBucket();
  for (const b of buckets) {
    t.issuesTotal += b.issuesTotal;
    t.issuesActive += b.issuesActive;
    t.issuesOverdue += b.issuesOverdue;
    t.issuesResolved += b.issuesResolved;
    t.issuesRejected += b.issuesRejected;
    t.issuesRejectPending += b.issuesRejectPending;
    t.signalsTotal += b.signalsTotal;
    t.signalsNew += b.signalsNew;
    t.signalsNewOver48h += b.signalsNewOver48h;
    t.signalsPending += b.signalsPending;
    t.signalsAttached += b.signalsAttached;
    t.signalsDismissed += b.signalsDismissed;
    t.signalsHigh += b.signalsHigh;
  }
  return t;
};

const extractCellRate = (val: ExcelJS.CellValue): number | null => {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (val && typeof val === "object" && "result" in val && typeof val.result === "number") {
    return Number.isFinite(val.result) ? val.result : null;
  }
  return null;
};

export interface DistrictCoverage {
  totalMfys: number;
  mappedMfys: number;
  rate: number | null;
}

export interface DistrictCoverageSummary {
  byDistrict: Map<string, DistrictCoverage>;
  totalMfys: number;
  mappedMfys: number;
  rate: number | null;
  activeGroupsCount: number;
}

export async function loadDistrictCoverage(
  prisma: PrismaService,
): Promise<DistrictCoverageSummary> {
  const [mahallas, activeGroups] = await Promise.all([
    prisma.mahalla.findMany({
      where: { isArchived: false },
      select: { id: true, districtId: true },
    }),
    prisma.telegramGroup.findMany({
      where: {
        mahallaId: { not: null },
        status: { in: PRESENT_GROUP_STATUSES },
      },
      select: { mahallaId: true },
    }),
  ]);

  const coveredMahallaIds = new Set<string>();
  for (const g of activeGroups) {
    if (g.mahallaId) coveredMahallaIds.add(g.mahallaId);
  }

  const byDistrict = new Map<string, DistrictCoverage>();
  let totalMfys = 0;
  let mappedMfys = 0;

  for (const m of mahallas) {
    let cur = byDistrict.get(m.districtId);
    if (!cur) {
      cur = { totalMfys: 0, mappedMfys: 0, rate: null };
      byDistrict.set(m.districtId, cur);
    }
    cur.totalMfys += 1;
    totalMfys += 1;
    if (coveredMahallaIds.has(m.id)) {
      cur.mappedMfys += 1;
      mappedMfys += 1;
    }
  }

  for (const cur of byDistrict.values()) {
    cur.rate = cur.totalMfys > 0 ? cur.mappedMfys / cur.totalMfys : null;
  }

  return {
    byDistrict,
    totalMfys,
    mappedMfys,
    rate: totalMfys > 0 ? mappedMfys / totalMfys : null,
    activeGroupsCount: activeGroups.length,
  };
}

const compareHonest = (
  a: { name: string; b: MetricsBucket },
  b: { name: string; b: MetricsBucket },
): number => {
  const ua = unifiedOf(a.b);
  const ub = unifiedOf(b.b);
  const ra = ua.rate ?? -1;
  const rb = ub.rate ?? -1;
  const rateDiff = rb - ra;
  if (Math.abs(rateDiff) > 1e-9) return rateDiff;
  if (ub.resolvedTotal !== ua.resolvedTotal) return ub.resolvedTotal - ua.resolvedTotal;
  if (ua.activeTotal !== ub.activeTotal) return ua.activeTotal - ub.activeTotal;
  return a.name.localeCompare(b.name, "uz");
};

const pad2 = (n: number): string => String(n).padStart(2, "0");

export const formatTashkentDate = (d: Date): string => {
  const t = new Date(d.getTime() + TASHKENT_OFFSET_MS);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
};

export const formatTashkentDateTime = (d: Date): string => {
  const t = new Date(d.getTime() + TASHKENT_OFFSET_MS);
  return `${pad2(t.getUTCDate())}.${pad2(t.getUTCMonth() + 1)}.${t.getUTCFullYear()} ${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
};

export const parseBound = (raw: string | undefined, endOfDay: boolean): Date | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const suffix = endOfDay ? "T23:59:59.999+05:00" : "T00:00:00.000+05:00";
    const parsed = new Date(trimmed + suffix);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException("Sana formati noto'g'ri (YYYY-MM-DD)");
    }
    return parsed;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException("Sana formati noto'g'ri (YYYY-MM-DD)");
  }
  return parsed;
};

export const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[ʻʼ’']/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "hisobot";

const colLetter = (n: number): string => {
  let s = "";
  let x = n;
  while (x > 0) {
    const rem = (x - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
};

export function addIssueToBucket(
  bucket: MetricsBucket,
  issue: { status: IssueStatus; dueAt: Date | null; rejectPending: boolean },
  nowMs: number,
): void {
  bucket.issuesTotal += 1;
  if (issue.status === IssueStatus.resolved) {
    bucket.issuesResolved += 1;
  } else if (issue.status === IssueStatus.rejected) {
    bucket.issuesRejected += 1;
  } else {
    bucket.issuesActive += 1;
    if (issue.dueAt && issue.dueAt.getTime() < nowMs) bucket.issuesOverdue += 1;
    if (issue.rejectPending) bucket.issuesRejectPending += 1;
  }
}

export function addSignalToBucket(
  bucket: MetricsBucket,
  sig: { status: SignalStatus; severity: SignalSeverity; createdAt: Date },
  staleCutoffMs: number,
): void {
  bucket.signalsTotal += 1;
  if (sig.status === SignalStatus.new) {
    bucket.signalsNew += 1;
    if (sig.createdAt.getTime() < staleCutoffMs) bucket.signalsNewOver48h += 1;
  } else if (sig.status === SignalStatus.dismiss_pending) {
    bucket.signalsPending += 1;
  } else if (sig.status === SignalStatus.attached) {
    bucket.signalsAttached += 1;
  } else if (sig.status === SignalStatus.dismissed) {
    bucket.signalsDismissed += 1;
  }
  if (sig.severity === SignalSeverity.high) bucket.signalsHigh += 1;
}

@Injectable()
export class ReportsSvodService {
  constructor(private readonly prisma: PrismaService) {}

  isFullSvodUser(user: RequestUser): boolean {
    return (
      user.role === "owner" ||
      user.username === "x_user" ||
      (user.role === "admin" && user.scopeKind === "province")
    );
  }

  isDistrictOperator(user: RequestUser): boolean {
    return (
      user.role === "operator" &&
      user.scopeKind === "district" &&
      Boolean(user.districtId)
    );
  }

  assertFullAllowed(user: RequestUser): void {
    if (this.isFullSvodUser(user)) return;
    throw new ForbiddenException("Axborot hisobotini yuklab olish huquqi yo'q");
  }

  assertAllowed(user: RequestUser): void {
    if (this.isFullSvodUser(user) || this.isDistrictOperator(user)) return;
    throw new ForbiddenException("Svod hisobotini yuklab olish huquqi yo'q");
  }

  async generate(query: SvodQuery, user: RequestUser): Promise<ExportResult> {
    this.assertAllowed(user);
    if (this.isFullSvodUser(user)) {
      return this.generateProvince(query);
    }
    return this.generateDistrict(query, user.districtId!);
  }

  private buildPeriod(query: SvodQuery) {
    const fromDate = parseBound(query.from, false);
    const toDate = parseBound(query.to, true);
    const createdAtFilter =
      fromDate || toDate
        ? {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          }
        : undefined;
    const now = new Date();
    const periodLabel =
      query.from && query.to
        ? `${query.from} — ${query.to}`
        : query.from
          ? `${query.from} dan`
          : query.to
            ? `${query.to} gacha`
            : "Barcha davr";
    const generatedAt = `${formatTashkentDateTime(now)} (Toshkent)`;
    return { createdAtFilter, now, periodLabel, generatedAt };
  }

  private async generateProvince(query: SvodQuery): Promise<ExportResult> {
    const { createdAtFilter, now, periodLabel, generatedAt } = this.buildPeriod(query);
    const nowMs = now.getTime();
    const staleCutoffMs = nowMs - STALE_SIGNAL_HOURS * 3_600_000;

    const includeCoverage = parseBoolFlag(query.includeCoverage, true);
    const weightByVolume = parseBoolFlag(query.weightByVolume, false);
    const categoryId = query.categoryId?.trim() || undefined;

    let selectedCategory: { id: string; name: string; orgName: string | null } | null = null;
    if (categoryId) {
      selectedCategory = await this.prisma.issueCategory.findFirst({
        where: { id: categoryId, isActive: true },
        select: { id: true, name: true, orgName: true },
      });
      if (!selectedCategory) {
        throw new BadRequestException("Faol yo'nalish topilmadi");
      }
    }

    const [districts, categories, assignees, issues, signals, coverage] = await Promise.all([
      this.prisma.district.findMany({
        where: { isArchived: false },
        select: { id: true, name: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.issueCategory.findMany({
        where: { isActive: true, parentId: null },
        select: { id: true, name: true, orgName: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.districtAssignee.findMany({
        where: { isActive: true },
        select: {
          districtId: true,
          categoryId: true,
          user: { select: { firstName: true, lastName: true, username: true } },
        },
      }),
      this.prisma.issue.findMany({
        where: {
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
          ...(selectedCategory ? { categoryId: selectedCategory.id } : {}),
        },
        select: {
          id: true,
          publicNo: true,
          status: true,
          dueAt: true,
          rejectPending: true,
          categoryId: true,
          mahallaId: true,
          category: { select: { name: true } },
          mahalla: {
            select: {
              name: true,
              districtId: true,
              district: { select: { name: true } },
            },
          },
          assignee: { select: { firstName: true, lastName: true } },
        },
      }),
      this.prisma.groupSignal.findMany({
        where: {
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
          ...(selectedCategory ? { categoryId: selectedCategory.id } : {}),
        },
        select: {
          id: true,
          status: true,
          severity: true,
          isDuplicate: true,
          categoryId: true,
          summary: true,
          sentAt: true,
          createdAt: true,
          category: { select: { name: true } },
          group: {
            select: {
              title: true,
              mahalla: {
                select: {
                  name: true,
                  districtId: true,
                  district: { select: { name: true } },
                },
              },
            },
          },
        },
      }),
      includeCoverage ? loadDistrictCoverage(this.prisma) : Promise.resolve(null),
    ]);

    const byDistrict = new Map<string, MetricsBucket>();
    for (const d of districts) byDistrict.set(d.id, emptyBucket());
    const unmapped = emptyBucket();

    const byCategory = new Map<string, MetricsBucket>();
    for (const c of categories) byCategory.set(c.id, emptyBucket());
    const uncategorized = emptyBucket();

    const byPair = new Map<string, MetricsBucket>();
    const assigneeByPair = new Map<string, string>();
    for (const a of assignees) {
      const full = [a.user.firstName, a.user.lastName].filter(Boolean).join(" ") || a.user.username;
      assigneeByPair.set(`${a.districtId}::${a.categoryId}`, full);
    }
    if (!selectedCategory) {
      for (const d of districts) {
        for (const c of categories) {
          byPair.set(`${d.id}::${c.id}`, emptyBucket());
        }
      }
    }

    const overdueRows: Array<{
      publicNo: string;
      districtName: string;
      mahallaName: string;
      categoryName: string;
      assigneeName: string;
      dueAt: Date;
      overdueDays: number;
      statusLabel: string;
    }> = [];

    for (const issue of issues) {
      const dId = issue.mahalla?.districtId ?? null;
      if (dId && byDistrict.has(dId)) {
        addIssueToBucket(byDistrict.get(dId)!, issue, nowMs);
      } else {
        addIssueToBucket(unmapped, issue, nowMs);
      }
      if (!selectedCategory) {
        if (issue.categoryId && byCategory.has(issue.categoryId)) {
          addIssueToBucket(byCategory.get(issue.categoryId)!, issue, nowMs);
        } else {
          addIssueToBucket(uncategorized, issue, nowMs);
        }
        if (dId && issue.categoryId && byPair.has(`${dId}::${issue.categoryId}`)) {
          addIssueToBucket(byPair.get(`${dId}::${issue.categoryId}`)!, issue, nowMs);
        }
      }
      if (
        issue.status !== IssueStatus.resolved &&
        issue.status !== IssueStatus.rejected &&
        issue.dueAt &&
        issue.dueAt.getTime() < nowMs
      ) {
        overdueRows.push({
          publicNo: issue.publicNo,
          districtName: issue.mahalla?.district?.name ?? "Belgilanmagan",
          mahallaName: issue.mahalla?.name ?? "Belgilanmagan",
          categoryName: issue.category?.name ?? "Noma'lum",
          assigneeName: issue.assignee
            ? [issue.assignee.firstName, issue.assignee.lastName].filter(Boolean).join(" ")
            : "Biriktirilmagan",
          dueAt: issue.dueAt,
          overdueDays: Math.max(1, Math.ceil((nowMs - issue.dueAt.getTime()) / MS_PER_DAY)),
          statusLabel: STATUS_UZ[issue.status] ?? issue.status,
        });
      }
    }

    const unansweredSignals: Array<{
      districtName: string;
      mahallaName: string;
      groupTitle: string;
      categoryName: string;
      severityLabel: string;
      sentAt: Date;
      waitHours: number;
      summary: string;
    }> = [];

    for (const sig of signals) {
      const dId = sig.group?.mahalla?.districtId ?? null;
      // Full-province Hududlar counts primary signals only (no double counting);
      // single-direction mode includes every signal targeting that direction.
      if (selectedCategory || !sig.isDuplicate) {
        if (dId && byDistrict.has(dId)) {
          addSignalToBucket(byDistrict.get(dId)!, sig, staleCutoffMs);
        } else {
          addSignalToBucket(unmapped, sig, staleCutoffMs);
        }
      }
      if (!selectedCategory) {
        if (sig.categoryId && byCategory.has(sig.categoryId)) {
          addSignalToBucket(byCategory.get(sig.categoryId)!, sig, staleCutoffMs);
        } else {
          addSignalToBucket(uncategorized, sig, staleCutoffMs);
        }
        if (dId && sig.categoryId && byPair.has(`${dId}::${sig.categoryId}`)) {
          addSignalToBucket(byPair.get(`${dId}::${sig.categoryId}`)!, sig, staleCutoffMs);
        }
      }
      if (sig.status === SignalStatus.new) {
        const ts = sig.sentAt ?? sig.createdAt;
        unansweredSignals.push({
          districtName: sig.group?.mahalla?.district?.name ?? "Belgilanmagan",
          mahallaName: sig.group?.mahalla?.name ?? "Belgilanmagan",
          groupTitle: sig.group?.title ?? "—",
          categoryName: sig.category?.name ?? "Yo'nalish aniqlanmagan",
          severityLabel: SEVERITY_UZ[sig.severity] ?? sig.severity,
          sentAt: ts,
          waitHours: Math.max(0, Math.round((nowMs - ts.getTime()) / 3_600_000)),
          summary: sig.summary,
        });
      }
    }

    overdueRows.sort((a, b) => b.overdueDays - a.overdueDays);
    unansweredSignals.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());

    const grandBucket = sumMetricBuckets([
      ...districts.map((d) => byDistrict.get(d.id)!),
      unmapped,
    ]);
    const grandU = unifiedOf(grandBucket);
    const pBar = grandU.denom > 0 ? grandU.resolvedTotal / grandU.denom : 0.5;

    const districtRows = districts
      .map((d) => ({
        id: d.id,
        name: d.name,
        b: byDistrict.get(d.id)!,
        coverage: coverage?.byDistrict.get(d.id) ?? { totalMfys: 0, mappedMfys: 0, rate: null },
      }))
      .sort((a, b) => {
        if (weightByVolume) {
          const wa = weightedRateOf(a.b, pBar, grandU.denom) ?? -1;
          const wb = weightedRateOf(b.b, pBar, grandU.denom) ?? -1;
          if (Math.abs(wb - wa) > 1e-9) return wb - wa;
          const ua = unifiedOf(a.b);
          const ub = unifiedOf(b.b);
          if (ub.resolvedTotal !== ua.resolvedTotal) return ub.resolvedTotal - ua.resolvedTotal;
          if (ua.activeTotal !== ub.activeTotal) return ua.activeTotal - ub.activeTotal;
          return a.name.localeCompare(b.name, "uz");
        }
        return compareHonest(a, b);
      });

    const wb = new ExcelJS.Workbook();
    wb.creator = "E-Murojaat";
    wb.created = now;

    const districtTitle = selectedCategory
      ? `E-MUROJAAT — "${selectedCategory.name.toUpperCase()}" YO'NALISHI BO'YICHA SVOD (16 TA HUDUD)`
      : "ANDIJON VILOYATI — HUDUDLAR BO'YICHA SVOD HISOBOTI (16 TA HUDUD)";

    this.buildDistrictsSheet(wb, {
      title: districtTitle,
      rows: districtRows,
      unmapped,
      coverage: includeCoverage ? coverage : null,
      weightByVolume,
      pBar,
      totalDenom: grandU.denom,
      periodLabel,
      generatedAt,
    });

    if (!selectedCategory) {
      const categoryRows = categories.map((c) => ({
        name: c.name,
        orgName: c.orgName ?? c.name,
        b: byCategory.get(c.id)!,
      }));

      this.buildCategoriesSheet(
        wb,
        categoryRows,
        uncategorized,
        periodLabel,
        generatedAt,
        `YO'NALISHLAR BO'YICHA SVOD HISOBOTI (${categories.length} TA YO'NALISH)`,
      );

      const pairRows: Array<{
        districtName: string;
        categoryName: string;
        orgName: string;
        assigneeName: string;
        b: MetricsBucket;
      }> = [];
      for (const d of districts) {
        for (const c of categories) {
          const key = `${d.id}::${c.id}`;
          pairRows.push({
            districtName: d.name,
            categoryName: c.name,
            orgName: c.orgName ?? c.name,
            assigneeName: assigneeByPair.get(key) ?? "Biriktirilmagan",
            b: byPair.get(key)!,
          });
        }
      }
      pairRows.sort((a, b) => {
        const dCmp = a.districtName.localeCompare(b.districtName, "uz");
        if (dCmp !== 0) return dCmp;
        return compareHonest(
          { name: a.categoryName, b: a.b },
          { name: b.categoryName, b: b.b },
        );
      });

      this.buildPairsSheet(wb, pairRows, periodLabel, generatedAt);
    }

    this.buildOverdueAndSignalsSheet(
      wb,
      overdueRows,
      unansweredSignals.slice(0, 100),
      periodLabel,
      generatedAt,
      selectedCategory ? `"${selectedCategory.name.toUpperCase()}" — ` : "",
    );

    const arr = await wb.xlsx.writeBuffer();
    const filename = selectedCategory
      ? `E-Murojaat_Svod_${slugify(selectedCategory.name)}_${formatTashkentDate(now)}.xlsx`
      : `E-Murojaat_Svod_${formatTashkentDate(now)}.xlsx`;
    return { filename, file: Buffer.from(arr) };
  }

  private async generateDistrict(query: SvodQuery, districtId: string): Promise<ExportResult> {
    const { createdAtFilter, now, periodLabel, generatedAt } = this.buildPeriod(query);
    const nowMs = now.getTime();
    const staleCutoffMs = nowMs - STALE_SIGNAL_HOURS * 3_600_000;

    const district = await this.prisma.district.findUnique({
      where: { id: districtId },
      select: { id: true, name: true },
    });
    if (!district) throw new BadRequestException("Tuman topilmadi");

    const [mahallas, categories, assignees, issues, signals] = await Promise.all([
      this.prisma.mahalla.findMany({
        where: { districtId, isArchived: false },
        select: { id: true, name: true },
        orderBy: { name: "asc" },
      }),
      this.prisma.issueCategory.findMany({
        where: { isActive: true, parentId: null },
        select: { id: true, name: true, orgName: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.districtAssignee.findMany({
        where: { districtId, isActive: true },
        select: {
          categoryId: true,
          user: { select: { firstName: true, lastName: true, username: true } },
        },
      }),
      this.prisma.issue.findMany({
        where: {
          mahalla: { districtId },
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
        },
        select: {
          id: true,
          publicNo: true,
          status: true,
          dueAt: true,
          rejectPending: true,
          categoryId: true,
          mahallaId: true,
          category: { select: { name: true } },
          mahalla: { select: { name: true } },
          assignee: { select: { firstName: true, lastName: true } },
        },
      }),
      this.prisma.groupSignal.findMany({
        where: {
          group: { mahalla: { districtId } },
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
        },
        select: {
          id: true,
          status: true,
          severity: true,
          isDuplicate: true,
          categoryId: true,
          summary: true,
          sentAt: true,
          createdAt: true,
          category: { select: { name: true } },
          group: {
            select: {
              title: true,
              mahallaId: true,
              mahalla: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    const byCategory = new Map<string, MetricsBucket>();
    for (const c of categories) byCategory.set(c.id, emptyBucket());
    const uncategorized = emptyBucket();

    const byMahalla = new Map<string, MetricsBucket>();
    for (const m of mahallas) byMahalla.set(m.id, emptyBucket());

    const assigneeByCat = new Map<string, string>();
    for (const a of assignees) {
      const full = [a.user.firstName, a.user.lastName].filter(Boolean).join(" ") || a.user.username;
      assigneeByCat.set(a.categoryId, full);
    }

    const overdueRows: Array<{
      publicNo: string;
      districtName: string;
      mahallaName: string;
      categoryName: string;
      assigneeName: string;
      dueAt: Date;
      overdueDays: number;
      statusLabel: string;
    }> = [];

    for (const issue of issues) {
      if (issue.mahallaId && byMahalla.has(issue.mahallaId)) {
        addIssueToBucket(byMahalla.get(issue.mahallaId)!, issue, nowMs);
      }
      if (issue.categoryId && byCategory.has(issue.categoryId)) {
        addIssueToBucket(byCategory.get(issue.categoryId)!, issue, nowMs);
      } else {
        addIssueToBucket(uncategorized, issue, nowMs);
      }
      if (
        issue.status !== IssueStatus.resolved &&
        issue.status !== IssueStatus.rejected &&
        issue.dueAt &&
        issue.dueAt.getTime() < nowMs
      ) {
        overdueRows.push({
          publicNo: issue.publicNo,
          districtName: district.name,
          mahallaName: issue.mahalla?.name ?? "Belgilanmagan",
          categoryName: issue.category?.name ?? "Noma'lum",
          assigneeName: issue.assignee
            ? [issue.assignee.firstName, issue.assignee.lastName].filter(Boolean).join(" ")
            : "Biriktirilmagan",
          dueAt: issue.dueAt,
          overdueDays: Math.max(1, Math.ceil((nowMs - issue.dueAt.getTime()) / MS_PER_DAY)),
          statusLabel: STATUS_UZ[issue.status] ?? issue.status,
        });
      }
    }

    const unansweredSignals: Array<{
      districtName: string;
      mahallaName: string;
      groupTitle: string;
      categoryName: string;
      severityLabel: string;
      sentAt: Date;
      waitHours: number;
      summary: string;
    }> = [];

    for (const sig of signals) {
      const mId = sig.group?.mahallaId ?? null;
      if (!sig.isDuplicate && mId && byMahalla.has(mId)) {
        addSignalToBucket(byMahalla.get(mId)!, sig, staleCutoffMs);
      }
      if (sig.categoryId && byCategory.has(sig.categoryId)) {
        addSignalToBucket(byCategory.get(sig.categoryId)!, sig, staleCutoffMs);
      } else {
        addSignalToBucket(uncategorized, sig, staleCutoffMs);
      }
      if (sig.status === SignalStatus.new) {
        const ts = sig.sentAt ?? sig.createdAt;
        unansweredSignals.push({
          districtName: district.name,
          mahallaName: sig.group?.mahalla?.name ?? "Belgilanmagan",
          groupTitle: sig.group?.title ?? "—",
          categoryName: sig.category?.name ?? "Yo'nalish aniqlanmagan",
          severityLabel: SEVERITY_UZ[sig.severity] ?? sig.severity,
          sentAt: ts,
          waitHours: Math.max(0, Math.round((nowMs - ts.getTime()) / 3_600_000)),
          summary: sig.summary,
        });
      }
    }

    overdueRows.sort((a, b) => b.overdueDays - a.overdueDays);
    unansweredSignals.sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());

    const categoryRows = categories.map((c) => ({
      name: c.name,
      orgName: assigneeByCat.get(c.id) ?? c.orgName ?? c.name,
      b: byCategory.get(c.id)!,
    }));

    const mahallaRows = mahallas
      .map((m) => ({ name: m.name, b: byMahalla.get(m.id)! }))
      .sort(compareHonest);

    const wb = new ExcelJS.Workbook();
    wb.creator = "E-Murojaat";
    wb.created = now;

    this.buildCategoriesSheet(
      wb,
      categoryRows,
      uncategorized,
      periodLabel,
      generatedAt,
      `${district.name.toUpperCase()} — YO'NALISHLAR BO'YICHA SVOD`,
      "Mas'ul ijrochi (Kuzatuvchi)",
    );
    this.buildMahallasSheet(wb, mahallaRows, district.name, periodLabel, generatedAt);
    this.buildOverdueAndSignalsSheet(
      wb,
      overdueRows,
      unansweredSignals.slice(0, 100),
      periodLabel,
      generatedAt,
    );

    const arr = await wb.xlsx.writeBuffer();
    const filename = `E-Murojaat_Svod_${slugify(district.name)}_${formatTashkentDate(now)}.xlsx`;
    return { filename, file: Buffer.from(arr) };
  }

  private setupBanner(
    ws: ExcelJS.Worksheet,
    colCount: number,
    title: string,
    periodLabel: string,
    generatedAt: string,
    freezeRow = 4,
    extraNote?: string,
  ): void {
    ws.views = [{ state: "frozen", ySplit: freezeRow }];
    ws.pageSetup = {
      paperSize: 9,
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    };

    ws.mergeCells(1, 1, 1, colCount);
    const r1 = ws.getRow(1);
    r1.height = 28;
    const c1 = ws.getCell(1, 1);
    c1.value = title;
    c1.font = { name: "Calibri", size: 13, bold: true, color: { argb: C_WHITE } };
    c1.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_BANNER_BG } };
    c1.alignment = { vertical: "middle", horizontal: "left", indent: 1 };

    ws.mergeCells(2, 1, 2, colCount);
    const r2 = ws.getRow(2);
    r2.height = 22;
    const c2 = ws.getCell(2, 1);
    const baseSub = `Davr: ${periodLabel}   |   Shakllantirilgan: ${generatedAt}   |   Muddati o'tgan = muddati o'tgan murojaatlar + 48 soatdan ortiq javobsiz signallar · Ijro % = Hal qilindi / (Jarayonda + Hal qilindi)`;
    c2.value = extraNote ? `${baseSub}   |   ${extraNote}` : baseSub;
    c2.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: C_TEXT_MUTED } };
    c2.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SUBTITLE_BG } };
    c2.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(3).height = 6;
  }

  private styleHeaders(ws: ExcelJS.Worksheet, rowNum: number, labels: string[]): void {
    const row = ws.getRow(rowNum);
    row.height = 28;
    labels.forEach((label, idx) => {
      const cell = row.getCell(idx + 1);
      cell.value = label;
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: C_WHITE } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_HEADER_BG } };
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      cell.border = THIN_BORDER;
    });
    ws.autoFilter = {
      from: { row: rowNum, column: 1 },
      to: { row: rowNum, column: labels.length },
    };
  }

  private styleDataRow(
    row: ExcelJS.Row,
    colCount: number,
    isZebra: boolean,
    opts: { centerCols: number[]; leftCols: number[]; pctCols: number[]; intCols: number[] },
    pctRates?: Record<number, number | null>,
    isMutedRow = false,
  ): void {
    row.height = 20;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.font = {
        name: "Calibri",
        size: 10,
        italic: isMutedRow && (opts.leftCols.includes(c) || opts.centerCols.includes(c)),
        color: { argb: isMutedRow ? C_TEXT_MUTED : C_TEXT_DARK },
      };
      if (isMutedRow) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_MUTED_ROW_BG } };
      } else if (isZebra) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_ZEBRA_BG } };
      }
      cell.border = THIN_BORDER;
      if (opts.centerCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "center" };
      else if (opts.leftCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      else cell.alignment = { vertical: "middle", horizontal: "right" };
      if (opts.pctCols.includes(c)) {
        const rate =
          pctRates && Object.prototype.hasOwnProperty.call(pctRates, c)
            ? pctRates[c]
            : extractCellRate(cell.value);
        if (rate === null || !Number.isFinite(rate)) {
          cell.alignment = { vertical: "middle", horizontal: "center" };
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
          cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF64748B" } };
        } else {
          cell.numFmt = "0.0%";
          const { fillArgb, fontArgb } = pctFillAndFont(rate);
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } };
          cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: fontArgb } };
        }
      } else if (opts.intCols.includes(c)) {
        cell.numFmt = "#,##0";
      }
    }
  }

  private styleTotalRow(
    row: ExcelJS.Row,
    colCount: number,
    opts: { centerCols: number[]; leftCols: number[]; pctCols: number[]; intCols: number[] },
    pctRates?: Record<number, number | null>,
  ): void {
    row.height = 24;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: C_TEXT_DARK } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      if (opts.centerCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "center" };
      else if (opts.leftCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "left" };
      else cell.alignment = { vertical: "middle", horizontal: "right" };
      if (opts.pctCols.includes(c)) {
        const rate =
          pctRates && Object.prototype.hasOwnProperty.call(pctRates, c)
            ? pctRates[c]
            : extractCellRate(cell.value);
        if (rate === null || !Number.isFinite(rate)) {
          cell.alignment = { vertical: "middle", horizontal: "center" };
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
          cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF64748B" } };
        } else {
          cell.numFmt = "0.0%";
          const { fillArgb, fontArgb } = pctFillAndFont(rate);
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } };
          cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: fontArgb } };
        }
      } else if (opts.intCols.includes(c)) {
        cell.numFmt = "#,##0";
      }
    }
  }

  private buildDistrictsSheet(
    wb: ExcelJS.Workbook,
    params: {
      title: string;
      rows: Array<{
        id: string;
        name: string;
        b: MetricsBucket;
        coverage: DistrictCoverage;
      }>;
      unmapped: MetricsBucket;
      coverage: DistrictCoverageSummary | null;
      weightByVolume: boolean;
      pBar: number;
      totalDenom: number;
      periodLabel: string;
      generatedAt: string;
    },
  ): void {
    const {
      title,
      rows,
      unmapped,
      coverage,
      weightByVolume,
      pBar,
      totalDenom,
      periodLabel,
      generatedAt,
    } = params;
    const includeCoverage = Boolean(coverage);
    const unmappedU = unifiedOf(unmapped);
    const hasUnmapped = unmappedU.grandTotal > 0;

    const ws = wb.addWorksheet("Hududlar");
    const headers: string[] = [
      "№",
      "Shahar / Tuman",
      "Jami (Signallar + Murojaatlar)",
      "Jarayonda (Ochiq + Javobsiz)",
      "Muddati o'tgan",
      "Hal qilindi",
      "Rad etildi (Muammo emas)",
    ];
    const widths: number[] = [6, 24, 17, 17, 14, 13, 17];
    const centerCols = [1];
    const leftCols = [2];
    const intCols = [3, 4, 5, 6, 7];
    const pctCols: number[] = [];

    let covPctCol = -1;
    if (includeCoverage) {
      headers.push("MFY qamrovi", "Qamrov %");
      widths.push(14, 13);
      centerCols.push(8);
      covPctCol = 9;
      pctCols.push(covPctCol);
    }

    const ijroColIdx = headers.length + 1;
    const ijroColLet = colLetter(ijroColIdx);
    headers.push("Ijro %");
    widths.push(13);
    pctCols.push(ijroColIdx);

    let weightColIdx = -1;
    if (weightByVolume) {
      weightColIdx = headers.length + 1;
      headers.push("Vaznli reyting %");
      widths.push(16);
      pctCols.push(weightColIdx);
    }

    const colCount = headers.length;
    const extraNote = weightByVolume
      ? "Reyting hajmni hisobga oluvchi adolatli formula (m=15) bo'yicha tartiblangan"
      : undefined;
    this.setupBanner(ws, colCount, title, periodLabel, generatedAt, 4, extraNote);
    this.styleHeaders(ws, 4, headers);
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 5;
    const dataRowCount = rows.length + (hasUnmapped ? 1 : 0);
    const endRow = startRow + dataRowCount - 1;
    const totRow = endRow + 1;
    const styleOpts = { centerCols, leftCols, pctCols, intCols };

    rows.forEach((item, idx) => {
      const r = startRow + idx;
      const u = unifiedOf(item.b);
      const wRate = weightByVolume ? weightedRateOf(item.b, pBar, totalDenom) : null;
      const values: ExcelJS.CellValue[] = [
        idx + 1,
        item.name,
        { formula: `D${r}+F${r}+G${r}`, result: u.grandTotal },
        u.activeTotal,
        u.overdueTotal,
        u.resolvedTotal,
        u.rejectedTotal,
      ];
      const pctRates: Record<number, number | null> = {};
      if (includeCoverage) {
        values.push(
          item.coverage.totalMfys > 0
            ? `${item.coverage.mappedMfys} / ${item.coverage.totalMfys}`
            : "—",
          item.coverage.rate !== null ? item.coverage.rate : "—",
        );
        pctRates[covPctCol] = item.coverage.rate;
      }
      values.push({
        formula: `IF((D${r}+F${r})>0,F${r}/(D${r}+F${r}),"—")`,
        result: u.rate !== null ? u.rate : "—",
      });
      pctRates[ijroColIdx] = u.rate;
      if (weightByVolume) {
        values.push({
          formula: `IF((D${r}+F${r})>0,(F${r}+${BAYES_PRIOR_WEIGHT}*$${ijroColLet}$${totRow})/(D${r}+F${r}+${BAYES_PRIOR_WEIGHT}),"—")`,
          result: wRate !== null ? wRate : "—",
        });
        pctRates[weightColIdx] = wRate;
      }
      const row = ws.getRow(r);
      row.values = values;
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts, pctRates);
    });

    if (hasUnmapped) {
      const r = startRow + rows.length;
      const values: ExcelJS.CellValue[] = [
        "—",
        "Hududi belgilanmagan",
        { formula: `D${r}+F${r}+G${r}`, result: unmappedU.grandTotal },
        unmappedU.activeTotal,
        unmappedU.overdueTotal,
        unmappedU.resolvedTotal,
        unmappedU.rejectedTotal,
      ];
      const pctRates: Record<number, number | null> = {};
      if (includeCoverage) {
        values.push("—", "—");
        pctRates[covPctCol] = null;
      }
      values.push({
        formula: `IF((D${r}+F${r})>0,F${r}/(D${r}+F${r}),"—")`,
        result: unmappedU.rate !== null ? unmappedU.rate : "—",
      });
      pctRates[ijroColIdx] = unmappedU.rate;
      if (weightByVolume) {
        values.push("—");
        pctRates[weightColIdx] = null;
      }
      const row = ws.getRow(r);
      row.values = values;
      this.styleDataRow(row, colCount, false, styleOpts, pctRates, true);
    }

    const totB = sumMetricBuckets([
      ...rows.map((x) => x.b),
      ...(hasUnmapped ? [unmapped] : []),
    ]);
    const totU = unifiedOf(totB);
    const sum = (col: string, result: number) =>
      dataRowCount > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})`, result } : 0;

    const totValues: ExcelJS.CellValue[] = [
      "",
      "JAMI",
      sum("C", totU.grandTotal),
      sum("D", totU.activeTotal),
      sum("E", totU.overdueTotal),
      sum("F", totU.resolvedTotal),
      sum("G", totU.rejectedTotal),
    ];
    const totPctRates: Record<number, number | null> = {};
    if (includeCoverage && coverage) {
      totValues.push(
        coverage.totalMfys > 0 ? `${coverage.mappedMfys} / ${coverage.totalMfys}` : "—",
        coverage.rate !== null ? coverage.rate : "—",
      );
      totPctRates[covPctCol] = coverage.rate;
    }
    totValues.push({
      formula: `IF((D${totRow}+F${totRow})>0,F${totRow}/(D${totRow}+F${totRow}),"—")`,
      result: totU.rate !== null ? totU.rate : "—",
    });
    totPctRates[ijroColIdx] = totU.rate;
    if (weightByVolume) {
      totValues.push(
        totU.rate !== null
          ? { formula: `IF(ISNUMBER(${ijroColLet}${totRow}),${ijroColLet}${totRow},"—")`, result: totU.rate }
          : "—",
      );
      totPctRates[weightColIdx] = totU.rate;
    }
    const tot = ws.getRow(totRow);
    tot.values = totValues;
    this.styleTotalRow(tot, colCount, styleOpts, totPctRates);
  }

  private buildEntityTable(
    ws: ExcelJS.Worksheet,
    title: string,
    entityColHeader: string,
    rows: Array<{ name: string; b: MetricsBucket }>,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const colCount = 8;
    this.setupBanner(ws, colCount, title, periodLabel, generatedAt, 4);
    this.styleHeaders(ws, 4, [
      "№",
      entityColHeader,
      "Jami (Signallar + Murojaatlar)",
      "Jarayonda (Ochiq + Javobsiz)",
      "Muddati o'tgan",
      "Hal qilindi",
      "Rad etildi (Muammo emas)",
      "Ijro %",
    ]);
    const widths = [6, 26, 17, 17, 14, 13, 17, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 5;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2],
      pctCols: [8],
      intCols: [3, 4, 5, 6, 7],
    };

    rows.forEach((item, idx) => {
      const r = startRow + idx;
      const u = unifiedOf(item.b);
      const row = ws.getRow(r);
      row.values = [
        idx + 1,
        item.name,
        { formula: `D${r}+F${r}+G${r}`, result: u.grandTotal },
        u.activeTotal,
        u.overdueTotal,
        u.resolvedTotal,
        u.rejectedTotal,
        {
          formula: `IF((D${r}+F${r})>0,F${r}/(D${r}+F${r}),"—")`,
          result: u.rate !== null ? u.rate : "—",
        },
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts, { 8: u.rate });
    });

    const endRow = startRow + rows.length - 1;
    const totRow = endRow + 1;
    const totB = sumMetricBuckets(rows.map((x) => x.b));
    const totU = unifiedOf(totB);
    const sum = (col: string, result: number) =>
      rows.length > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})`, result } : 0;

    const tot = ws.getRow(totRow);
    tot.values = [
      "",
      "JAMI",
      sum("C", totU.grandTotal),
      sum("D", totU.activeTotal),
      sum("E", totU.overdueTotal),
      sum("F", totU.resolvedTotal),
      sum("G", totU.rejectedTotal),
      {
        formula: `IF((D${totRow}+F${totRow})>0,F${totRow}/(D${totRow}+F${totRow}),"—")`,
        result: totU.rate !== null ? totU.rate : "—",
      },
    ];
    this.styleTotalRow(tot, colCount, styleOpts, { 8: totU.rate });
  }

  private buildMahallasSheet(
    wb: ExcelJS.Workbook,
    rows: Array<{ name: string; b: MetricsBucket }>,
    districtName: string,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const ws = wb.addWorksheet("MFYlar");
    this.buildEntityTable(
      ws,
      `${districtName.toUpperCase()} — MFYlar BO'YICHA SVOD HISOBOTI (${rows.length} TA MFY)`,
      "MFY",
      rows,
      periodLabel,
      generatedAt,
    );
  }

  private buildCategoriesSheet(
    wb: ExcelJS.Workbook,
    rawRows: Array<{ name: string; orgName: string; b: MetricsBucket }>,
    uncategorized: MetricsBucket,
    periodLabel: string,
    generatedAt: string,
    title: string,
    orgHeader = "Tashkilot / Ijrochi",
  ): void {
    const ws = wb.addWorksheet("Yo'nalishlar");
    const colCount = 9;
    this.setupBanner(ws, colCount, title, periodLabel, generatedAt, 4);
    this.styleHeaders(ws, 4, [
      "№",
      "Yo'nalish",
      orgHeader,
      "Jami (Signallar + Murojaatlar)",
      "Jarayonda (Ochiq + Javobsiz)",
      "Muddati o'tgan",
      "Hal qilindi",
      "Rad etildi (Muammo emas)",
      "Ijro %",
    ]);
    const widths = [6, 32, 32, 17, 17, 14, 13, 17, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const primary = rawRows
      .filter((item) => unifiedOf(item.b).denom >= SMALL_SAMPLE_MIN)
      .sort(compareHonest);
    const lowVolume = rawRows
      .filter((item) => unifiedOf(item.b).denom < SMALL_SAMPLE_MIN)
      .sort((a, b) => {
        const ua = unifiedOf(a.b);
        const ub = unifiedOf(b.b);
        if (ub.resolvedTotal !== ua.resolvedTotal) return ub.resolvedTotal - ua.resolvedTotal;
        if (ub.grandTotal !== ua.grandTotal) return ub.grandTotal - ua.grandTotal;
        return a.name.localeCompare(b.name, "uz");
      });
    const uncatU = unifiedOf(uncategorized);
    if (uncatU.grandTotal > 0) {
      lowVolume.push({ name: "Yo'nalish aniqlanmagan", orgName: "—", b: uncategorized });
    }

    const styleOpts = {
      centerCols: [1],
      leftCols: [2, 3],
      pctCols: [9],
      intCols: [4, 5, 6, 7, 8],
    };

    let curRow = 5;
    const ranges: Array<{ from: number; to: number }> = [];

    if (primary.length > 0) {
      const pStart = curRow;
      primary.forEach((item, idx) => {
        const r = curRow++;
        const u = unifiedOf(item.b);
        const row = ws.getRow(r);
        row.values = [
          idx + 1,
          item.name,
          item.orgName,
          { formula: `E${r}+G${r}+H${r}`, result: u.grandTotal },
          u.activeTotal,
          u.overdueTotal,
          u.resolvedTotal,
          u.rejectedTotal,
          {
            formula: `IF((E${r}+G${r})>0,G${r}/(E${r}+G${r}),"—")`,
            result: u.rate !== null ? u.rate : "—",
          },
        ];
        this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts, { 9: u.rate });
      });
      ranges.push({ from: pStart, to: curRow - 1 });
    }

    if (lowVolume.length > 0) {
      const divRowNum = curRow++;
      ws.mergeCells(divRowNum, 1, divRowNum, colCount);
      const divRow = ws.getRow(divRowNum);
      divRow.height = 22;
      for (let c = 1; c <= colCount; c++) {
        const cell = divRow.getCell(c);
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_DIVIDER_BG } };
        cell.border = THIN_BORDER;
      }
      const divCell = ws.getCell(divRowNum, 1);
      divCell.value =
        "Kam hajmli yo'nalishlar (< 5 ta faol/hal etilgan — asosiy reytingda qatnashmaydi)";
      divCell.font = { name: "Calibri", size: 9.5, bold: true, italic: true, color: { argb: C_TEXT_MUTED } };
      divCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };

      const lStart = curRow;
      lowVolume.forEach((item) => {
        const r = curRow++;
        const u = unifiedOf(item.b);
        const row = ws.getRow(r);
        row.values = [
          "—",
          item.name,
          item.orgName,
          { formula: `E${r}+G${r}+H${r}`, result: u.grandTotal },
          u.activeTotal,
          u.overdueTotal,
          u.resolvedTotal,
          u.rejectedTotal,
          {
            formula: `IF((E${r}+G${r})>0,G${r}/(E${r}+G${r}),"—")`,
            result: u.rate !== null ? u.rate : "—",
          },
        ];
        this.styleDataRow(row, colCount, false, styleOpts, { 9: u.rate }, true);
      });
      ranges.push({ from: lStart, to: curRow - 1 });
    }

    const totRow = curRow;
    const allBuckets = [...primary.map((x) => x.b), ...lowVolume.map((x) => x.b)];
    const totB = sumMetricBuckets(allBuckets);
    const totU = unifiedOf(totB);
    const sum = (col: string, result: number) => {
      if (ranges.length === 0) return 0;
      const expr = ranges.map((rg) => `${col}${rg.from}:${col}${rg.to}`).join(",");
      return { formula: `SUM(${expr})`, result };
    };

    const tot = ws.getRow(totRow);
    tot.values = [
      "",
      "JAMI",
      "",
      sum("D", totU.grandTotal),
      sum("E", totU.activeTotal),
      sum("F", totU.overdueTotal),
      sum("G", totU.resolvedTotal),
      sum("H", totU.rejectedTotal),
      {
        formula: `IF((E${totRow}+G${totRow})>0,G${totRow}/(E${totRow}+G${totRow}),"—")`,
        result: totU.rate !== null ? totU.rate : "—",
      },
    ];
    this.styleTotalRow(tot, colCount, styleOpts, { 9: totU.rate });

    const noteRowNum = totRow + 2;
    ws.mergeCells(noteRowNum, 1, noteRowNum, colCount);
    const noteRow = ws.getRow(noteRowNum);
    noteRow.height = 24;
    const noteCell = ws.getCell(noteRowNum, 1);
    noteCell.value =
      "Eslatma: Ko'p tashkilotli (2–3 yo'nalishga tegishli) signallar har bir mas'ul yo'nalish kesimida alohida hisoblangani sababli, «Yo'nalishlar» jami ko'rsatkichi «Hududlar» jami ko'rsatkichidan biroz farq qilishi mumkin.";
    noteCell.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: C_TEXT_MUTED } };
    noteCell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
  }

  private buildPairsSheet(
    wb: ExcelJS.Workbook,
    rows: Array<{
      districtName: string;
      categoryName: string;
      orgName: string;
      assigneeName: string;
      b: MetricsBucket;
    }>,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const ws = wb.addWorksheet("Hudud × Yo'nalish");
    const colCount = 11;
    this.setupBanner(
      ws,
      colCount,
      `HUDUD × YO'NALISH KESIMIDA BATAFSIL SVOD (${rows.length} TA JUFTLIK)`,
      periodLabel,
      generatedAt,
      4,
    );
    this.styleHeaders(ws, 4, [
      "№",
      "Hudud",
      "Yo'nalish",
      "Tashkilot",
      "Mas'ul ijrochi (Kuzatuvchi)",
      "Jami (Signallar + Murojaatlar)",
      "Jarayonda (Ochiq + Javobsiz)",
      "Muddati o'tgan",
      "Hal qilindi",
      "Rad etildi (Muammo emas)",
      "Ijro %",
    ]);
    const widths = [6, 22, 26, 28, 26, 17, 17, 14, 13, 17, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 5;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2, 3, 4, 5],
      pctCols: [11],
      intCols: [6, 7, 8, 9, 10],
    };

    rows.forEach((item, idx) => {
      const r = startRow + idx;
      const u = unifiedOf(item.b);
      const row = ws.getRow(r);
      row.values = [
        idx + 1,
        item.districtName,
        item.categoryName,
        item.orgName,
        item.assigneeName,
        { formula: `G${r}+I${r}+J${r}`, result: u.grandTotal },
        u.activeTotal,
        u.overdueTotal,
        u.resolvedTotal,
        u.rejectedTotal,
        {
          formula: `IF((G${r}+I${r})>0,I${r}/(G${r}+I${r}),"—")`,
          result: u.rate !== null ? u.rate : "—",
        },
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts, { 11: u.rate });
    });

    const endRow = startRow + rows.length - 1;
    const totRow = endRow + 1;
    const totB = sumMetricBuckets(rows.map((x) => x.b));
    const totU = unifiedOf(totB);
    const sum = (col: string, result: number) =>
      rows.length > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})`, result } : 0;

    const tot = ws.getRow(totRow);
    tot.values = [
      "",
      "JAMI",
      "",
      "",
      "",
      sum("F", totU.grandTotal),
      sum("G", totU.activeTotal),
      sum("H", totU.overdueTotal),
      sum("I", totU.resolvedTotal),
      sum("J", totU.rejectedTotal),
      {
        formula: `IF((G${totRow}+I${totRow})>0,I${totRow}/(G${totRow}+I${totRow}),"—")`,
        result: totU.rate !== null ? totU.rate : "—",
      },
    ];
    this.styleTotalRow(tot, colCount, styleOpts, { 11: totU.rate });
  }

  private buildOverdueAndSignalsSheet(
    wb: ExcelJS.Workbook,
    overdueRows: Array<{
      publicNo: string;
      districtName: string;
      mahallaName: string;
      categoryName: string;
      assigneeName: string;
      dueAt: Date;
      overdueDays: number;
      statusLabel: string;
    }>,
    unansweredSignals: Array<{
      districtName: string;
      mahallaName: string;
      groupTitle: string;
      categoryName: string;
      severityLabel: string;
      sentAt: Date;
      waitHours: number;
      summary: string;
    }>,
    periodLabel: string,
    generatedAt: string,
    titlePrefix = "",
  ): void {
    const ws = wb.addWorksheet("Muddati o'tgan va javobsizlar");
    const colCount = 9;
    this.setupBanner(
      ws,
      colCount,
      `${titlePrefix}MUDDATI O'TGAN MUROJAATLAR (${overdueRows.length} TA) VA ENG ESKI JAVOBSIZ SIGNALLAR (${unansweredSignals.length} TA)`,
      periodLabel,
      generatedAt,
    );
    ws.views = [{ state: "frozen", ySplit: 4 }];
    this.styleHeaders(ws, 4, [
      "№",
      "Raqam",
      "Hudud",
      "MFY",
      "Yo'nalish",
      "Ijrochi",
      "Muddat",
      "Kechikish (kun)",
      "Holat",
    ]);
    [6, 15, 22, 24, 26, 24, 18, 15, 16].forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    let curRow = 5;
    if (overdueRows.length === 0) {
      ws.mergeCells(curRow, 1, curRow, colCount);
      const cell = ws.getCell(curRow, 1);
      cell.value = "Muddati o'tgan murojaatlar mavjud emas.";
      cell.font = { name: "Calibri", size: 10, italic: true, color: { argb: C_TEXT_MUTED } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      ws.getRow(curRow).height = 22;
      curRow += 1;
    } else {
      const styleOpts = { centerCols: [1, 2, 7, 9], leftCols: [3, 4, 5, 6], pctCols: [], intCols: [8] };
      overdueRows.forEach((item, idx) => {
        const row = ws.getRow(curRow++);
        row.values = [
          idx + 1,
          item.publicNo,
          item.districtName,
          item.mahallaName,
          item.categoryName,
          item.assigneeName,
          formatTashkentDateTime(item.dueAt),
          item.overdueDays,
          item.statusLabel,
        ];
        this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts);
      });
    }

    curRow += 1;
    ws.mergeCells(curRow, 1, curRow, colCount);
    const secCell = ws.getCell(curRow, 1);
    secCell.value = `ENG ESKI JAVOBSIZ (YANGI) SIGNALLAR REYESTRI (TOP ${unansweredSignals.length} TA)`;
    secCell.font = { name: "Calibri", size: 11, bold: true, color: { argb: C_WHITE } };
    secCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SECTION_BG } };
    secCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(curRow).height = 24;
    curRow += 1;

    const sigHdr = ws.getRow(curRow++);
    sigHdr.height = 26;
    ["№", "Hudud", "MFY", "Guruh", "Yo'nalish", "Jiddiylik", "Yozilgan vaqt", "Kutish (soat)", "Qisqacha mazmun"].forEach(
      (label, i) => {
        const c = sigHdr.getCell(i + 1);
        c.value = label;
        c.font = { name: "Calibri", size: 10, bold: true, color: { argb: C_WHITE } };
        c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_HEADER_BG } };
        c.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
        c.border = THIN_BORDER;
      },
    );

    if (unansweredSignals.length === 0) {
      ws.mergeCells(curRow, 1, curRow, colCount);
      const cell = ws.getCell(curRow, 1);
      cell.value = "Javobsiz (yangi) signallar mavjud emas.";
      cell.font = { name: "Calibri", size: 10, italic: true, color: { argb: C_TEXT_MUTED } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      ws.getRow(curRow).height = 22;
    } else {
      const sigStyleOpts = { centerCols: [1, 6, 7], leftCols: [2, 3, 4, 5, 9], pctCols: [], intCols: [8] };
      ws.getColumn(9).width = 48;
      unansweredSignals.forEach((s, idx) => {
        const row = ws.getRow(curRow++);
        row.values = [
          idx + 1,
          s.districtName,
          s.mahallaName,
          s.groupTitle,
          s.categoryName,
          s.severityLabel,
          formatTashkentDateTime(s.sentAt),
          s.waitHours,
          s.summary,
        ];
        this.styleDataRow(row, colCount, idx % 2 === 1, sigStyleOpts);
      });
    }
  }
}
