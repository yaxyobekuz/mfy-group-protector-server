/**
 * MUAMMOLAR — RASMIY MUROJAAT NAVBATI.
 *
 * Muammo UCH YO'L bilan keladi va `source` ustuni buni MUHRLAYDI:
 *
 *   signal  — AI topdi, odam biriktirdi (`signals.service.ts#attach`)
 *   bot     — odam botdan qo'lda yubordi
 *   manual  — panelda qo'lda yaratildi
 *
 * ⚠️ MANBA O'ZGARMAYDI. Hisobotda "AI nechta muammo topdi, odam
 * nechta yubordi" degan savolga javob shu ustundan chiqadi — AI'ning
 * foydasini o'lchashning YAGONA yo'li.
 *
 * ⚠️ HUDUD MUAMMOGA MUHRLANADI (`mahallaId`), guruhdan jonli
 * o'qilmaydi. Guruhning MFY biriktirishi keyinroq o'zgarishi mumkin
 * va o'shanda o'tgan hisobot JIMGINA qayta yozilardi: "mart oyida
 * Chilonzorda 12 ta murojaat" degan raqam o'zgarib ketardi.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";

import { PrismaService } from "../../prisma/prisma.service";
import {
  canTouchDistrict,
  isProvinceWide,
  mahallaScopeWhere,
  type ScopeContext,
} from "../../common/scope.util";
import { paginate, type Paginated } from "../../common/dto/pagination.dto";
import { POINTS } from "../../common/points";
import {
  IssueSource,
  IssueStatus, SignalStatus,
  type IssuePriority,
  type Prisma,
} from "@prisma/client";
import { AssignmentRulesService } from "./assignment-rules.service";
import { IssueNotifyService } from "./issue-notify.service";
import type {
  AddCommentDto,
  AssignIssueDto,
  CreateIssueDto,
  ListIssuesQuery,
  ResolveIssueDto,
  UpdateIssueCategoryDto, UpdateIssueTerritoryDto,
} from "./dto/issues.dto";

/** Tranzaksiya ichida ishlatiladigan client turi. */
type TxClient = Prisma.TransactionClient;

/** Yopilgan holatlar — qayta yopib bo'lmaydi. */
const CLOSED_STATUSES: IssueStatus[] = [IssueStatus.resolved, IssueStatus.rejected];

@Injectable()
export class IssuesService {
  private readonly logger = new Logger(IssuesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: IssueNotifyService,
    private readonly rules: AssignmentRulesService,
  ) {}

  // ═══════════════════════════════════════════════════════════════
  //  YARATISH
  // ═══════════════════════════════════════════════════════════════

  /**
   * SIGNALDAN YARATADI — `signals.service.ts#attach` chaqiradi.
   *
   * ⚠️ TRANZAKSIYA TASHQARIDAN KELADI (`tx` parametri): muammo va
   * signal holati BIRGA o'zgarishi kerak. Ikkisi orasida uzilish
   * bo'lsa, muammo yaratilib signal `new` holida qolardi — va u
   * ikkinchi marta biriktirilib, IKKI muammo paydo bo'lardi.
   *
   * ⚠️ `authorChatId` BERILMAYDI: javob MFY guruhiga ketmasligi
   * kerak (bot u yerda kuzatuvchi).
   */
  async createFromSignal(
    tx: TxClient,
    input: {
      categoryId: string;
      mahallaId: string | null;
      title: string;
      body: string;
      priority?: IssuePriority;
      authorId: string;
      citizenId?: string | null;
      occurredAt?: Date | null;
      signalGroupKey?: string | null;
      sourceMeta: Prisma.InputJsonValue;
    },
  ) {
    const category = await tx.issueCategory.findUnique({
      where: { id: input.categoryId },
      select: { id: true, isActive: true, slaHours: true },
    });
    if (!category) throw new NotFoundException("Kategoriya topilmadi");
    if (!category.isActive) throw new BadRequestException("Kategoriya faol emas");

    /**
     * ⚠️ IJROCHI QOIDASI SIGNALDA HAM ISHLAYDI: signaldan chiqqan
     * muammo ham o'sha MFY ning o'sha yo'nalishiga tegishli va uni
     * boshqacha taqsimlash "botdan kelgani bir xodimda, signaldan
     * kelgani boshqasida" degan chalkashlik tug'dirardi.
     *
     * ⚠️ HOLAT `new` BO'LIB QOLADI — `assignment-rules.service.ts`
     * izohi: biriktirish avtomatik bo'lgani ish boshlanganini
     * bildirmaydi.
     */
    const auto = await this.rules.fieldsFor(
      input.mahallaId,
      input.categoryId,
      category.slaHours,
    );

    return tx.issue.create({
      data: {
        publicNo: await this.nextPublicNo(tx),
        categoryId: input.categoryId,
        source: IssueSource.signal,
        mahallaId: input.mahallaId,
        title: input.title,
        body: input.body,
        priority: input.priority,
        authorId: input.authorId,
        ...(input.citizenId ? { citizenId: input.citizenId } : {}),
        ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
        ...(input.signalGroupKey ? { signalGroupKey: input.signalGroupKey } : {}),
        sourceMeta: input.sourceMeta,
        ...(auto
          ? { assigneeId: auto.assigneeId, dueAt: auto.dueAt, dueSource: "rule" }
          : {}),
      },
      select: { id: true, publicNo: true, assigneeId: true },
    });
  }

  /** PANELDA QO'LDA YARATADI. */
  async create(dto: CreateIssueDto, scope: ScopeContext) {
    const category = await this.prisma.issueCategory.findUnique({
      where: { id: dto.categoryId },
      select: { id: true, isActive: true, slaHours: true },
    });
    if (!category) throw new NotFoundException("Kategoriya topilmadi");
    if (!category.isActive) throw new BadRequestException("Kategoriya faol emas");

    if (dto.mahallaId) {
      const mahalla = await this.prisma.mahalla.findUnique({
        where: { id: dto.mahallaId },
        select: { districtId: true },
      });
      if (!mahalla) throw new NotFoundException("MFY topilmadi");

      if (!canTouchDistrict(scope, mahalla.districtId)) {
        throw new ForbiddenException("Bu MFY sizning qamrovingizda emas");
      }
    }

    /**
     * ⚠️ QO'LDA KO'RSATILGAN IJROCHI USTUN: qoida — ZAXIRA javob,
     * odamning qarorini bosib o'tmaydi. Shuning uchun qoida faqat
     * `assigneeId` BERILMAGANDA qidiriladi.
     *
     * ⚠️ MUDDAT HAM SHUNDAY: panelda `dueAt` yozilgan bo'lsa,
     * qoidadagi SLA unga tegmaydi.
     */
    const auto = dto.assigneeId
      ? null
      : await this.rules.fieldsFor(dto.mahallaId, dto.categoryId, category.slaHours);

    const issue = await this.prisma.issue.create({
      data: {
        publicNo: await this.nextPublicNo(this.prisma),
        categoryId: dto.categoryId,
        source: IssueSource.manual,
        mahallaId: dto.mahallaId ?? null,
        title: dto.title.trim(),
        body: dto.body.trim(),
        priority: dto.priority,
        dueAt: dto.dueAt ? new Date(dto.dueAt) : (auto?.dueAt ?? null),
        /**
         * ⚠️ MUDDAT QAYERDAN KELGANI YOZILADI: panel "qo'lda
         * qo'yilganmi, qoidadanmi" degan savolga javobni shundan
         * oladi. Avval faqat sana turardi.
         */
        dueSource: dto.dueAt ? "manual" : auto ? "rule" : null,
        authorId: scope.userId,
        assigneeId: dto.assigneeId ?? auto?.assigneeId ?? null,
        sourceMeta: { channel: "panel" },
      },
      select: { id: true, publicNo: true, assigneeId: true },
    });

    if (issue.assigneeId && issue.assigneeId !== scope.userId) {
      void this.notify.notifyStaffAssigned(issue.id, scope.userId).catch(() => undefined);
    }

    return { id: issue.id, publicNo: issue.publicNo };
  }

  // ═══════════════════════════════════════════════════════════════
  //  O'QISH
  // ═══════════════════════════════════════════════════════════════

  private deriveChannel(
    source: IssueSource,
    sourceMeta: unknown,
  ): "signal" | "bot" | "mini-app" | "mobile" | "manual" {
    if (source === IssueSource.signal) return "signal";
    if (source === IssueSource.manual) return "manual";
    const meta =
      sourceMeta && typeof sourceMeta === "object" && !Array.isArray(sourceMeta)
        ? (sourceMeta as Record<string, unknown>)
        : null;
    const ch = typeof meta?.channel === "string" ? meta.channel.trim().toLowerCase() : "";
    if (ch === "bot") return "bot";
    if (ch === "mini-app") return "mini-app";
    return "mobile";
  }

  private buildWhere(
    scope: ScopeContext,
    query: Partial<ListIssuesQuery> = {},
  ): Prisma.IssueWhereInput {
    const and: Prisma.IssueWhereInput[] = [];
    const scopeClause = mahallaScopeWhere(scope, {
      includeUnassigned: isProvinceWide(scope),
    }) as Prisma.IssueWhereInput;
    if (Object.keys(scopeClause).length > 0) {
      and.push(scopeClause);
    }

    if (query.status === "active") {
      and.push({ status: { in: [IssueStatus.new, IssueStatus.in_progress] } });
    } else if (query.status) {
      and.push({ status: query.status });
    }
    if (query.priority) and.push({ priority: query.priority });
    const sourceOrChannel = query.channel ?? query.source;
    if (sourceOrChannel === "bot") {
      and.push({
        source: IssueSource.mobile,
        sourceMeta: { path: ["channel"], equals: "bot" },
      });
    } else if (sourceOrChannel === "mini-app") {
      and.push({
        source: IssueSource.mobile,
        sourceMeta: { path: ["channel"], equals: "mini-app" },
      });
    } else if (sourceOrChannel === "mobile_app") {
      and.push({
        source: IssueSource.mobile,
        NOT: {
          OR: [
            { sourceMeta: { path: ["channel"], equals: "bot" } },
            { sourceMeta: { path: ["channel"], equals: "mini-app" } },
          ],
        },
      });
    } else if (sourceOrChannel) {
      and.push({ source: sourceOrChannel as IssueSource });
    }
    if (query.categoryId) and.push({ categoryId: query.categoryId });

    if (query.mahallaId) {
      and.push({ mahallaId: query.mahallaId });
    } else if (query.districtId) {
      and.push({ mahalla: { districtId: query.districtId } });
    }

    if (query.assigneeId) and.push({ assigneeId: query.assigneeId });
    if (query.overdue) {
      and.push({ dueAt: { lt: new Date() }, status: { notIn: CLOSED_STATUSES } });
    }
    if (query.suspicious) and.push({ isSuspicious: true });
    if (query.duplicates === true) and.push({ duplicateOfId: { not: null } });
    if (query.duplicates === false) and.push({ duplicateOfId: null });
    if (query.rejectPending === true) {
      and.push({ rejectPending: true, status: { notIn: CLOSED_STATUSES } });
    }
    if (query.rejectPending === false) {
      and.push({ rejectPending: false });
    }

    if (query.from) {
      const fromDate = new Date(query.from);
      if (!Number.isNaN(fromDate.getTime())) {
        and.push({ createdAt: { gte: fromDate } });
      }
    }
    if (query.to) {
      const rawTo = /^\d{4}-\d{2}-\d{2}$/.test(query.to)
        ? `${query.to}T23:59:59.999Z`
        : query.to;
      const toDate = new Date(rawTo);
      if (!Number.isNaN(toDate.getTime())) {
        and.push({ createdAt: { lte: toDate } });
      }
    }

    const q = query.search?.trim();
    if (q) {
      and.push({
        OR: [
          { title: { contains: q, mode: "insensitive" } },
          { body: { contains: q, mode: "insensitive" } },
          { publicNo: { contains: q, mode: "insensitive" } },
        ],
      });
    }

    return and.length > 0 ? { AND: and } : {};
  }

  async list(scope: ScopeContext, query: ListIssuesQuery): Promise<Paginated<unknown>> {
    const where = this.buildWhere(scope, query);

    const [issues, total] = await Promise.all([
      this.prisma.issue.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: query.skip,
        take: query.limit,
        include: {
          category: { select: { id: true, name: true, color: true } },
          mahalla: {
            select: { id: true, name: true, district: { select: { id: true, name: true } } },
          },
          assignee: { select: { id: true, firstName: true, lastName: true } },
          author: { select: { id: true, firstName: true, lastName: true } },
          citizen: { select: { id: true, firstName: true, lastName: true } },
          rejectRequestedUser: { select: { id: true, firstName: true, lastName: true } },
          attachments: { select: { kind: true } },
          _count: { select: { comments: true, duplicates: true } },
        },
      }),
      this.prisma.issue.count({ where }),
    ]);

    const now = Date.now();

    const items = issues.map((issue) => ({
      id: issue.id,
      publicNo: issue.publicNo,
      title: issue.title,
      body: issue.body,
      status: issue.status,
      priority: issue.priority,
      source: issue.source,
      channel: this.deriveChannel(issue.source, issue.sourceMeta),
      category: issue.category,
      mahalla: issue.mahalla,
      assignee: issue.assignee,
      author: issue.author,
      citizen: issue.citizen
        ? {
            id: issue.citizen.id,
            name: [issue.citizen.firstName, issue.citizen.lastName].filter(Boolean).join(" "),
          }
        : null,
      dueAt: issue.dueAt,
      isOverdue:
        issue.dueAt !== null &&
        issue.dueAt.getTime() < now &&
        !CLOSED_STATUSES.includes(issue.status),
      commentCount: issue._count.comments,
      duplicateCount: issue._count.duplicates,
      attachmentCount: issue.attachments.length,
      photoCount: issue.attachments.filter((a) => a.kind === "photo").length,
      videoCount: issue.attachments.filter((a) => a.kind === "video").length,
      isDuplicate: issue.duplicateOfId !== null,
      duplicateOfId: issue.duplicateOfId,
      isSuspicious: issue.isSuspicious,
      suspicionReason: issue.suspicionReason,
      rejectPending: issue.rejectPending,
      rejectRequestReason: issue.rejectRequestReason,
      rejectRequestedAt: issue.rejectRequestedAt,
      rejectRequestedBy: issue.rejectRequestedUser,
      occurredAt: issue.occurredAt,
      sourceMeta: issue.sourceMeta,
      createdAt: issue.createdAt,
      resolvedAt: issue.reviewedAt,
    }));

    return paginate(items, total, query);
  }

  async findOne(id: string, scope: ScopeContext) {
    const issue = await this.prisma.issue.findUnique({
      where: { id },
      include: {
        category: { select: { id: true, name: true, color: true, icon: true } },
        mahalla: {
          select: {
            id: true,
            name: true,
            chairmanName: true,
            chairmanPhone: true,
            district: { select: { id: true, name: true } },
          },
        },
        assignee: { select: { id: true, firstName: true, lastName: true } },
        author: { select: { id: true, firstName: true, lastName: true } },
        citizen: {
          select: { id: true, firstName: true, lastName: true, username: true, phone: true, telegramId: true },
        },
        reviewer: { select: { id: true, firstName: true, lastName: true } },
        rejectRequestedUser: { select: { id: true, firstName: true, lastName: true } },
        rejectReviewedUser: { select: { id: true, firstName: true, lastName: true } },
        duplicates: {
          select: {
            id: true,
            publicNo: true,
            createdAt: true,
            citizen: { select: { id: true, firstName: true, lastName: true } },
          },
          orderBy: { createdAt: "asc" },
        },
        duplicateOf: { select: { id: true, publicNo: true, title: true } },
        attachments: {
          select: { id: true, kind: true, path: true, mimeType: true, size: true, originalName: true },
          orderBy: { createdAt: "asc" },
        },
        signal: {
          select: { id: true, kind: true, severity: true, senderName: true, sentAt: true, groupKey: true },
        },
        comments: {
          orderBy: { createdAt: "asc" },
          include: {
            user: { select: { id: true, firstName: true, lastName: true } },
            citizen: { select: { id: true, firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!issue) throw new NotFoundException("Muammo topilmadi");

    if (!canTouchDistrict(scope, issue.mahalla?.district?.id ?? null)) {
      throw new ForbiddenException("Bu muammo sizning hududingizga tegishli emas");
    }

    const effectiveGroupKey = issue.signalGroupKey ?? issue.signal?.groupKey ?? null;
    let siblingIssues: Array<{
      id: string;
      publicNo: string;
      status: IssueStatus;
      categoryName: string;
      organizationName: string;
      resolvedAt: Date | null;
      groupReplySentAt: Date | null;
    }> = [];
    let openSiblingSignals: Array<{
      id: string;
      status: SignalStatus;
      categoryName: string | null;
    }> = [];

    if (effectiveGroupKey) {
      const [sibIss, sibSigs] = await Promise.all([
        this.prisma.issue.findMany({
          where: { signalGroupKey: effectiveGroupKey },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            publicNo: true,
            status: true,
            reviewedAt: true,
            groupReplySentAt: true,
            category: { select: { name: true, orgName: true } },
          },
        }),
        this.prisma.groupSignal.findMany({
          where: {
            groupKey: effectiveGroupKey,
            status: { in: [SignalStatus.new, SignalStatus.dismiss_pending] },
          },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            status: true,
            category: { select: { name: true } },
          },
        }),
      ]);
      siblingIssues = sibIss.map((s) => ({
        id: s.id,
        publicNo: s.publicNo,
        status: s.status,
        categoryName: s.category.name,
        organizationName: s.category.orgName ?? s.category.name,
        resolvedAt: s.reviewedAt,
        groupReplySentAt: s.groupReplySentAt,
      }));
      openSiblingSignals = sibSigs.map((s) => ({
        id: s.id,
        status: s.status,
        categoryName: s.category?.name ?? null,
      }));
    }

    return {
      ...issue,
      channel: this.deriveChannel(issue.source, issue.sourceMeta),
      signalGroupKey: effectiveGroupKey,
      siblingIssues,
      openSiblingSignals,
    };
  }

  async getStats(scope: ScopeContext, query: Partial<ListIssuesQuery> = {}) {
    const where = this.buildWhere(scope, query);
    const {
      status: _status,
      rejectPending: _rejectPending,
      ...queryWithoutStatus
    } = query;
    const whereWithoutStatus = this.buildWhere(scope, queryWithoutStatus);

    const [byStatus, overdue, unmapped, rejectPending] = await Promise.all([
      this.prisma.issue.groupBy({
        by: ["status"],
        where: whereWithoutStatus,
        _count: { _all: true },
      }),
      this.prisma.issue.count({
        where: {
          AND: [whereWithoutStatus, { dueAt: { lt: new Date() }, status: { notIn: CLOSED_STATUSES } }],
        },
      }),
      this.prisma.issue.count({
        where: { AND: [whereWithoutStatus, { mahallaId: null }] },
      }),
      this.prisma.issue.count({
        where: {
          AND: [
            whereWithoutStatus,
            { rejectPending: true, status: { notIn: CLOSED_STATUSES } },
          ],
        },
      }),
    ]);

    const counts: Record<string, number> = {
      new: 0,
      in_progress: 0,
      resolved: 0,
      rejected: 0,
    };
    for (const row of byStatus) counts[row.status] = row._count._all;

    const total = counts.new! + counts.in_progress! + counts.resolved! + counts.rejected!;
    const open = counts.new! + counts.in_progress!;
    const denom = total - counts.rejected!;
    const resolveRate = denom > 0 ? Math.round((counts.resolved! / denom) * 1000) / 10 : 0;

    return {
      ...counts,
      total,
      open,
      overdue,
      resolved: counts.resolved!,
      rejected: counts.rejected!,
      resolveRate,
      unmapped,
      unassignedMahalla: unmapped,
      rejectPending,
    };
  }

  // ═══════════════════════════════════════════════════════════════
  //  O'ZGARTIRISH
  // ═══════════════════════════════════════════════════════════════

  /**
   * IJROCHI BELGILAYDI.
   *
   * ⚠️ BELGILASH HOLATNI `in_progress` GA SURADI. Sabab: "ijrochisi
   * bor, lekin hali yangi" holati panelda chalkashlik beradi — kimdir
   * ishlayaptimi yoki yo'qmi bilinmaydi. Yopilgan muammoga ijrochi
   * belgilash esa holatni ORQAGA qaytarmaydi (pastdagi shart).
   */
  async assign(id: string, dto: AssignIssueDto, scope: ScopeContext) {
    const issue = await this.loadForWrite(id, scope);

    if (dto.assigneeId) {
      const assignee = await this.prisma.user.findUnique({
        where: { id: dto.assigneeId },
        select: { id: true, isActive: true, isArchived: true },
      });
      if (!assignee) throw new NotFoundException("Xodim topilmadi");

      // ⚠️ ARXIVLANGAN XODIMGA TOPSHIRILMAYDI: u panelga kira olmaydi
      // va muammo jimgina hech kim ko'rmaydigan joyda qolib ketardi.
      if (assignee.isArchived || !assignee.isActive) {
        throw new BadRequestException("Bu xodim faol emas");
      }
    }

    const updated = await this.prisma.issue.update({
      where: { id },
      data: {
        assigneeId: dto.assigneeId ?? null,
        dueAt: dto.dueAt !== undefined ? (dto.dueAt ? new Date(dto.dueAt) : null) : undefined,
        // ⚠️ MUDDATNI ODAM O'ZGARTIRDI — manba ham shunga
        // yangilanadi, aks holda panel eski manbani ko'rsatib,
        // "yo'nalish SLA'si" deb yolg'on gapirardi.
        ...(dto.dueAt !== undefined ? { dueSource: dto.dueAt ? "manual" : null } : {}),
        ...(dto.assigneeId && issue.status === IssueStatus.new
          ? { status: IssueStatus.in_progress }
          : {}),
      },
      select: { id: true, assigneeId: true, status: true, dueAt: true },
    });

    if (
      updated.assigneeId &&
      updated.assigneeId !== issue.assigneeId &&
      updated.assigneeId !== scope.userId
    ) {
      void this.notify.notifyStaffAssigned(updated.id, scope.userId).catch(() => undefined);
    }

    return updated;
  }

  /** Hududni (MFY) qo'lda biriktirish va xohishga ko'ra ijrochini avtomatik belgilash. */

  async updateCategory(
    id: string,
    dto: UpdateIssueCategoryDto,
    scope: ScopeContext,
  ) {
    if (scope.role === "viewer") {
      throw new ForbiddenException(
        "Yo'nalishni faqat tuman operatori yoki admin o'zgartira oladi",
      );
    }

    const issue = await this.loadForWrite(id, scope);

    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException(
        "Yopilgan murojaatning yo'nalishini o'zgartirib bo'lmaydi",
      );
    }

    const nextCategory = await this.prisma.issueCategory.findUnique({
      where: { id: dto.categoryId },
      select: { id: true, name: true, isActive: true, slaHours: true },
    });
    if (!nextCategory || !nextCategory.isActive) {
      throw new BadRequestException("Tanlangan yo'nalish faol emas yoki topilmadi");
    }

    if (nextCategory.id === issue.categoryId) {
      return this.findOne(id, scope);
    }

    const shouldAutoAssign = dto.autoAssign !== false;
    const auto =
      shouldAutoAssign && issue.mahallaId
        ? await this.rules.fieldsFor(
            issue.mahallaId,
            nextCategory.id,
            nextCategory.slaHours,
          )
        : null;

    const nextAssigneeId = auto ? auto.assigneeId : issue.assigneeId;

    await this.prisma.$transaction(async (tx) => {
      await tx.issue.update({
        where: { id },
        data: {
          categoryId: nextCategory.id,
          ...(auto
            ? {
                assigneeId: auto.assigneeId,
                ...(issue.dueSource !== "manual"
                  ? { dueAt: auto.dueAt, dueSource: "rule" }
                  : {}),
              }
            : {}),
        },
      });

      await tx.issueComment.create({
        data: {
          issueId: id,
          userId: scope.userId,
          isPublic: false,
          body: `Yo'nalish o'zgartirildi: ${issue.category.name} → ${nextCategory.name}`,
        },
      });
    });

    this.logger.log(
      `[AUDIT] issue.change_category issueId=${id} from=${issue.categoryId} to=${nextCategory.id} assigneeId=${nextAssigneeId ?? "none"} actor=${scope.userId}`,
    );

    if (
      nextAssigneeId &&
      nextAssigneeId !== issue.assigneeId &&
      nextAssigneeId !== scope.userId
    ) {
      void this.notify.notifyStaffAssigned(id, scope.userId).catch(() => undefined);
    }

    return this.findOne(id, scope);
  }

  async updateTerritory(
    id: string,
    dto: UpdateIssueTerritoryDto,
    scope: ScopeContext,
  ) {
    const issue = await this.loadForWrite(id, scope);

    const mahalla = await this.prisma.mahalla.findUnique({
      where: { id: dto.mahallaId },
      select: { id: true, districtId: true },
    });
    if (!mahalla) throw new NotFoundException("Mahalla topilmadi");
    if (!isProvinceWide(scope) && !canTouchDistrict(scope, mahalla.districtId)) {
      throw new ForbiddenException("Bu hudud sizning qamrovingizda emas");
    }

    const shouldAutoAssign = dto.autoAssign ?? issue.assigneeId === null;
    const auto = shouldAutoAssign
      ? await this.rules.fieldsFor(mahalla.id, issue.categoryId, issue.category.slaHours)
      : null;

    await this.prisma.issue.update({
      where: { id },
      data: {
        mahallaId: mahalla.id,
        ...(auto
          ? {
              assigneeId: auto.assigneeId,
              ...(issue.dueAt === null ? { dueAt: auto.dueAt, dueSource: "rule" } : {}),
            }
          : {}),
      },
    });

    if (
      auto?.assigneeId &&
      auto.assigneeId !== issue.assigneeId &&
      auto.assigneeId !== scope.userId
    ) {
      void this.notify.notifyStaffAssigned(id, scope.userId).catch(() => undefined);
    }

    return this.findOne(id, scope);
  }

  /**
   * YOPADI – hal qilindi yoki rad etildi.
   *
   * ⚠️ `resolution` MAJBURIY: "hal qilindi" degan bo'sh yozuv
   * keyinchalik hech narsa bermaydi va aynan shu matn BOTDAGI
   * MUALLIFGA javob sifatida ketadi. Bo'sh qoldirilsa, odam
   * "muammongiz hal qilindi" degan mazmunsiz xabar olardi.
   *
   * ⚠️ QAYTA YOPILMAYDI: yopilgan muammo `reviewedBy`/`reviewedAt`
   * olgan va uni qayta yozish kim qachon qaror qilganini
   * yo'qotardi. Qayta ochish — ALOHIDA amal (`reopen`).
   */
  async resolve(id: string, dto: ResolveIssueDto, scope: ScopeContext) {
    const issue = await this.loadForWrite(id, scope);

    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException(
        "Bu muammo allaqachon yopilgan — qayta ochib, so'ng yoping",
      );
    }

    const resolutionText = dto.resolution.trim();

    if (dto.rejected) {
      if (resolutionText.length < 15) {
        throw new BadRequestException(
          "Rad etish sababi kamida 15 ta belgidan iborat bo'lishi kerak",
        );
      }

      if (scope.role === "viewer") {
        const now = new Date();
        await this.prisma.issue.update({
          where: { id },
          data: {
            rejectPending: true,
            rejectRequestReason: resolutionText,
            rejectRequestedBy: scope.userId,
            rejectRequestedAt: now,
            rejectReviewedBy: null,
            rejectReviewedAt: null,
            rejectReviewNote: null,
          },
        });

        await this.prisma.issueComment.create({
          data: {
            issueId: id,
            userId: scope.userId,
            body: `Rad etish so'rovi yuborildi (tuman operatori tasdig'ini kutmoqda): ${resolutionText}`,
            isPublic: false,
          },
        });

        this.logger.log(
          `[AUDIT] issue.reject_requested issueId=${id} publicNo=${issue.publicNo} actor=${scope.userId} role=${scope.role}`,
        );

        void this.notify
          .notifyDistrictOperatorsApproval({
            districtId: issue.mahalla?.districtId ?? scope.districtId,
            kind: "issue",
            requesterUserId: scope.userId,
            directionName: issue.category?.name ?? null,
            reason: resolutionText,
            itemLabel: `${issue.publicNo} — ${issue.title}`,
          })
          .catch(() => undefined);

        return {
          id: issue.id,
          publicNo: issue.publicNo,
          status: issue.status,
          title: issue.title,
          rejectPending: true,
        };
      }
    }

    const status = dto.rejected ? IssueStatus.rejected : IssueStatus.resolved;
    const now = new Date();

    const updated = await this.prisma.issue.update({
      where: { id },
      data: {
        status,
        resolution: resolutionText,
        reviewedBy: scope.userId,
        reviewedAt: now,
        rejectPending: false,
        ...(dto.rejected
          ? {
              rejectReviewedBy: scope.userId,
              rejectReviewedAt: now,
              rejectReviewNote: null,
            }
          : {}),
      },
      select: { id: true, publicNo: true, status: true, title: true },
    });

    if (dto.rejected) {
      this.logger.log(
        `[AUDIT] issue.rejected issueId=${id} publicNo=${updated.publicNo} actor=${scope.userId} role=${scope.role}`,
      );
    }

    if (!dto.rejected && issue.source === IssueSource.signal) {
      const meta =
        issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
          ? (issue.sourceMeta as Record<string, unknown>)
          : null;
      const groupChatId = typeof meta?.groupChatId === "string" ? meta.groupChatId : null;
      const messageId =
        typeof meta?.messageId === "string" || typeof meta?.messageId === "number"
          ? meta.messageId
          : null;
      const senderName = typeof meta?.senderName === "string" ? meta.senderName : "Fuqaro";
      let waitingForSiblings = false;
      let pendingCount = 0;
      const gKey = issue.signalGroupKey;
      if (gKey) {
        const [sibIssues, openSigs] = await Promise.all([
          this.prisma.issue.findMany({
            where: { signalGroupKey: gKey, status: { not: IssueStatus.rejected } },
            select: { id: true, status: true },
          }),
          this.prisma.groupSignal.count({
            where: { groupKey: gKey, status: { in: [SignalStatus.new, SignalStatus.dismiss_pending] } },
          }),
        ]);
        if (sibIssues.length > 1 || openSigs > 0) {
          const combinedRes = await this.maybeSendCombinedGroupReply(gKey, false);
          if (!combinedRes.sent && !combinedRes.alreadySent) {
            waitingForSiblings = true;
            pendingCount = combinedRes.pendingCount ?? 0;
          }
        } else if (groupChatId && messageId) {
          await this.notify.sendSignalGroupResolution({
            chatId: groupChatId,
            replyToMessageId: messageId,
            senderName,
            organizationName: issue.category.orgName ?? issue.category.name,
            resolution: resolutionText,
            botUsername: "e_murojaat_bot",
          });
          await this.prisma.issue.update({ where: { id }, data: { groupReplySentAt: new Date() } });
        }
      } else if (groupChatId && messageId) {
        await this.notify.sendSignalGroupResolution({
          chatId: groupChatId,
          replyToMessageId: messageId,
          senderName,
          organizationName: issue.category.orgName ?? issue.category.name,
          resolution: resolutionText,
          botUsername: "e_murojaat_bot",
        });
        await this.prisma.issue.update({ where: { id }, data: { groupReplySentAt: new Date() } });
      }
      if (waitingForSiblings) {
        (updated as Record<string, unknown>).waitingForSiblings = true;
        (updated as Record<string, unknown>).pendingCount = pendingCount;
      }
      if (issue.citizen?.telegramId) {
        await this.notify.sendResolution({
          chatId: issue.citizen.telegramId,
          publicNo: updated.publicNo,
          title: updated.title,
          resolution: resolutionText,
          rejected: false,
        });
      }
    } else {
      await this.notify.sendResolution({
        chatId: this.replyChatId(issue),
        publicNo: updated.publicNo,
        title: updated.title,
        resolution: resolutionText,
        rejected: Boolean(dto.rejected),
      });
    }

    if (!dto.rejected && issue.citizenId) {
      await this.prisma.citizen
        .update({
          where: { id: issue.citizenId },
          data: { points: { increment: POINTS.APPEAL_RESOLVED } },
        })
        .catch(() => undefined);
    }

    await this.closeDuplicates(id, dto, scope, updated.publicNo);

    if (dto.rejected && issue.source === IssueSource.signal && issue.signalGroupKey) {
      void this.maybeSendCombinedGroupReply(issue.signalGroupKey, false).catch(() => undefined);
    }

    return updated;
  }

  async maybeSendCombinedGroupReply(
    signalGroupKey: string,
    force = false,
  ): Promise<{ sent: boolean; alreadySent?: boolean; pendingCount?: number; count?: number }> {
    const [siblingIssues, openSiblingSignals] = await Promise.all([
      this.prisma.issue.findMany({
        where: { signalGroupKey, status: { not: IssueStatus.rejected } },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          status: true,
          resolution: true,
          sourceMeta: true,
          groupReplySentAt: true,
          category: { select: { name: true, orgName: true } },
        },
      }),
      this.prisma.groupSignal.count({
        where: {
          groupKey: signalGroupKey,
          status: { in: [SignalStatus.new, SignalStatus.dismiss_pending] },
        },
      }),
    ]);

    const resolvedSiblings = siblingIssues.filter((s) => s.status === IssueStatus.resolved);
    if (!force) {
      const pendingIssues = siblingIssues.filter((s) => s.status !== IssueStatus.resolved).length;
      const pendingTotal = pendingIssues + openSiblingSignals;
      if (resolvedSiblings.length === 0 || pendingTotal > 0) {
        return { sent: false, pendingCount: pendingTotal };
      }
    } else if (resolvedSiblings.length === 0) {
      throw new BadRequestException("Guruhga yuborish uchun kamida bitta hal qilingan murojaat bo'lishi kerak");
    }

    const now = new Date();
    const claimed = await this.prisma.issue.updateMany({
      where: {
        signalGroupKey,
        groupReplySentAt: null,
        ...(force ? { status: IssueStatus.resolved } : { status: { not: IssueStatus.rejected } }),
      },
      data: { groupReplySentAt: now },
    });
    if (claimed.count === 0) return { sent: false, alreadySent: true };

    const firstMeta = resolvedSiblings.find((s) => s.sourceMeta && typeof s.sourceMeta === "object")?.sourceMeta as Record<string, unknown> | undefined;
    const chatId = typeof firstMeta?.groupChatId === "string" ? firstMeta.groupChatId : null;
    const msgId = typeof firstMeta?.messageId === "string" || typeof firstMeta?.messageId === "number" ? firstMeta.messageId : null;
    const senderName = typeof firstMeta?.senderName === "string" ? firstMeta.senderName : "Fuqaro";

    if (chatId && msgId) {
      await this.notify.sendCombinedSignalGroupResolution({
        chatId,
        replyToMessageId: msgId,
        senderName,
        entries: resolvedSiblings.map((s) => ({
          organizationName: s.category.orgName ?? s.category.name,
          resolution: s.resolution?.trim() || "Murojaat hal qilindi",
        })),
        botUsername: "e_murojaat_bot",
      });
    }
    return { sent: true, count: resolvedSiblings.length };
  }

  async sendGroupReply(id: string, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Faqat tuman operatori yoki ma'mur guruhga javob yubora oladi");
    }
    const issue = await this.loadForWrite(id, scope);
    if (issue.source !== IssueSource.signal) {
      throw new BadRequestException("Bu murojaat Telegram guruh signalidan yaratilmagan");
    }
    if (issue.groupReplySentAt) {
      throw new ConflictException("Guruhga javob allaqachon yuborilgan");
    }
    if (issue.signalGroupKey) {
      const res = await this.maybeSendCombinedGroupReply(issue.signalGroupKey, true);
      if (res.alreadySent) {
        throw new ConflictException("Guruhga javob allaqachon yuborilgan");
      }
      this.logger.log(`[AUDIT] issue.group_reply_forced issueId=${id} actor=${scope.userId} count=${res.count ?? 1}`);
      return { sent: true, count: res.count ?? 1 };
    }
    if (issue.status !== IssueStatus.resolved) {
      throw new BadRequestException("Guruhga javob yuborish uchun murojaat avval hal qilinishi kerak");
    }
    const meta = issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
      ? (issue.sourceMeta as Record<string, unknown>)
      : null;
    const groupChatId = typeof meta?.groupChatId === "string" ? meta.groupChatId : null;
    const messageId = typeof meta?.messageId === "string" || typeof meta?.messageId === "number" ? meta.messageId : null;
    const senderName = typeof meta?.senderName === "string" ? meta.senderName : "Fuqaro";
    if (!groupChatId || !messageId) {
      throw new BadRequestException("Guruh xabari ma'lumotlari topilmadi");
    }
    await this.notify.sendSignalGroupResolution({
      chatId: groupChatId,
      replyToMessageId: messageId,
      senderName,
      organizationName: issue.category.orgName ?? issue.category.name,
      resolution: issue.resolution?.trim() || "Murojaat hal qilindi",
      botUsername: "e_murojaat_bot",
    });
    await this.prisma.issue.update({ where: { id }, data: { groupReplySentAt: new Date() } });
    this.logger.log(`[AUDIT] issue.group_reply_forced issueId=${id} actor=${scope.userId} count=1`);
    return { sent: true, count: 1 };
  }

  async approveReject(id: string, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Faqat tuman operatori yoki ma'mur tasdiqlay oladi");
    }

    const issue = await this.loadForWrite(id, scope);

    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException("Bu muammo allaqachon yopilgan");
    }
    if (!issue.rejectPending) {
      throw new BadRequestException("Bu murojaatda kutilayotgan rad etish so'rovi yo'q");
    }

    const reason = issue.rejectRequestReason?.trim() || "Rad etildi";
    const now = new Date();

    const updated = await this.prisma.issue.update({
      where: { id },
      data: {
        status: IssueStatus.rejected,
        resolution: reason,
        reviewedBy: scope.userId,
        reviewedAt: now,
        rejectPending: false,
        rejectReviewedBy: scope.userId,
        rejectReviewedAt: now,
        rejectReviewNote: null,
      },
      select: { id: true, publicNo: true, status: true, title: true },
    });

    await this.prisma.issueComment.create({
      data: {
        issueId: id,
        userId: scope.userId,
        body: `Rad etish so'rovi tasdiqlandi. Sabab: ${reason}`,
        isPublic: false,
      },
    });

    // replyChatId() returns null for signal-source issues -> never sends group reply
    await this.notify.sendResolution({
      chatId: this.replyChatId(issue),
      publicNo: updated.publicNo,
      title: updated.title,
      resolution: reason,
      rejected: true,
    });

    if (issue.source === IssueSource.signal && issue.signalGroupKey) {
      void this.maybeSendCombinedGroupReply(issue.signalGroupKey, false).catch(() => undefined);
    }

    await this.closeDuplicates(
      id,
      { resolution: reason, rejected: true },
      scope,
      updated.publicNo,
    );

    this.logger.log(
      `[AUDIT] issue.reject_approved issueId=${id} publicNo=${updated.publicNo} actor=${scope.userId} requestedBy=${issue.rejectRequestedBy ?? "none"}`,
    );

    return updated;
  }

  async returnReject(id: string, note: string, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Faqat tuman operatori yoki ma'mur qaytara oladi");
    }

    const cleanNote = note.trim();
    if (cleanNote.length < 5) {
      throw new BadRequestException("Izoh kamida 5 ta belgidan iborat bo'lishi kerak");
    }

    const issue = await this.loadForWrite(id, scope);

    if (!issue.rejectPending) {
      throw new BadRequestException("Bu murojaatda kutilayotgan rad etish so'rovi yo'q");
    }

    await this.prisma.issue.update({
      where: { id },
      data: {
        rejectPending: false,
        rejectReviewedBy: scope.userId,
        rejectReviewedAt: new Date(),
        rejectReviewNote: cleanNote,
      },
    });

    await this.prisma.issueComment.create({
      data: {
        issueId: id,
        userId: scope.userId,
        body: `Rad etish so'rovi qaytarildi: ${cleanNote}`,
        isPublic: false,
      },
    });

    this.logger.log(
      `[AUDIT] issue.reject_returned issueId=${id} publicNo=${issue.publicNo} actor=${scope.userId} requestedBy=${issue.rejectRequestedBy ?? "none"}`,
    );

    void this.notify
      .notifyStaffReturned({
        requesterUserId: issue.rejectRequestedBy,
        kind: "issue",
        label: `${issue.publicNo} — ${issue.title}`,
        note: cleanNote,
        linkPath: `/issues/${encodeURIComponent(issue.id)}`,
      })
      .catch(() => undefined);

    return {
      id: issue.id,
      publicNo: issue.publicNo,
      status: issue.status,
      rejectPending: false,
    };
  }

  /**
   * ASOSIY MUROJAAT BILAN BIRGA TAKRORIYLARINI YOPADI.
   *
   * ⚠️ XATO YUTILADI: asosiy murojaat ALLAQACHON yopilgan va
   * takroriylar bilan bog'liq muammo uni qaytarib ochmasligi kerak.
   *
   * ⚠️ KETMA-KET XABAR (`issue-notify` bilan ayni sabab): Telegram
   * 429 bermasligi uchun.
   */
  private async closeDuplicates(
    parentId: string,
    dto: ResolveIssueDto,
    scope: ScopeContext,
    parentPublicNo: string,
  ): Promise<void> {
    try {
      const duplicates = await this.prisma.issue.findMany({
        /**
         * ⚠️ SHUBHALI MUROJAAT BIRGA YOPILMAYDI — IKKINCHI
         * QALQON. Triaj uni takroriy deb ulamaydi
         * (`appeal-triage.service.ts`), lekin xodim uni QO'LDA
         * ulagan bo'lishi mumkin. Shundayam avtomatik yopmaslik
         * kerak: mazmunsiz matnli murojaat egasiga BEGONA javob
         * ketardi.
         */
        where: {
          duplicateOfId: parentId,
          status: { notIn: CLOSED_STATUSES },
          isSuspicious: false,
        },
        select: {
          id: true,
          publicNo: true,
          title: true,
          source: true,
          citizenId: true,
          authorChatId: true,
          citizen: { select: { telegramId: true } },
        },
      });

      if (duplicates.length === 0) return;

      const status = dto.rejected ? IssueStatus.rejected : IssueStatus.resolved;
      const resolution = dto.resolution.trim();

      await this.prisma.issue.updateMany({
        where: { id: { in: duplicates.map((item) => item.id) } },
        data: {
          status,
          resolution,
          reviewedBy: scope.userId,
          reviewedAt: new Date(),
        },
      });

      for (const duplicate of duplicates) {
        await this.notify.sendResolution({
          chatId: this.replyChatId(duplicate),
          publicNo: duplicate.publicNo,
          title: duplicate.title,
          resolution,
          rejected: Boolean(dto.rejected),
        });

        if (!dto.rejected && duplicate.citizenId) {
          await this.prisma.citizen
            .update({
              where: { id: duplicate.citizenId },
              data: { points: { increment: POINTS.APPEAL_RESOLVED } },
            })
            .catch(() => undefined);
        }
      }

      this.logger.log(
        `${parentPublicNo}: ${duplicates.length} ta takroriy murojaat birga yopildi`,
      );
    } catch (error) {
      this.logger.warn(
        `Takroriy murojaatlar yopilmadi (${parentId}): ${(error as Error).message}`,
      );
    }
  }

  /**
   * QAYTA OCHADI.
   *
   * ⚠️ `resolution` TOZALANADI: eski javob yangi holatga to'g'ri
   * kelmaydi va u panelda "hal qilindi: ..." bo'lib turib, muammo
   * esa ochiq bo'lardi. Tarix auditda va izohlarda qoladi.
   */
  async reopen(id: string, scope: ScopeContext) {
    const issue = await this.loadForWrite(id, scope);

    if (!CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException("Bu muammo ochiq");
    }

    const updated = await this.prisma.issue.update({
      where: { id },
      data: {
        status: issue.assigneeId ? IssueStatus.in_progress : IssueStatus.new,
        resolution: null,
        reviewedBy: null,
        reviewedAt: null,
      },
      select: { id: true, status: true },
    });

    return updated;
  }

  /**
   * IZOH QO'SHADI.
   *
   * ⚠️ APPEND-ONLY: izoh tahrirlanmaydi ham, o'chirilmaydi ham. Bu
   * muammo bo'yicha QAROR TARIXI va uni qayta yozish mumkin emas.
   * Xato yozilsa — yangi izoh qo'shiladi.
   */
  async addComment(id: string, dto: AddCommentDto, scope: ScopeContext) {
    const issue = await this.loadForWrite(id, scope);

    const comment = await this.prisma.issueComment.create({
      data: {
        issueId: id,
        userId: scope.userId,
        body: dto.body.trim(),
        isPublic: dto.isPublic ?? false,
      },
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
    });

    // ⚠️ FAQAT `isPublic` IZOH TASHQARIGA KETADI. Standart `false`:
    // ichki muhokama ("bu odam har kuni yozadi") muallifga ketib
    // qolmasligi kerak. Manzil `replyChatId` dan (bot yoki mobil).
    const replyChat = this.replyChatId(issue);
    if (comment.isPublic && replyChat) {
      await this.notify.sendComment({
        chatId: replyChat,
        publicNo: issue.publicNo,
        body: comment.body,
      });
    }

    return comment;
  }

  // ───────────────────────────────────────────────────────────────

  /** Yozishdan oldin yuklaydi va qamrovni tekshiradi. */
  private async loadForWrite(id: string, scope: ScopeContext) {
    const issue = await this.prisma.issue.findUnique({
      where: { id },
      select: {
        id: true,
        publicNo: true,
        title: true,
        status: true,
        rejectPending: true,
        rejectRequestReason: true,
        rejectRequestedBy: true,
        source: true,
        sourceMeta: true,
        signalGroupKey: true,
        groupReplySentAt: true,
        resolution: true,
        categoryId: true,
        dueAt: true,
        dueSource: true,
        assigneeId: true,
        mahallaId: true,
        authorChatId: true,
        citizenId: true,
        category: { select: { name: true, orgName: true, slaHours: true } },
        // ⚠️ MOBIL MUROJAATDA `authorChatId` NULL: javob fuqaroning
        // SHAXSIY chatiga (`citizen.telegramId`) boradi. Manzilni bir
        // joydan o'qiymiz — `replyChatId` ikkisidan mavjudini tanlaydi.
        citizen: { select: { telegramId: true } },
        mahalla: { select: { districtId: true } },
      },
    });
    if (!issue) throw new NotFoundException("Muammo topilmadi");

    this.assertScope(scope, issue.mahalla?.districtId ?? null, issue.mahallaId);

    return issue;
  }

  /**
   * JAVOB QAYSI CHATGA KETADI.
   *
   * ⚠️ `authorChatId` (bot) YOKI `citizen.telegramId` (mini-ilova) —
   * IKKISI HECH QACHON BIRGA to'lmaydi. Signaldan kelganda ikkisi ham
   * null: javob MFY guruhiga ketmaydi (bot kuzatuvchi).
   *
   * ⚠️ MOBIL ILOVADAN (Google) KELGAN MUROJAATDA IKKISI HAM `null`
   * va bu XATO EMAS: o'sha fuqaroning Telegram hisobi yo'q, javobni
   * u ilovaning O'ZIDA ko'radi ("Mening murojaatlarim"). Telegram
   * xabari — qo'shimcha qulaylik, yagona yetkazish yo'li emas.
   */
  private replyChatId(issue: {
    source?: IssueSource;
    authorChatId: string | null;
    citizen: { telegramId: string | null } | null;
  }): string | null {
    if (issue.source === IssueSource.signal) return null;
    return issue.authorChatId ?? issue.citizen?.telegramId ?? null;
  }

  /**
   * ⚠️ RO'YXAT FILTRI YETARLI EMAS: `PATCH /issues/:id/...` id bilan
   * keladi va ro'yxatdan O'TMAYDI. Filtr va bu tekshiruv — IKKI
   * alohida himoya va ikkalasi ham kerak.
   */
  private assertScope(
    scope: ScopeContext,
    districtId: string | null,
    mahallaId: string | null,
  ): void {
    if (isProvinceWide(scope)) return;

    // ⚠️ HUDUDI QO'YILMAGAN MUAMMO (botdan kelgani) — faqat VILOYAT
    // darajasida ko'rinadi: u qaysi tumanga tegishli ekani ma'lum
    // emas va "menikidir" deb qabul qilish boshqa tumanning ishiga
    // aralashish bo'lardi.
    if (mahallaId === null) {
      throw new ForbiddenException(
        "Hududi belgilanmagan murojaat — viloyat darajasida ko'riladi",
      );
    }

    if (!canTouchDistrict(scope, districtId)) {
      throw new ForbiddenException("Bu murojaat sizning qamrovingizda emas");
    }
  }

  /**
   * KEYINGI RAQAM ("MFY-000123").
   *
   * ⚠️ TESHIKSIZ EMAS va bo'lishi SHART EMAS. Teshiksizlikni
   * kafolatlash har yaratishda jadvalni lock qilishni talab qilardi
   * (yoki alohida sekvens jadvali + tranzaksiya), bu esa parallel
   * yaratishni ketma-ketga aylantirardi. Muhimi — TAKRORLANMASLIK va
   * uni `@unique` kafolatlaydi.
   *
   * ⚠️ `count` EMAS, `MAX` ishlatiladi: muammo o'chirilmaydi, lekin
   * `count` baribir xato yo'l — bir marta o'chirilsa raqamlar
   * takrorlanib ketardi.
   */
  async nextPublicNo(client: TxClient | PrismaService): Promise<string> {
    const rows = await client.$queryRaw<Array<{ val: bigint | number | string }>>`
      SELECT nextval('issue_public_no_seq') AS val
    `;
    const next = Number(rows[0]?.val ?? 1);
    return `MFY-${String(next).padStart(6, "0")}`;
  }
}
