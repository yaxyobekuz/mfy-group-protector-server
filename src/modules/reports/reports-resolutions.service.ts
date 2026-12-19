import { ForbiddenException, Injectable } from "@nestjs/common";
import { IssueStatus, type Prisma, type UserRole } from "@prisma/client";
import { formatDateTimeUz, TASHKENT_OFFSET_MINUTES } from "../../common/date.util";
import { isProvinceWide, type ScopeContext } from "../../common/scope.util";
import { buildXlsx, xlsxText } from "../../common/xlsx";
import { PrismaService } from "../../prisma/prisma.service";
import type { ResolutionExportQuery } from "./dto/reports.dto";
import type { ExportResult } from "./reports-export.service";

const DASH = "—";
const MAX_EXPORT_ROWS = 5000;

const ROLE_LABELS: Record<string, string> = {
  owner: "Tizim egasi",
  admin: "Administrator",
  operator: "Tuman operatori",
  viewer: "Mas’ul (tashkilot)",
};

const SOURCE_LABELS: Record<string, string> = {
  signal: "Telegram guruh",
  mobile: "Telegram bot / Ilova",
  bot: "Telegram bot",
  manual: "Qo‘lda kiritilgan",
};

const VERIFY_LABELS: Record<string, string> = {
  confirmed: "Tasdiqladi (Ha)",
  disputed: "E’tiroz bildirdi (Yo‘q)",
  admin_closed: "Admin yopiq qoldirdi",
  pending: "Kutilmoqda",
};

function parseDateBound(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw?.trim()) return undefined;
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

function pct(part: number, total: number): number {
  if (total <= 0) return 0;
  return Math.round((part / total) * 1000) / 10;
}

@Injectable()
export class ReportsResolutionsService {
  constructor(private readonly prisma: PrismaService) {}

  assertCanAccess(user: { role: string; permissions: string[] }) {
    const allowed =
      user.role === "owner" ||
      user.role === "admin" ||
      user.role === "operator" ||
      user.role === "viewer" ||
      user.permissions.includes("reports.view") ||
      user.permissions.includes("issues.view") ||
      user.permissions.includes("issues.resolve");
    if (!allowed) {
      throw new ForbiddenException("Hisobotni ko‘rish yoki yuklab olish uchun ruxsat yo‘q");
    }
  }

  private async resolveAllowedViewerCategories(scope: ScopeContext): Promise<string[] | null> {
    if (scope.role !== "viewer") return null;
    if (scope.viewCategoryId) return [scope.viewCategoryId];
    if (scope.assignedCategoryIds && scope.assignedCategoryIds.length > 0) {
      return scope.assignedCategoryIds;
    }
    const rules = await this.prisma.districtAssignee.findMany({
      where: { userId: scope.userId, isActive: true },
      select: { categoryId: true },
    });
    return rules.map((r) => r.categoryId);
  }

  private async buildWhere(
    scope: ScopeContext,
    query: ResolutionExportQuery,
  ): Promise<{ where: Prisma.IssueWhereInput; effectiveDistrictId: string | null }> {
    const provinceWide = isProvinceWide(scope);
    const effectiveDistrictId = provinceWide
      ? query.districtId?.trim() || null
      : (scope.districtId ?? null);

    const statusMode = query.status ?? "resolved";
    const statusFilter: IssueStatus[] =
      statusMode === "rejected"
        ? [IssueStatus.rejected]
        : statusMode === "closed"
          ? [IssueStatus.resolved, IssueStatus.rejected]
          : [IssueStatus.resolved];

    const fromDate = parseDateBound(query.from, false);
    const toDate = parseDateBound(query.to, true);
    const reviewedAtFilter =
      fromDate || toDate
        ? {
            reviewedAt: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            },
          }
        : {};

    const conditions: Prisma.IssueWhereInput[] = [
      { status: { in: statusFilter } },
      reviewedAtFilter,
    ];

    if (effectiveDistrictId) {
      conditions.push({ mahalla: { districtId: effectiveDistrictId } });
    } else if (!provinceWide) {
      // Defensive: district-scoped user without districtId sees nothing
      conditions.push({ id: "__none__" });
    }

    const viewerCats = await this.resolveAllowedViewerCategories(scope);
    if (viewerCats !== null) {
      if (viewerCats.length === 0) {
        conditions.push({ assigneeId: scope.userId });
      } else {
        conditions.push({
          OR: [
            { categoryId: { in: viewerCats } },
            { category: { parentId: { in: viewerCats } } },
            { assigneeId: scope.userId },
          ],
        });
      }
    }

    if (query.categoryId?.trim()) {
      const catId = query.categoryId.trim();
      conditions.push({
        OR: [{ categoryId: catId }, { category: { parentId: catId } }],
      });
    }

    if (query.role) {
      conditions.push({
        reviewer: { role: query.role as UserRole },
      });
    }

    if (query.userId?.trim()) {
      const uid = query.userId.trim();
      conditions.push({
        OR: [{ reviewedBy: uid }, { assigneeId: uid }],
      });
    }

    if (query.citizenVerifyStatus) {
      conditions.push({ citizenVerifyStatus: query.citizenVerifyStatus });
    }

    return { where: { AND: conditions }, effectiveDistrictId };
  }

  async exportXlsx(scope: ScopeContext, query: ResolutionExportQuery): Promise<ExportResult> {
    const { where } = await this.buildWhere(scope, query);

    const issues = await this.prisma.issue.findMany({
      where,
      orderBy: [{ reviewedAt: "desc" }, { createdAt: "desc" }],
      take: MAX_EXPORT_ROWS,
      select: {
        id: true,
        publicNo: true,
        title: true,
        body: true,
        status: true,
        source: true,
        sourceMeta: true,
        resolution: true,
        createdAt: true,
        dueAt: true,
        reviewedAt: true,
        groupReplySentAt: true,
        botNotifiedAt: true,
        citizenVerifyStatus: true,
        citizenVerifyNote: true,
        category: { select: { id: true, name: true, parent: { select: { name: true } } } },
        mahalla: { select: { name: true, district: { select: { name: true } } } },
        assignee: { select: { id: true, firstName: true, lastName: true, role: true } },
        reviewer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            role: true,
            district: { select: { name: true } },
          },
        },
        attachments: {
          where: { purpose: "resolution" },
          select: { id: true },
        },
      },
    });

    type Bucket = {
      key: string;
      label: string;
      role: string;
      area: string;
      total: number;
      resolved: number;
      rejected: number;
      onTime: number;
      overdue: number;
      hoursSum: number;
      hoursCount: number;
      withPhoto: number;
      confirmed: number;
      disputed: number;
    };

    const byEmployee = new Map<string, Bucket>();
    const byDirection = new Map<string, Bucket>();

    const touch = (map: Map<string, Bucket>, key: string, label: string, role: string, area: string): Bucket => {
      let b = map.get(key);
      if (!b) {
        b = {
          key,
          label,
          role,
          area,
          total: 0,
          resolved: 0,
          rejected: 0,
          onTime: 0,
          overdue: 0,
          hoursSum: 0,
          hoursCount: 0,
          withPhoto: 0,
          confirmed: 0,
          disputed: 0,
        };
        map.set(key, b);
      }
      return b;
    };

    const detailRows: unknown[][] = [];

    for (const issue of issues) {
      const catLabel = issue.category.parent
        ? `${issue.category.parent.name} → ${issue.category.name}`
        : issue.category.name;
      const districtName = issue.mahalla?.district.name ?? DASH;
      const mahallaName = issue.mahalla?.name ?? DASH;
      const assigneeName = issue.assignee
        ? `${issue.assignee.firstName} ${issue.assignee.lastName}`.trim()
        : DASH;
      const reviewerName = issue.reviewer
        ? `${issue.reviewer.firstName} ${issue.reviewer.lastName}`.trim()
        : DASH;
      const reviewerRole = issue.reviewer ? (ROLE_LABELS[issue.reviewer.role] ?? issue.reviewer.role) : DASH;

      const isResolved = issue.status === IssueStatus.resolved;
      const hasPhoto = issue.attachments.length > 0;
      const isOverdue = Boolean(issue.dueAt && issue.reviewedAt && issue.reviewedAt > issue.dueAt);
      const isOnTime = Boolean(issue.reviewedAt && (!issue.dueAt || issue.reviewedAt <= issue.dueAt));
      const hours =
        issue.reviewedAt && issue.createdAt
          ? Math.max(0, (issue.reviewedAt.getTime() - issue.createdAt.getTime()) / 3_600_000)
          : null;

      const empKey = issue.reviewer?.id ?? "__unknown__";
      const empArea = issue.reviewer?.district?.name ?? (issue.reviewer ? "Viloyat" : DASH);
      const empBucket = touch(byEmployee, empKey, reviewerName, reviewerRole, empArea);
      const dirBucket = touch(byDirection, issue.category.id, catLabel, "", "");

      for (const b of [empBucket, dirBucket]) {
        b.total += 1;
        if (isResolved) {
          b.resolved += 1;
          if (hasPhoto) b.withPhoto += 1;
          if (issue.citizenVerifyStatus === "confirmed") b.confirmed += 1;
          if (issue.citizenVerifyStatus === "disputed") b.disputed += 1;
        } else {
          b.rejected += 1;
        }
        if (isOverdue) b.overdue += 1;
        else if (isOnTime) b.onTime += 1;
        if (hours !== null) {
          b.hoursSum += hours;
          b.hoursCount += 1;
        }
      }

      const meta =
        issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
          ? (issue.sourceMeta as Record<string, unknown>)
          : null;
      const originalText =
        typeof meta?.originalText === "string" && meta.originalText.trim()
          ? meta.originalText.trim()
          : issue.body;

      detailRows.push([
        xlsxText(issue.publicNo),
        districtName,
        mahallaName,
        catLabel,
        isResolved ? "Hal qilingan" : "Rad etilgan",
        SOURCE_LABELS[issue.source] ?? issue.source,
        assigneeName,
        reviewerName,
        reviewerRole,
        formatDateTimeUz(issue.createdAt),
        issue.dueAt ? formatDateTimeUz(issue.dueAt) : DASH,
        issue.reviewedAt ? formatDateTimeUz(issue.reviewedAt) : DASH,
        isOverdue ? "Muddati o‘tgan" : "Muddatida",
        hasPhoto ? `Bor (${issue.attachments.length})` : "Yo‘q",
        issue.citizenVerifyStatus ? (VERIFY_LABELS[issue.citizenVerifyStatus] ?? issue.citizenVerifyStatus) : DASH,
        issue.citizenVerifyNote?.slice(0, 400) ?? DASH,
        originalText.slice(0, 600),
        (issue.resolution ?? DASH).slice(0, 1500),
      ]);
    }

    const empRows = Array.from(byEmployee.values())
      .sort((a, b) => b.resolved - a.resolved || b.total - a.total)
      .map((b) => {
        const verifiedTotal = b.confirmed + b.disputed;
        return [
          b.label,
          b.role,
          b.area,
          b.total,
          b.resolved,
          b.rejected,
          b.onTime,
          b.overdue,
          b.hoursCount > 0 ? Math.round((b.hoursSum / b.hoursCount) * 10) / 10 : DASH,
          b.withPhoto,
          pct(b.withPhoto, b.resolved),
          b.confirmed,
          b.disputed,
          verifiedTotal > 0 ? pct(b.disputed, verifiedTotal) : 0,
        ];
      });

    const dirRows = Array.from(byDirection.values())
      .sort((a, b) => b.resolved - a.resolved || b.total - a.total)
      .map((b) => {
        const verifiedTotal = b.confirmed + b.disputed;
        return [
          b.label,
          b.total,
          b.resolved,
          b.rejected,
          b.onTime,
          b.overdue,
          b.hoursCount > 0 ? Math.round((b.hoursSum / b.hoursCount) * 10) / 10 : DASH,
          b.withPhoto,
          pct(b.withPhoto, b.resolved),
          b.confirmed,
          b.disputed,
          verifiedTotal > 0 ? pct(b.disputed, verifiedTotal) : 0,
        ];
      });

    const stamp = new Date().toISOString().slice(0, 10);
    const file = buildXlsx([
      {
        name: "Xodimlar xulosasi",
        headers: [
          "Xodim",
          "Rol",
          "Hudud",
          "Jami yopilgan",
          "Hal qilingan",
          "Rad etilgan",
          "Muddatida",
          "Muddati o‘tgan",
          "O‘rtacha vaqt (soat)",
          "Foto-dalil bilan",
          "Foto-dalil (%)",
          "Fuqaro tasdiqladi",
          "Fuqaro e’tirozi",
          "E’tiroz (%)",
        ],
        rows: empRows,
      },
      {
        name: "Yo‘nalishlar",
        headers: [
          "Yo‘nalish",
          "Jami yopilgan",
          "Hal qilingan",
          "Rad etilgan",
          "Muddatida",
          "Muddati o‘tgan",
          "O‘rtacha vaqt (soat)",
          "Foto-dalil bilan",
          "Foto-dalil (%)",
          "Fuqaro tasdiqladi",
          "Fuqaro e’tirozi",
          "E’tiroz (%)",
        ],
        rows: dirRows,
      },
      {
        name: "Hal qilingan javoblar",
        headers: [
          "Raqam",
          "Tuman",
          "MFY",
          "Yo‘nalish",
          "Holat",
          "Manba",
          "Ijrochi",
          "Yopgan xodim",
          "Yopgan roli",
          "Kelgan vaqt",
          "Muddat",
          "Yopilgan vaqt",
          "Muddat holati",
          "Foto-dalil",
          "Fuqaro tasdig‘i",
          "Fuqaro izohi",
          "Murojaat matni",
          "Yakuniy javob (xabar)",
        ],
        rows: detailRows,
      },
    ]);

    return {
      filename: `ijro-hisoboti-${stamp}.xlsx`,
      file,
    };
  }

  async qualitySummary(scope: ScopeContext, query: ResolutionExportQuery) {
    const { where, effectiveDistrictId } = await this.buildWhere(scope, {
      ...query,
      status: "resolved",
    });

    const [issues, pendingAdminReplies, pendingAdminRechecks, staffList] = await Promise.all([
      this.prisma.issue.findMany({
        where,
        take: 10000,
        select: {
          id: true,
          botNotifiedAt: true,
          citizenVerifyStatus: true,
          category: { select: { id: true, name: true } },
          reviewer: { select: { id: true, firstName: true, lastName: true, role: true } },
          attachments: { where: { purpose: "resolution" }, select: { id: true } },
        },
      }),
      this.prisma.issue.count({
        where: {
          replyDraft: { not: null },
          status: { notIn: [IssueStatus.resolved, IssueStatus.rejected] },
          ...(effectiveDistrictId ? { mahalla: { districtId: effectiveDistrictId } } : {}),
        },
      }),
      this.prisma.issue.count({
        where: {
          operatorTask: "recheck",
          ...(effectiveDistrictId ? { mahalla: { districtId: effectiveDistrictId } } : {}),
        },
      }),
      scope.role === "viewer"
        ? Promise.resolve([])
        : this.prisma.user.findMany({
            where: {
              isActive: true,
              isArchived: false,
              ...(effectiveDistrictId
                ? { OR: [{ districtId: effectiveDistrictId }, { scopeKind: "province" }] }
                : {}),
            },
            orderBy: [{ role: "asc" }, { firstName: "asc" }],
            take: 300,
            select: { id: true, firstName: true, lastName: true, role: true },
          }),
    ]);

    let resolved = 0;
    let withPhoto = 0;
    let botNotified = 0;
    let confirmed = 0;
    let disputed = 0;
    let pendingVerify = 0;

    type StatRow = {
      id: string;
      name: string;
      role?: string;
      resolved: number;
      withPhoto: number;
      confirmed: number;
      disputed: number;
    };
    const byDir = new Map<string, StatRow>();
    const byRev = new Map<string, StatRow>();

    for (const item of issues) {
      resolved += 1;
      const hasPhoto = item.attachments.length > 0;
      if (hasPhoto) withPhoto += 1;
      if (item.botNotifiedAt) botNotified += 1;
      if (item.citizenVerifyStatus === "confirmed") confirmed += 1;
      else if (item.citizenVerifyStatus === "disputed") disputed += 1;
      else if (item.citizenVerifyStatus === "pending") pendingVerify += 1;

      const d = byDir.get(item.category.id) ?? {
        id: item.category.id,
        name: item.category.name,
        resolved: 0,
        withPhoto: 0,
        confirmed: 0,
        disputed: 0,
      };
      d.resolved += 1;
      if (hasPhoto) d.withPhoto += 1;
      if (item.citizenVerifyStatus === "confirmed") d.confirmed += 1;
      if (item.citizenVerifyStatus === "disputed") d.disputed += 1;
      byDir.set(item.category.id, d);

      if (item.reviewer) {
        const rName = `${item.reviewer.firstName} ${item.reviewer.lastName}`.trim();
        const r = byRev.get(item.reviewer.id) ?? {
          id: item.reviewer.id,
          name: rName,
          role: item.reviewer.role,
          resolved: 0,
          withPhoto: 0,
          confirmed: 0,
          disputed: 0,
        };
        r.resolved += 1;
        if (hasPhoto) r.withPhoto += 1;
        if (item.citizenVerifyStatus === "confirmed") r.confirmed += 1;
        if (item.citizenVerifyStatus === "disputed") r.disputed += 1;
        byRev.set(item.reviewer.id, r);
      }
    }

    const totalVotes = confirmed + disputed;
    return {
      totals: {
        resolved,
        withPhoto,
        photoRate: pct(withPhoto, resolved),
        botNotified,
        confirmed,
        disputed,
        pendingVerify,
        disputeRate: pct(disputed, totalVotes),
        confirmRate: pct(confirmed, totalVotes),
        pendingAdminReplies,
        pendingAdminRechecks,
      },
      byDirection: Array.from(byDir.values())
        .map((r) => ({
          ...r,
          photoRate: pct(r.withPhoto, r.resolved),
          disputeRate: pct(r.disputed, r.confirmed + r.disputed),
        }))
        .sort((a, b) => b.disputed - a.disputed || b.resolved - a.resolved),
      byReviewer: Array.from(byRev.values())
        .map((r) => ({
          ...r,
          roleLabel: r.role ? (ROLE_LABELS[r.role] ?? r.role) : DASH,
          photoRate: pct(r.withPhoto, r.resolved),
          disputeRate: pct(r.disputed, r.confirmed + r.disputed),
        }))
        .sort((a, b) => b.disputed - a.disputed || b.resolved - a.resolved)
        .slice(0, 30),
      staffOptions: staffList.map((u) => ({
        id: u.id,
        name: `${u.firstName} ${u.lastName}`.trim(),
        role: u.role,
        roleLabel: ROLE_LABELS[u.role] ?? u.role,
      })),
    };
  }
}
