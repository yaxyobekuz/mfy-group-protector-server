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

const C_BANNER_BG = "FF0F172A";
const C_SUBTITLE_BG = "FFF1F5F9";
const C_SECTION_BG = "FF334155";
const C_HEADER_BG = "FF1E293B";
const C_ZEBRA_BG = "FFF8FAFC";
const C_TOTAL_BG = "FFE2E8F0";
const C_BORDER = "FFCBD5E1";
const C_BORDER_DARK = "FF64748B";
const C_TEXT_DARK = "FF0F172A";
const C_TEXT_MUTED = "FF334155";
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
  bottom: { style: "medium", color: { argb: C_HEADER_BG } },
  right: { style: "thin", color: { argb: C_BORDER } },
};

const STATUS_UZ: Record<IssueStatus, string> = {
  new: "Yangi",
  in_progress: "Jarayonda",
  resolved: "Hal qilindi",
  rejected: "Rad etildi",
};

const SEVERITY_UZ: Record<SignalSeverity, string> = {
  high: "Yuqori",
  normal: "O'rta",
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
  signalsPending: 0,
  signalsHigh: 0,
  signalsAttached: 0,
  signalsDismissed: 0,
});

export const issueRateOf = (b: MetricsBucket): number => {
  const denom = b.issuesActive + b.issuesResolved;
  return denom > 0 ? b.issuesResolved / denom : 0;
};

export const overallRateOf = (b: MetricsBucket): number => {
  const denom = b.issuesActive + b.issuesResolved + b.signalsNew + b.signalsPending;
  return denom > 0 ? b.issuesResolved / denom : 0;
};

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

const sumMetricBuckets = (buckets: MetricsBucket[]): MetricsBucket => {
  const t: MetricsBucket = {
    issuesTotal: 0,
    issuesActive: 0,
    issuesOverdue: 0,
    issuesResolved: 0,
    issuesRejected: 0,
    issuesRejectPending: 0,
    signalsTotal: 0,
    signalsNew: 0,
    signalsPending: 0,
    signalsAttached: 0,
    signalsDismissed: 0,
    signalsHigh: 0,
  };
  for (const b of buckets) {
    t.issuesTotal += b.issuesTotal;
    t.issuesActive += b.issuesActive;
    t.issuesOverdue += b.issuesOverdue;
    t.issuesResolved += b.issuesResolved;
    t.issuesRejected += b.issuesRejected;
    t.issuesRejectPending += b.issuesRejectPending;
    t.signalsTotal += b.signalsTotal;
    t.signalsNew += b.signalsNew;
    t.signalsPending += b.signalsPending;
    t.signalsAttached += b.signalsAttached;
    t.signalsDismissed += b.signalsDismissed;
    t.signalsHigh += b.signalsHigh;
  }
  return t;
};

const nullableIssueRate = (b: MetricsBucket): number | null =>
  b.issuesActive + b.issuesResolved > 0 ? issueRateOf(b) : null;

const nullableOverallRate = (b: MetricsBucket): number | null =>
  b.issuesActive + b.issuesResolved + b.signalsNew + b.signalsPending > 0
    ? overallRateOf(b)
    : null;

const extractCellRate = (val: ExcelJS.CellValue): number | null => {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (val && typeof val === "object" && "result" in val && typeof val.result === "number") {
    return Number.isFinite(val.result) ? val.result : null;
  }
  return null;
};

const compareHonest = (
  a: { name: string; b: MetricsBucket },
  b: { name: string; b: MetricsBucket },
): number => {
  const rateDiff = overallRateOf(b.b) - overallRateOf(a.b);
  if (Math.abs(rateDiff) > 1e-9) return rateDiff;
  if (a.b.signalsNew !== b.b.signalsNew) return a.b.signalsNew - b.b.signalsNew;
  if (b.b.issuesResolved !== a.b.issuesResolved) return b.b.issuesResolved - a.b.issuesResolved;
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

const slugify = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "tuman";

function addIssueToBucket(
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

function addSignalToBucket(
  bucket: MetricsBucket,
  sig: { status: SignalStatus; severity: SignalSeverity },
): void {
  bucket.signalsTotal += 1;
  if (sig.status === SignalStatus.new) bucket.signalsNew += 1;
  else if (sig.status === SignalStatus.dismiss_pending) bucket.signalsPending += 1;
  else if (sig.status === SignalStatus.attached) bucket.signalsAttached += 1;
  else if (sig.status === SignalStatus.dismissed) bucket.signalsDismissed += 1;
  if (sig.severity === SignalSeverity.high) bucket.signalsHigh += 1;
}

@Injectable()
export class ReportsSvodService {
  constructor(private readonly prisma: PrismaService) {}

  isFullSvodUser(user: RequestUser): boolean {
    const allowed = (process.env.SVOD_ALLOWED_USERNAMES ?? "owner,x_user")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const uname = (user.username ?? "").trim().toLowerCase();
    return user.role === "owner" || allowed.includes(uname);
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

    const [districts, categories, assignees, issues, signals] = await Promise.all([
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
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        select: {
          id: true,
          publicNo: true,
          status: true,
          dueAt: true,
          rejectPending: true,
          categoryId: true,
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
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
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
    ]);

    const byDistrict = new Map<string, MetricsBucket>();
    for (const d of districts) byDistrict.set(d.id, emptyBucket());

    const byCategory = new Map<string, MetricsBucket>();
    for (const c of categories) byCategory.set(c.id, emptyBucket());
    const uncategorized = emptyBucket();

    const byPair = new Map<string, MetricsBucket>();
    for (const d of districts) {
      for (const c of categories) byPair.set(`${d.id}::${c.id}`, emptyBucket());
    }

    const assigneeMap = new Map<string, string>();
    for (const a of assignees) {
      const full = [a.user.firstName, a.user.lastName].filter(Boolean).join(" ").trim() || a.user.username;
      assigneeMap.set(`${a.districtId}::${a.categoryId}`, full);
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
      if (dId && byDistrict.has(dId)) addIssueToBucket(byDistrict.get(dId)!, issue, nowMs);
      if (issue.categoryId && byCategory.has(issue.categoryId)) {
        addIssueToBucket(byCategory.get(issue.categoryId)!, issue, nowMs);
      } else {
        addIssueToBucket(uncategorized, issue, nowMs);
      }
      if (dId && issue.categoryId && byPair.has(`${dId}::${issue.categoryId}`)) {
        addIssueToBucket(byPair.get(`${dId}::${issue.categoryId}`)!, issue, nowMs);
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
      // Primary signals only on Hududlar
      if (!sig.isDuplicate && dId && byDistrict.has(dId)) {
        addSignalToBucket(byDistrict.get(dId)!, sig);
      }
      // All signals targeting category on Yo'nalishlar & Hudud x Yo'nalish
      if (sig.categoryId && byCategory.has(sig.categoryId)) {
        addSignalToBucket(byCategory.get(sig.categoryId)!, sig);
      } else {
        addSignalToBucket(uncategorized, sig);
      }
      if (dId && sig.categoryId && byPair.has(`${dId}::${sig.categoryId}`)) {
        addSignalToBucket(byPair.get(`${dId}::${sig.categoryId}`)!, sig);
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

    const districtRows = districts
      .map((d) => ({ name: d.name, b: byDistrict.get(d.id)! }))
      .sort(compareHonest);

    const categoryRows = categories
      .map((c) => ({ name: c.name, orgName: c.orgName ?? c.name, b: byCategory.get(c.id)! }))
      .sort(compareHonest);
    if (uncategorized.signalsTotal > 0 || uncategorized.issuesTotal > 0) {
      categoryRows.push({
        name: "Yo'nalish aniqlanmagan",
        orgName: "—",
        b: uncategorized,
      });
    }

    const pairRows: Array<{
      districtName: string;
      categoryName: string;
      orgName: string;
      assigneeName: string;
      b: MetricsBucket;
    }> = [];
    for (const d of districts) {
      for (const c of categories) {
        pairRows.push({
          districtName: d.name,
          categoryName: c.name,
          orgName: c.orgName ?? c.name,
          assigneeName: assigneeMap.get(`${d.id}::${c.id}`) ?? "—",
          b: byPair.get(`${d.id}::${c.id}`)!,
        });
      }
    }

    const wb = new ExcelJS.Workbook();
    wb.creator = "E-Murojaat";
    wb.created = now;

    this.buildDistrictsSheet(wb, districtRows, periodLabel, generatedAt);
    this.buildCategoriesSheet(wb, categoryRows, periodLabel, generatedAt, "YO'NALISHLAR BO'YICHA SVOD HISOBOTI (17 TA YO'NALISH)");
    this.buildPairsSheet(wb, pairRows, periodLabel, generatedAt);
    this.buildOverdueAndSignalsSheet(wb, overdueRows, unansweredSignals.slice(0, 100), periodLabel, generatedAt);

    const arr = await wb.xlsx.writeBuffer();
    const filename = `E-Murojaat_Svod_${formatTashkentDate(now)}.xlsx`;
    return { filename, file: Buffer.from(arr) };
  }

  private async generateDistrict(query: SvodQuery, districtId: string): Promise<ExportResult> {
    const { createdAtFilter, now, periodLabel, generatedAt } = this.buildPeriod(query);
    const nowMs = now.getTime();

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
      const full = [a.user.firstName, a.user.lastName].filter(Boolean).join(" ").trim() || a.user.username;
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
        addSignalToBucket(byMahalla.get(mId)!, sig);
      }
      if (sig.categoryId && byCategory.has(sig.categoryId)) {
        addSignalToBucket(byCategory.get(sig.categoryId)!, sig);
      } else {
        addSignalToBucket(uncategorized, sig);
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

    const categoryRows = categories
      .map((c) => ({
        name: c.name,
        orgName: assigneeByCat.get(c.id) ?? c.orgName ?? c.name,
        b: byCategory.get(c.id)!,
      }))
      .sort(compareHonest);
    if (uncategorized.signalsTotal > 0 || uncategorized.issuesTotal > 0) {
      categoryRows.push({ name: "Yo'nalish aniqlanmagan", orgName: "—", b: uncategorized });
    }

    const mahallaRows = mahallas
      .map((m) => ({ name: m.name, b: byMahalla.get(m.id)! }))
      .sort(compareHonest);

    const wb = new ExcelJS.Workbook();
    wb.creator = "E-Murojaat";
    wb.created = now;

    this.buildCategoriesSheet(
      wb,
      categoryRows,
      periodLabel,
      generatedAt,
      `${district.name.toUpperCase()} — YO'NALISHLAR BO'YICHA SVOD`,
      "Mas'ul ijrochi (Kuzatuvchi)",
    );
    this.buildMahallasSheet(wb, mahallaRows, district.name, periodLabel, generatedAt);
    this.buildOverdueAndSignalsSheet(wb, overdueRows, unansweredSignals.slice(0, 100), periodLabel, generatedAt);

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
  ): void {
    ws.views = [{ state: "frozen", ySplit: 5 }];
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
    r2.height = 20;
    const c2 = ws.getCell(2, 1);
    c2.value = `Davr: ${periodLabel}   |   Shakllantirilgan: ${generatedAt}   |   Umumiy ijro % = Hal qilindi / (Aktiv + Hal qilindi + Yangi signallar + Tasdiqlashdagi signallar)`;
    c2.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: C_TEXT_MUTED } };
    c2.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SUBTITLE_BG } };
    c2.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(3).height = 6;
  }

  private styleSectionBand(
    ws: ExcelJS.Worksheet,
    rowNum: number,
    groups: Array<{ from: number; to: number; label: string }>,
  ): void {
    const row = ws.getRow(rowNum);
    row.height = 20;
    for (const g of groups) {
      if (g.to > g.from) ws.mergeCells(rowNum, g.from, rowNum, g.to);
      for (let c = g.from; c <= g.to; c++) {
        const cell = row.getCell(c);
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SECTION_BG } };
        cell.border = THIN_BORDER;
      }
      const first = row.getCell(g.from);
      first.value = g.label;
      first.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: C_WHITE } };
      first.alignment = { vertical: "middle", horizontal: "center" };
    }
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
  ): void {
    row.height = 20;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.font = { name: "Calibri", size: 10, color: { argb: C_TEXT_DARK } };
      if (isZebra) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_ZEBRA_BG } };
      }
      cell.border = THIN_BORDER;
      if (opts.centerCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "center" };
      else if (opts.leftCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      else cell.alignment = { vertical: "middle", horizontal: "right" };
      if (opts.pctCols.includes(c)) {
        cell.numFmt = "0.0%";
        const rate =
          pctRates && Object.prototype.hasOwnProperty.call(pctRates, c)
            ? pctRates[c]
            : extractCellRate(cell.value);
        const { fillArgb, fontArgb } = pctFillAndFont(rate);
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } };
        cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: fontArgb } };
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
    row.height = 22;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: C_TEXT_DARK } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      if (opts.centerCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "center" };
      else if (opts.leftCols.includes(c)) cell.alignment = { vertical: "middle", horizontal: "left" };
      else cell.alignment = { vertical: "middle", horizontal: "right" };
      if (opts.pctCols.includes(c)) {
        cell.numFmt = "0.0%";
        const rate =
          pctRates && Object.prototype.hasOwnProperty.call(pctRates, c)
            ? pctRates[c]
            : extractCellRate(cell.value);
        const { fillArgb, fontArgb } = pctFillAndFont(rate);
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } };
        cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: fontArgb } };
      } else if (opts.intCols.includes(c)) {
        cell.numFmt = "#,##0";
      }
    }
  }

  private buildEntityTable(
    ws: ExcelJS.Worksheet,
    title: string,
    entityColHeader: string,
    rows: Array<{ name: string; b: MetricsBucket }>,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const colCount = 16;
    this.setupBanner(ws, colCount, title, periodLabel, generatedAt);
    this.styleSectionBand(ws, 4, [
      { from: 1, to: 2, label: "HUDUD" },
      { from: 3, to: 9, label: "MUROJAATLAR" },
      { from: 10, to: 15, label: "SIGNALLAR (ASOSIY)" },
      { from: 16, to: 16, label: "YAKUNIY" },
    ]);
    this.styleHeaders(ws, 5, [
      "№",
      entityColHeader,
      "Jami",
      "Aktiv",
      "Muddati o'tgan",
      "Hal qilindi",
      "Rad etildi",
      "Tasdiqlashda",
      "Murojaat ijro %",
      "Jami signal",
      "Yangi (javobsiz)",
      "Tasdiqlashda",
      "Murojaatga aylangan",
      "Muammo emas",
      "Yuqori jiddiylik",
      "Umumiy ijro %",
    ]);
    const widths = [6, 28, 10, 10, 13, 12, 11, 13, 14, 12, 14, 13, 15, 13, 13, 14];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 6;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2],
      pctCols: [9, 16],
      intCols: [3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15],
    };

    rows.forEach((item, idx) => {
      const r = startRow + idx;
      const b = item.b;
      const row = ws.getRow(r);
      row.values = [
        idx + 1,
        item.name,
        b.issuesTotal,
        b.issuesActive,
        b.issuesOverdue,
        b.issuesResolved,
        b.issuesRejected,
        b.issuesRejectPending,
        { formula: `IF((D${r}+F${r})>0,F${r}/(D${r}+F${r}),0)`, result: issueRateOf(b) },
        b.signalsTotal,
        b.signalsNew,
        b.signalsPending,
        b.signalsAttached,
        b.signalsDismissed,
        b.signalsHigh,
        { formula: `IF((D${r}+F${r}+K${r}+L${r})>0,F${r}/(D${r}+F${r}+K${r}+L${r}),0)`, result: overallRateOf(b) },
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts, {
        9: nullableIssueRate(b),
        16: nullableOverallRate(b),
      });
    });

    const totB = sumMetricBuckets(rows.map((item) => item.b));
    const endRow = startRow + rows.length - 1;
    const totRow = endRow + 1;
    const tot = ws.getRow(totRow);
    const sum = (col: string) =>
      rows.length > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})` } : 0;
    tot.values = [
      "",
      "JAMI",
      sum("C"),
      sum("D"),
      sum("E"),
      sum("F"),
      sum("G"),
      sum("H"),
      { formula: `IF((D${totRow}+F${totRow})>0,F${totRow}/(D${totRow}+F${totRow}),0)`, result: issueRateOf(totB) },
      sum("J"),
      sum("K"),
      sum("L"),
      sum("M"),
      sum("N"),
      sum("O"),
      { formula: `IF((D${totRow}+F${totRow}+K${totRow}+L${totRow})>0,F${totRow}/(D${totRow}+F${totRow}+K${totRow}+L${totRow}),0)`, result: overallRateOf(totB) },
    ];
    this.styleTotalRow(tot, colCount, styleOpts, {
      9: nullableIssueRate(totB),
      16: nullableOverallRate(totB),
    });
  }

  private buildDistrictsSheet(
    wb: ExcelJS.Workbook,
    rows: Array<{ name: string; b: MetricsBucket }>,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const ws = wb.addWorksheet("Hududlar");
    this.buildEntityTable(
      ws,
      "ANDIJON VILOYATI — HUDUDLAR BO'YICHA SVOD HISOBOTI (16 TA HUDUD)",
      "Hudud (Tuman / Shahar)",
      rows,
      periodLabel,
      generatedAt,
    );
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
      "Mahalla (MFY)",
      rows,
      periodLabel,
      generatedAt,
    );
  }

  private buildCategoriesSheet(
    wb: ExcelJS.Workbook,
    rows: Array<{ name: string; orgName: string; b: MetricsBucket }>,
    periodLabel: string,
    generatedAt: string,
    title: string,
    orgHeader = "Mas'ul tashkilot",
  ): void {
    const ws = wb.addWorksheet("Yo'nalishlar");
    const colCount = 17;
    this.setupBanner(ws, colCount, title, periodLabel, generatedAt);
    this.styleSectionBand(ws, 4, [
      { from: 1, to: 3, label: "YO'NALISH VA MAS'UL" },
      { from: 4, to: 10, label: "MUROJAATLAR" },
      { from: 11, to: 16, label: "SIGNALLAR" },
      { from: 17, to: 17, label: "YAKUNIY" },
    ]);
    this.styleHeaders(ws, 5, [
      "№",
      "Yo'nalish",
      orgHeader,
      "Jami",
      "Aktiv",
      "Muddati o'tgan",
      "Hal qilindi",
      "Rad etildi",
      "Tasdiqlashda",
      "Murojaat ijro %",
      "Jami signal",
      "Yangi (javobsiz)",
      "Tasdiqlashda",
      "Murojaatga aylangan",
      "Muammo emas",
      "Yuqori jiddiylik",
      "Umumiy ijro %",
    ]);
    const widths = [6, 30, 32, 10, 10, 13, 12, 11, 13, 14, 12, 14, 13, 15, 13, 13, 14];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 6;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2, 3],
      pctCols: [10, 17],
      intCols: [4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16],
    };

    rows.forEach((item, idx) => {
      const r = startRow + idx;
      const b = item.b;
      const row = ws.getRow(r);
      row.values = [
        idx + 1,
        item.name,
        item.orgName,
        b.issuesTotal,
        b.issuesActive,
        b.issuesOverdue,
        b.issuesResolved,
        b.issuesRejected,
        b.issuesRejectPending,
        { formula: `IF((E${r}+G${r})>0,G${r}/(E${r}+G${r}),0)`, result: issueRateOf(b) },
        b.signalsTotal,
        b.signalsNew,
        b.signalsPending,
        b.signalsAttached,
        b.signalsDismissed,
        b.signalsHigh,
        { formula: `IF((E${r}+G${r}+L${r}+M${r})>0,G${r}/(E${r}+G${r}+L${r}+M${r}),0)`, result: overallRateOf(b) },
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts, {
        10: nullableIssueRate(b),
        17: nullableOverallRate(b),
      });
    });

    const totB = sumMetricBuckets(rows.map((item) => item.b));
    const endRow = startRow + rows.length - 1;
    const totRow = endRow + 1;
    const tot = ws.getRow(totRow);
    const sum = (col: string) =>
      rows.length > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})` } : 0;
    tot.values = [
      "",
      "JAMI",
      "",
      sum("D"),
      sum("E"),
      sum("F"),
      sum("G"),
      sum("H"),
      sum("I"),
      { formula: `IF((E${totRow}+G${totRow})>0,G${totRow}/(E${totRow}+G${totRow}),0)`, result: issueRateOf(totB) },
      sum("K"),
      sum("L"),
      sum("M"),
      sum("N"),
      sum("O"),
      sum("P"),
      { formula: `IF((E${totRow}+G${totRow}+L${totRow}+M${totRow})>0,G${totRow}/(E${totRow}+G${totRow}+L${totRow}+M${totRow}),0)`, result: overallRateOf(totB) },
    ];
    this.styleTotalRow(tot, colCount, styleOpts, {
      10: nullableIssueRate(totB),
      17: nullableOverallRate(totB),
    });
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
    const colCount = 17;
    this.setupBanner(
      ws,
      colCount,
      `HUDUD × YO'NALISH KESIMIDA BATAVSIL SVOD (${rows.length} TA JUFTLIK)`,
      periodLabel,
      generatedAt,
    );
    this.styleSectionBand(ws, 4, [
      { from: 1, to: 5, label: "HUDUD, YO'NALISH VA IJROCHI" },
      { from: 6, to: 11, label: "MUROJAATLAR" },
      { from: 12, to: 16, label: "SIGNALLAR" },
      { from: 17, to: 17, label: "YAKUNIY" },
    ]);
    this.styleHeaders(ws, 5, [
      "№",
      "Hudud",
      "Yo'nalish",
      "Tashkilot",
      "Ijrochi (Kuzatuvchi)",
      "Jami",
      "Aktiv",
      "Muddati o'tgan",
      "Hal qilindi",
      "Rad etildi",
      "Murojaat ijro %",
      "Jami signal",
      "Yangi",
      "Tasdiqlashda",
      "Aylangan",
      "Muammo emas",
      "Umumiy ijro %",
    ]);
    const widths = [6, 22, 26, 28, 26, 9, 9, 12, 11, 10, 13, 11, 10, 12, 11, 12, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 6;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2, 3, 4, 5],
      pctCols: [11, 17],
      intCols: [6, 7, 8, 9, 10, 12, 13, 14, 15, 16],
    };

    rows.forEach((item, idx) => {
      const r = startRow + idx;
      const b = item.b;
      const row = ws.getRow(r);
      row.values = [
        idx + 1,
        item.districtName,
        item.categoryName,
        item.orgName,
        item.assigneeName,
        b.issuesTotal,
        b.issuesActive,
        b.issuesOverdue,
        b.issuesResolved,
        b.issuesRejected,
        { formula: `IF((G${r}+I${r})>0,I${r}/(G${r}+I${r}),0)`, result: issueRateOf(b) },
        b.signalsTotal,
        b.signalsNew,
        b.signalsPending,
        b.signalsAttached,
        b.signalsDismissed,
        { formula: `IF((G${r}+I${r}+M${r}+N${r})>0,I${r}/(G${r}+I${r}+M${r}+N${r}),0)`, result: overallRateOf(b) },
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts, {
        11: nullableIssueRate(b),
        17: nullableOverallRate(b),
      });
    });

    const totB = sumMetricBuckets(rows.map((item) => item.b));
    const endRow = startRow + rows.length - 1;
    const totRow = endRow + 1;
    const tot = ws.getRow(totRow);
    const sum = (col: string) =>
      rows.length > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})` } : 0;
    tot.values = [
      "",
      "JAMI",
      "",
      "",
      "",
      sum("F"),
      sum("G"),
      sum("H"),
      sum("I"),
      sum("J"),
      { formula: `IF((G${totRow}+I${totRow})>0,I${totRow}/(G${totRow}+I${totRow}),0)`, result: issueRateOf(totB) },
      sum("L"),
      sum("M"),
      sum("N"),
      sum("O"),
      sum("P"),
      { formula: `IF((G${totRow}+I${totRow}+M${totRow}+N${totRow})>0,I${totRow}/(G${totRow}+I${totRow}+M${totRow}+N${totRow}),0)`, result: overallRateOf(totB) },
    ];
    this.styleTotalRow(tot, colCount, styleOpts, {
      11: nullableIssueRate(totB),
      17: nullableOverallRate(totB),
    });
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
  ): void {
    const ws = wb.addWorksheet("Muddati o'tgan va javobsizlar");
    const colCount = 9;
    this.setupBanner(
      ws,
      colCount,
      `MUDDATI O'TGAN MUROJAATLAR (${overdueRows.length} TA) VA ENG ESKI JAVOBSIZ SIGNALLAR (${unansweredSignals.length} TA)`,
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
      cell.value = "Tanlangan davrda muddati o'tgan ochiq murojaatlar mavjud emas.";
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
