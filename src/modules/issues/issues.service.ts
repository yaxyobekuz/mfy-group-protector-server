import { randomUUID } from "node:crypto";
import { reviewReply as reviewPrivateReply } from "./review";
import { reportSelect, tally } from "../signals/incident";
import { isRubberStampReply, normalizeForRepeatCheck, reviewGroupReply } from "./group-reply";
import { invalidateAiLessonsCache, loadAiLessonsBlock } from "./ai-lessons.util";
import { coachExecutorReply } from "./reply-coach";
import { hasSensitivePattern, polishPublicComment } from "./reply-polish";
import {
  checkSharedWhitelist,
  isFileSharedWhitelisted,
  registerSharedWhitelist,
  textFingerprint,
} from "./shared-reply.util";
import { env } from "../../config/env.config";
import { MAX_FILE_SIZE } from "../uploads/uploads.constants";
import { UploadsService } from "../uploads/uploads.service";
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
  IssuePriority,
  IssueSource,
  IssueStatus, SignalStatus,
  Prisma,
} from "@prisma/client";
import { AssignmentRulesService } from "./assignment-rules.service";
import { IssueNotifyService } from "./issue-notify.service";
import type {
  AddCommentDto,
  ApproveAiReturnedDto,
  AssignIssueDto,
  CitizenVerifyDto,
  CoachReplyDto,
  ConfirmAiReturnDto,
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
    private readonly uploads: UploadsService,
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
      authorId?: string | null;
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
    const auto = await this.rules.fieldsFor(input.mahallaId, input.categoryId, category.slaHours);

    return tx.issue.create({
      data: {
        publicNo: await this.nextPublicNo(tx),
        categoryId: input.categoryId,
        source: IssueSource.signal,
        mahallaId: input.mahallaId,
        title: input.title,
        body: input.body,
        priority: input.priority,
        ...(input.authorId ? { authorId: input.authorId } : {}),
        ...(input.citizenId ? { citizenId: input.citizenId } : {}),
        ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
        ...(input.signalGroupKey ? { signalGroupKey: input.signalGroupKey } : {}),
        sourceMeta: input.sourceMeta,
        ...(auto ? { assigneeId: auto.assigneeId, dueAt: auto.dueAt, dueSource: "rule" } : {}),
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

  private buildWhere(scope: ScopeContext, query: Partial<ListIssuesQuery> = {}): Prisma.IssueWhereInput {
    const and: Prisma.IssueWhereInput[] = [];
    if (scope.viewCategoryId) and.push({ categoryId: scope.viewCategoryId });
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
    if (query.replyPending) and.push({ replyDraft: { not: null }, status: { notIn: CLOSED_STATUSES } });
    if (query.rejectPending === true) {
      and.push({ rejectPending: true, status: { notIn: CLOSED_STATUSES } });
    }
    if (query.rejectPending === false) {
      and.push({ rejectPending: false });
    }
    if (query.aiReturned === true) {
      and.push({
        aiReturnedDraft: { not: null },
        replyDraft: null,
        status: { notIn: CLOSED_STATUSES },
      });
    }

    if (query.from) {
      const fromDate = new Date(query.from);
      if (!Number.isNaN(fromDate.getTime())) {
        and.push({ createdAt: { gte: fromDate } });
      }
    }
    if (query.to) {
      const rawTo = /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? `${query.to}T23:59:59.999Z` : query.to;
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
          { signal: { reports: { some: { text: { contains: q, mode: "insensitive" } } } } },
          { publicNo: { contains: q, mode: "insensitive" } },
        ],
      });
    }

    return and.length > 0 ? { AND: and } : {};
  }

  async list(scope: ScopeContext, query: ListIssuesQuery): Promise<Paginated<unknown>> {
    const where = this.buildWhere(scope, query);
    const richQueue = Boolean(query.replyPending || query.aiReturned || query.rejectPending);

    const [issues, total] = await Promise.all([
      this.prisma.issue.findMany({
        where,
        orderBy: query.aiReturned ? { aiReturnedAt: "desc" } : { createdAt: "desc" },
        skip: query.skip,
        take: query.limit,
        include: {
          category: { select: { id: true, name: true, color: true } },
          mahalla: {
            select: { id: true, name: true, district: { select: { id: true, name: true } } },
          },
          assignee: { select: { id: true, firstName: true, lastName: true } },
          author: { select: { id: true, firstName: true, lastName: true } },
          citizen: { select: { id: true, firstName: true, lastName: true, phone: true, username: true } },
          rejectRequestedUser: { select: { id: true, firstName: true, lastName: true } },
          attachments: richQueue
            ? {
                select: {
                  id: true,
                  kind: true,
                  path: true,
                  originalName: true,
                  purpose: true,
                },
                orderBy: { createdAt: "asc" },
              }
            : { select: { kind: true } },
          signal:{select:{id:true,reports:{select:reportSelect,orderBy:{sentAt:"asc"}}}},
          _count: { select: { comments: true, duplicates: true } },
        },
      }),
      this.prisma.issue.count({ where }),
    ]);

    const requesterIds = richQueue
      ? Array.from(
          new Set(
            issues
              .flatMap((i) => [i.replyRequester, i.aiReturnedByUserId])
              .filter((v): v is string => Boolean(v)),
          ),
        )
      : [];
    const requesterMap = new Map<string, string>();
    if (requesterIds.length > 0) {
      const reqUsers = await this.prisma.user.findMany({
        where: { id: { in: requesterIds } },
        select: { id: true, firstName: true, lastName: true },
      });
      for (const u of reqUsers) {
        requesterMap.set(u.id, [u.firstName, u.lastName].filter(Boolean).join(" "));
      }
    }

    const now = Date.now();

    const items = issues.map((issue) => ({
      id: issue.id,
      signalId:issue.signal?.id, mass:issue.signal?tally(issue.signal.reports):null,
      operatorTask:issue.operatorTask,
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
            phone: issue.citizen.phone ?? null,
            username: issue.citizen.username ?? null,
          }
        : null,
      dueAt: issue.dueAt,
      isOverdue:
        issue.dueAt !== null && issue.dueAt.getTime() < now && !CLOSED_STATUSES.includes(issue.status),
      commentCount: issue._count.comments,
      duplicateCount: issue._count.duplicates,
      attachmentCount: issue.attachments.length,
      photoCount: issue.attachments.filter((a) => a.kind === "photo").length,
      videoCount: issue.attachments.filter((a) => a.kind === "video").length,
      ...(richQueue ? { attachments: issue.attachments } : {}),
      isDuplicate: issue.duplicateOfId !== null,
      duplicateOfId: scope.viewCategoryId ? null : issue.duplicateOfId,
      isSuspicious: issue.isSuspicious,
      suspicionReason: issue.suspicionReason,
      replyDraft: issue.replyDraft,
      replyReviewReason: issue.replyReviewReason,
      replyRequesterName: issue.replyRequester ? (requesterMap.get(issue.replyRequester) ?? null) : null,
      aiReturnedDraft: issue.aiReturnedDraft,
      aiReturnReason: issue.aiReturnReason,
      aiReturnCount: issue.aiReturnCount,
      aiReturnedAt: issue.aiReturnedAt,
      aiReturnedByName: issue.aiReturnedByUserId
        ? (requesterMap.get(issue.aiReturnedByUserId) ?? null)
        : null,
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

  private inboxFilter(scope: ScopeContext): Prisma.IssueCommentWhereInput {
    if (scope.scopeKind !== "district" || !scope.districtId || !["operator", "viewer"].includes(scope.role))
      throw new ForbiddenException("Faqat hudud operatori va mas’ul uchun");
    return {
      replyToId: { not: null },
      issue: {
        mahalla: { districtId: scope.districtId },
        ...(scope.role === "viewer" ? { assigneeId: scope.userId } : {}),
      },
    };
  }

  async inbox(scope: ScopeContext, query: import("../../common/dto/pagination.dto").PaginationQuery) {
    const where = this.inboxFilter(scope);
    const [rows, total, unread] = await Promise.all([
      this.prisma.issueComment.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: query.skip,
        take: query.limit,
        select: {
          id: true,
          delivery: true,
          readBy: true,
          body: true,
          createdAt: true,
          issue: {
            select: {
              id: true,
              title: true,
              publicNo: true,
              category: { select: { name: true } },
              mahalla: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.issueComment.count({ where }),
      this.prisma.issueComment.count({ where: { ...where, NOT: { readBy: { has: scope.userId } } } }),
    ]);
    return {
      ...paginate(
        rows.map(({ readBy, ...row }) => ({ ...row, read: readBy.includes(scope.userId) })),
        total,
        query,
      ),
      unread,
    };
  }

  async readReply(scope: ScopeContext, id: string) {
    await this.prisma.issueComment.updateMany({
      where: {
        ...this.inboxFilter(scope),
        id,
        NOT: { readBy: { has: scope.userId } },
      },
      data: { readBy: { push: scope.userId } },
    });
    return { id };
  }

  async findOne(id: string, scope: ScopeContext) {
    const issue = await this.prisma.issue.findUnique({
      where: { id, categoryId: scope.viewCategoryId ?? undefined },
      include: {
        category: {
          select: {
            id: true,
            name: true,
            color: true,
            icon: true,
            requireResolutionPhoto: true,
            resolutionProofMode: true,
          },
        },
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
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true,
            phone: true,
            telegramId: true,
          },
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
          select: {
            id: true,
            kind: true,
            path: true,
            mimeType: true,
            size: true,
            originalName: true,
            purpose: true,
            uploadedById: true,
          },
          orderBy: { createdAt: "asc" },
        },
        signal: {
          select: { id: true, kind: true, severity: true, senderName: true, sentAt: true, groupKey: true,
            reports:{select:reportSelect,orderBy:{sentAt:"asc"}} },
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

    if (effectiveGroupKey && !scope.viewCategoryId) {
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
      signal:issue.signal ? {...issue.signal,reports:undefined}:null,
      mass:issue.signal?tally(issue.signal.reports):null,
      operatorToken:
        issue.operatorTask === "recheck" && (scope.role === "admin" || scope.role === "owner")
          ? issue.operatorToken
          : issue.operatorTask === "transfer" &&
              scope.role === "operator" &&
              scope.scopeKind === "district" &&
              scope.districtId === issue.mahalla?.district?.id
            ? issue.operatorToken
            : undefined,
      comments: issue.comments
        .filter(
          (c) =>
            !c.replyToId ||
            scope.role === "admin" ||
            scope.role === "owner" ||
            (scope.scopeKind === "district" &&
              (scope.role === "operator" || issue.assigneeId === scope.userId)),
        )
        .map(({ incomingKey, readBy, ...c }) => c),
      ...(scope.viewCategoryId ? { duplicates: [], duplicateOf: null, duplicateOfId: null } : {}),
      channel: this.deriveChannel(issue.source, issue.sourceMeta),
      proofRequirement: this.evaluateStaticProofRequirement({
        priority: issue.priority,
        citizenVerifyStatus: issue.citizenVerifyStatus,
        operatorTask: issue.operatorTask,
        category: issue.category,
        attachments: issue.attachments,
        hasPriorDispute: issue.comments.some((c) =>
          /Admin qayta ochdi|Fuqaro muammo hal bo‘lmaganini bildirdi/i.test(c.body),
        ),
      }),
      signalGroupKey: effectiveGroupKey,
      siblingIssues,
      openSiblingSignals,
    };
  }

  async getStats(scope: ScopeContext, query: Partial<ListIssuesQuery> = {}) {
    const where = this.buildWhere(scope, query);
    const { status: _status, rejectPending: _rejectPending, ...queryWithoutStatus } = query;
    const whereWithoutStatus = this.buildWhere(scope, queryWithoutStatus);

    const deadlineNow = new Date();
    const [byStatus, overdue, unmapped, rejectPending, dueSoon, replyPending, aiReturned] = await Promise.all([
      this.prisma.issue.groupBy({
        by: ["status"],
        where: whereWithoutStatus,
        _count: { _all: true },
      }),
      this.prisma.issue.count({
        where: {
          AND: [whereWithoutStatus, { dueAt: { lt: deadlineNow }, status: { notIn: CLOSED_STATUSES } }],
        },
      }),
      this.prisma.issue.count({
        where: { AND: [whereWithoutStatus, { mahallaId: null }] },
      }),
      this.prisma.issue.count({
        where: {
          AND: [whereWithoutStatus, { rejectPending: true, status: { notIn: CLOSED_STATUSES } }],
        },
      }),
      this.prisma.issue.count({
        where: {
          AND: [
            whereWithoutStatus,
            {
              status: { notIn: CLOSED_STATUSES },
              dueAt: { gte: deadlineNow, lt: new Date(deadlineNow.getTime() + 86400000) },
            },
          ],
        },
      }),
      this.prisma.issue.count({
        where: {
          AND: [whereWithoutStatus, { status: { notIn: CLOSED_STATUSES }, replyDraft: { not: null } }],
        },
      }),
      this.prisma.issue.count({
        where: {
          AND: [
            whereWithoutStatus,
            {
              status: { notIn: CLOSED_STATUSES },
              replyDraft: null,
              aiReturnedDraft: { not: null },
            },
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
      dueSoon,
      replyPending,
      aiReturned,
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
      where: { id,operatorTask:null },
      data: {
        assigneeId: dto.assigneeId ?? null,
        dueAt: dto.dueAt !== undefined ? (dto.dueAt ? new Date(dto.dueAt) : null) : undefined,
        // ⚠️ MUDDATNI ODAM O'ZGARTIRDI — manba ham shunga
        // yangilanadi, aks holda panel eski manbani ko'rsatib,
        // "yo'nalish SLA'si" deb yolg'on gapirardi.
        ...(dto.dueAt !== undefined ? { dueSource: dto.dueAt ? "manual" : null } : {}),
        ...(dto.assigneeId && issue.status === IssueStatus.new ? { status: IssueStatus.in_progress } : {}),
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

  async distribute(id: string, categoryIds: string[], scope: ScopeContext) {
    if (scope.role === "viewer") throw new ForbiddenException();
    const items = await this.prisma.$transaction(async (tx) => {
      const source = await tx.issue.findUnique({
        where: { id },
        include: {
          mahalla: { select: { districtId: true } },
          signal: true,
          attachments: { select: { kind: true, path: true, mimeType: true, size: true, originalName: true } },
        },
      });
      if (!source) throw new NotFoundException();
      const districtId = source.mahalla?.districtId;
      if (
        !districtId ||
        !canTouchDistrict(scope, districtId) ||
        (scope.role === "operator" && scope.districtId !== districtId)
      )
        throw new ForbiddenException();
      if (CLOSED_STATUSES.includes(source.status) || source.rejectPending || source.replyDraft || source.operatorTask)
        throw new ConflictException("Faqat faol murojaatni yuborish mumkin");
      const key = source.signalGroupKey ?? source.signal?.groupKey ?? "issue:" + source.id;
      await tx.$queryRaw`SELECT id FROM issues WHERE id=${id} OR signal_group_key=${key} ORDER BY id FOR UPDATE`;
      const active = await tx.issue.findUnique({ where: { id, updatedAt: source.updatedAt } });
      if (
        !active ||
        categoryIds.includes(source.categoryId) ||
        (await tx.issue.count({ where: { signalGroupKey: key, categoryId: { in: categoryIds } } })) ||
        (await tx.groupSignal.count({ where: { groupKey: key, categoryId: { in: categoryIds } } }))
      )
        throw new ConflictException("Murojaat yangilangan yoki bu yo‘nalishga yuborilgan");
      const rules = await tx.districtAssignee.findMany({
        where: {
          districtId,
          categoryId: { in: categoryIds },
          isActive: true,
          category: { isActive: true },
          user: { isActive: true, isArchived: false, districtId, scopeKind: "district" },
        },
        include: { category: true },
      });
      if (rules.length !== categoryIds.length)
        throw new BadRequestException("Tumanda barcha yo‘nalishlarga faol mas’ul biriktirilishi kerak");
      if (!source.signalGroupKey) await tx.issue.update({ where: { id }, data: { signalGroupKey: key } });
      if (source.signal && !source.signal.groupKey)
        await tx.groupSignal.update({ where: { id: source.signal.id }, data: { groupKey: key } });
      const created = [];
      for (const rule of rules) {
        const s = source.signal;
        const record = await tx.issue.create({
          data: {
            publicNo: await this.nextPublicNo(tx),
            categoryId: rule.categoryId,
            assigneeId: rule.userId,
            dueAt: new Date(Date.now() + (rule.slaHours ?? rule.category.slaHours) * 3600000),
            dueSource: "rule",
            title: source.title,
            body: source.body,
            authorId: scope.userId,
            signalGroupKey: key,
            priority: source.priority,
            mahallaId: source.mahallaId,
            address: source.address,
            lat: source.lat,
            lng: source.lng,
            occurredAt: source.occurredAt,
            isHazard: source.isHazard,
            attachments: { create: source.attachments },
            source: source.source,
            citizenId: source.citizenId,
            authorChatId: source.authorChatId,
            sourceMeta: source.sourceMeta ?? Prisma.JsonNull,
          },
          select: { id: true, publicNo: true },
        });
        if (s)
          await tx.groupSignal.create({
            data: {
              groupKey: key,
              chatId: s.chatId,
              messageId: s.messageId,
              issueId: record.id,
              isDuplicate: true,
              kind: s.kind,
              severity: s.severity,
              categoryId: rule.categoryId,
              summary: s.summary,
              originalText: s.originalText,
              senderTgId: s.senderTgId,
              senderName: s.senderName,
              senderPhone: s.senderPhone,
              senderUsername: s.senderUsername,
              sentAt: s.sentAt,
              status: SignalStatus.attached,
              attachedBy: scope.userId,
              attachedAt: new Date(),
            },
          });
        created.push(record);
      }
      await tx.issueComment.create({
        data: {
          issueId: id,
          userId: scope.userId,
          isPublic: false,
          body: "Qo‘shimcha yo‘nalishlarga yuborildi — " + created.map((r) => r.publicNo).join(", "),
        },
      });
      return created;
    });
    for (const item of items)
      void this.notify.notifyStaffAssigned(item.id, scope.userId).catch(() => undefined);
    return items;
  }

  async updateCategory(id: string, dto: UpdateIssueCategoryDto, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Yo'nalishni faqat tuman operatori yoki admin o'zgartira oladi");
    }

    const issue = await this.loadForWrite(id, scope);

    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException("Yopilgan murojaatning yo'nalishini o'zgartirib bo'lmaydi");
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
        ? await this.rules.fieldsFor(issue.mahallaId, nextCategory.id, nextCategory.slaHours)
        : null;

    const nextAssigneeId = auto ? auto.assigneeId : issue.assigneeId;

    await this.prisma.$transaction(async (tx) => {
      await tx.issue.update({
        where: { id,operatorTask:null },
        data: {
          categoryId: nextCategory.id,
          ...(auto
            ? {
                assigneeId: auto.assigneeId,
                ...(issue.dueSource !== "manual" ? { dueAt: auto.dueAt, dueSource: "rule" } : {}),
              }
            : {}),
        },
      });

      await tx.groupSignal.updateMany({ where: { issueId: id }, data: { categoryId: nextCategory.id,utilityKind:null } });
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

    if (nextAssigneeId && nextAssigneeId !== issue.assigneeId && nextAssigneeId !== scope.userId) {
      void this.notify.notifyStaffAssigned(id, scope.userId).catch(() => undefined);
    }

    return this.findOne(id, scope);
  }

  async updateTerritory(id: string, dto: UpdateIssueTerritoryDto, scope: ScopeContext) {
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

    if (auto?.assigneeId && auto.assigneeId !== issue.assigneeId && auto.assigneeId !== scope.userId) {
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
  async assertCanUploadResolutionMedia(id: string, scope: ScopeContext) {
    const issue = await this.loadForWrite(id, scope);
    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException("Yopilgan murojaatga dalil yuklab bo‘lmaydi");
    }
    if (issue.replyDraft) {
      throw new ConflictException("Javob tasdiqlash kutilmoqda — avval admin qarorini kuting");
    }
  }

  async findDuplicateProof(issueId: string, sha256?: string | null): Promise<string | null> {
    if (!sha256) return null;
    if (await isFileSharedWhitelisted(this.prisma, sha256)) return null;
    const current = await this.prisma.issue.findUnique({
      where: { id: issueId },
      select: { duplicateOfId: true },
    });
    const excludeIssueIds = [issueId, ...(current?.duplicateOfId ? [current.duplicateOfId] : [])];
    const existing = await this.prisma.issueAttachment.findFirst({
      where: {
        sha256,
        purpose: "resolution",
        issueId: { notIn: excludeIssueIds },
        issue: {
          OR: [
            { duplicateOfId: null },
            { duplicateOfId: { notIn: excludeIssueIds } },
          ],
        },
      },
      orderBy: { createdAt: "desc" },
      select: { issue: { select: { publicNo: true } } },
    });
    return existing?.issue.publicNo ?? null;
  }

  private evaluateStaticProofRequirement(issue: {
    priority: IssuePriority;
    citizenVerifyStatus?: string | null;
    operatorTask?: string | null;
    category: { resolutionProofMode?: string | null; requireResolutionPhoto?: boolean };
    attachments: Array<{ purpose?: string | null }>;
    hasPriorDispute?: boolean;
  }): { mode: "optional" | "smart" | "always"; required: boolean; reasons: string[] } {
    const rawMode = issue.category.resolutionProofMode;
    const mode: "optional" | "smart" | "always" =
      rawMode === "always" || rawMode === "optional" || rawMode === "smart"
        ? rawMode
        : issue.category.requireResolutionPhoto
          ? "always"
          : "smart";

    if (mode === "optional") {
      return { mode, required: false, reasons: [] };
    }
    if (mode === "always") {
      return {
        mode,
        required: true,
        reasons: ["Yo‘nalish qoidasi bo‘yicha tasdiqlovchi dalil (foto, video yoki PDF) majburiy"],
      };
    }

    const reasons: string[] = [];
    if (issue.priority === IssuePriority.high || issue.priority === IssuePriority.urgent) {
      reasons.push("Yuqori / shoshilinch muhimlikdagi murojaat — tasdiqlovchi dalil majburiy");
    }
    if (issue.attachments.some((a) => !a.purpose || a.purpose === "citizen")) {
      reasons.push("Fuqaro muammo bo‘yicha foto/video biriktirgan — natija dalili kerak");
    }
    if (
      issue.citizenVerifyStatus === "disputed" ||
      issue.operatorTask === "recheck" ||
      issue.attachments.some((a) => a.purpose === "citizen_dispute") ||
      issue.hasPriorDispute
    ) {
      reasons.push("Fuqaro e’tirozi / qayta tekshiruvdan keyin tasdiqlovchi dalil majburiy");
    }
    return { mode, required: reasons.length > 0, reasons };
  }

  private async resolveActiveBotChat(issue: {
    id: string;
    source: IssueSource;
    authorChatId: string | null;
    citizenId: string | null;
    sourceMeta: Prisma.JsonValue;
    citizen: { telegramId: string | null; isBlocked?: boolean; deletedAt?: Date | null } | null;
  }): Promise<{ chatId: string; citizenId: string | null } | null> {
    if (issue.citizen?.telegramId && !issue.citizen.isBlocked && !issue.citizen.deletedAt) {
      return { chatId: issue.citizen.telegramId, citizenId: issue.citizenId };
    }
    if (issue.source === IssueSource.signal) {
      const meta =
        issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
          ? (issue.sourceMeta as Record<string, unknown>)
          : null;
      const senderTgId = typeof meta?.senderTgId === "string" ? meta.senderTgId.trim() : "";
      if (/^[1-9][0-9]{4,19}$/.test(senderTgId)) {
        const found = await this.prisma.citizen.findFirst({
          where: { telegramId: senderTgId, isBlocked: false, deletedAt: null },
          select: { id: true, telegramId: true },
        });
        if (found?.telegramId) {
          if (!issue.citizenId) {
            await this.prisma.issue
              .update({ where: { id: issue.id }, data: { citizenId: found.id } })
              .catch(() => undefined);
          }
          return { chatId: found.telegramId, citizenId: found.id };
        }
      }
      return null;
    }
    const fallback = this.replyChatId(issue);
    return fallback ? { chatId: fallback, citizenId: issue.citizenId } : null;
  }

  async listSharedApprovals(scope: ScopeContext) {
    if (scope.role !== "admin" && scope.role !== "owner") {
      throw new ForbiddenException("Faqat viloyat ma'muri (admin) ko‘ra oladi");
    }
    const now = new Date();
    const items = await this.prisma.approvedSharedReply.findMany({
      where: { expiresAt: { gt: now } },
      orderBy: { createdAt: "desc" },
      take: 60,
      select: {
        id: true,
        kind: true,
        preview: true,
        allowWithoutProof: true,
        sourceIssueId: true,
        sourcePublicNo: true,
        approvedByName: true,
        createdAt: true,
        expiresAt: true,
      },
    });
    return { items };
  }

  async revokeSharedApproval(id: string, scope: ScopeContext) {
    if (scope.role !== "admin" && scope.role !== "owner") {
      throw new ForbiddenException("Faqat viloyat ma'muri (admin) bekor qila oladi");
    }
    await this.prisma.approvedSharedReply.deleteMany({ where: { id } });
    return { ok: true, id };
  }

  async resolve(
    id: string,
    dto: ResolveIssueDto,
    scope: ScopeContext,
    extraSharedTexts: string[] = [],
  ) {
    const issue = await this.loadForWrite(id, scope);

    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException("Bu muammo allaqachon yopilgan — qayta ochib, so'ng yoping");
    }

    let resolutionText = dto.resolution.trim();
    const rawResolution = resolutionText;
    let wasAiPolished = false;
    if (issue.source !== IssueSource.signal && resolutionText.length < 10)
      throw new BadRequestException("Kamida 10 belgi");
    if (!resolutionText) throw new BadRequestException("Javobni kiriting");

    const resolutionAttachmentRefs = (dto.attachmentTokens ?? [])
      .slice(0, 5)
      .map((token) => this.uploads.resolveToken(token))
      .filter((ref): ref is NonNullable<typeof ref> => ref !== null);

    const isAdminOrOwner = scope.role === "admin" || scope.role === "owner";
    const approving = dto.approveDraft != null;
    if (approving) {
      if (!isAdminOrOwner) {
        throw new ForbiddenException("Javoblarni faqat viloyat ma'muri (admin) tasdiqlaydi");
      }
      if (dto.rejected || !issue.replyDraft || dto.approveDraft !== issue.replyDraft) {
        throw new ConflictException("Javob yangilangan. Sahifani qayta oching");
      }
    } else if (issue.replyDraft) {
      throw new ConflictException("Javob viloyat ma'muri (admin) tasdig‘i uchun yuborilgan");
    } else if (!dto.rejected) {
      if (issue.rejectPending) throw new ConflictException("Rad etish so‘rovi ko‘rib chiqilmoqda");
      const evidence =
        issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
          ? issue.sourceMeta.originalText
          : null;
      const existingResAttachments = issue.attachments.filter((a) => a.purpose === "resolution");
      const attachmentSummaries = [
        ...existingResAttachments.map(
          (a) => `${a.originalName?.trim() || "fayl"} (${a.kind})`,
        ),
        ...resolutionAttachmentRefs.map(
          (r) => `${r.originalName?.trim() || "fayl"} (${r.kind})`,
        ),
      ];
      const lessonsBlock = await loadAiLessonsBlock(this.prisma, issue.categoryId);
      const review =
        issue.source === IssueSource.signal
          ? await reviewGroupReply(
              {
                category: issue.category.name,
                title: issue.title,
                summary: issue.body,
                original: typeof evidence === "string" ? evidence : "",
                lessonsBlock,
                attachments: attachmentSummaries,
              },
              resolutionText,
            )
          : await reviewPrivateReply(
              [
                issue.category.name,
                issue.title,
                issue.body,
                typeof evidence === "string" ? evidence : "",
              ].join("\n"),
              resolutionText,
              issue.category.name,
              lessonsBlock,
              attachmentSummaries,
            );

      const polishedText = review.text || resolutionText;

      // Smart proof enforcement, 24h admin shared-reply whitelist, AI auto-return, SHA-256 duplicate-proof check, and admin escalation for non-admins.
      let holdReason: string | null = null;
      if (!isAdminOrOwner) {
        const totalResProofs = existingResAttachments.length + resolutionAttachmentRefs.length;
        const allResFileHashes = [
          ...existingResAttachments.map((a) => a.sha256),
          ...resolutionAttachmentRefs.map((r) => r.sha256),
        ];
        const shared = await checkSharedWhitelist(this.prisma, {
          rawText: rawResolution,
          polishedText,
          fileHashes: allResFileHashes,
        });
        const sensitiveDetected = hasSensitivePattern(rawResolution);
        const sharedFileWithRealText =
          shared.hasApprovedFile && !isRubberStampReply(rawResolution);
        const bypassAiReturnAndRepeat =
          !sensitiveDetected && (shared.textApproved || sharedFileWithRealText);

        const hasPriorDisputeCount = await this.prisma.issueComment.count({
          where: {
            issueId: id,
            OR: [
              { body: { contains: "Admin qayta ochdi" } },
              { body: { contains: "Admin qayta ijroga qaytardi" } },
              { body: { contains: "Fuqaro muammo hal bo‘lmaganini bildirdi" } },
            ],
          },
        });
        const hasPriorDispute = hasPriorDisputeCount > 0;
        const priorAiReturns = issue.aiReturnCount ?? 0;
        const staticReq = this.evaluateStaticProofRequirement({
          priority: issue.priority,
          citizenVerifyStatus: issue.citizenVerifyStatus,
          operatorTask: issue.operatorTask,
          category: issue.category,
          attachments: issue.attachments,
          hasPriorDispute,
        });

        const proofReasons = [...staticReq.reasons];
        if (staticReq.mode === "smart" && !staticReq.required && review.proofNeeded) {
          proofReasons.push(
            review.proofReason ||
              "Bajarilgan ish yoki rasmiy natija bo‘yicha tasdiqlovchi dalil (foto, video yoki PDF) kerak",
          );
        }
        const proofExemptBySharedNotice =
          shared.textApproved && shared.textAllowsWithoutProof && staticReq.mode !== "always";
        const proofRequired =
          !proofExemptBySharedNotice &&
          (staticReq.mode === "always" || (staticReq.mode === "smart" && proofReasons.length > 0));

        // 1) AI auto-return for vague, incomplete, undated, or off-topic replies (first 2 attempts never clog admin queue or Izohlar!)
        if (review.autoReturn && !dto.coachGenerated && !bypassAiReturnAndRepeat) {
          const baseGuidance =
            review.returnGuidance ||
            review.reason ||
            "Javobda aniq sana, vaqt yoki bajarilgan ish tafsilotlari yetishmaydi.";
          const fullGuidance =
            proofRequired && totalResProofs === 0
              ? `${baseGuidance} Shuningdek, tasdiqlovchi dalil (foto, video yoki PDF) yuklash majburiy.`
              : baseGuidance;

          if (priorAiReturns < 2) {
            await this.prisma.issue.update({
              where: { id },
              data: {
                aiReturnedDraft: rawResolution,
                aiReturnReason: fullGuidance,
                aiReturnCount: priorAiReturns + 1,
                aiReturnedAt: new Date(),
                aiReturnedByUserId: scope.userId,
              },
            });
            this.logger.log(
              `[AUDIT] issue.ai_auto_returned issueId=${id} publicNo=${issue.publicNo} actor=${scope.userId} attempt=${priorAiReturns + 1}`,
            );
            void this.notify
              .notifyStaffReturned({
                requesterUserId: scope.userId,
                kind: "reply",
                label: issue.publicNo,
                note: `🤖 AI avtomatik qaytardi: ${fullGuidance}`,
                linkPath: "/issues/" + id,
              })
              .catch(() => undefined);
            return {
              id,
              aiReturned: true,
              status: issue.status,
              reason: fullGuidance,
              proofRequired: proofRequired && totalResProofs === 0,
              proofReasons: proofRequired && totalResProofs === 0 ? proofReasons : undefined,
            };
          }
          // 3rd failed attempt -> escalate to provincial admin for manual intervention
          holdReason = `AI 2 marta qaytardi, lekin javob hanuz yetarli emas: ${baseGuidance}`;
        }

        // 2) Mandatory proof check (always enforced whenever proof is required!)
        if (proofRequired && totalResProofs === 0) {
          const cleanNoProof = dto.noProofReason?.trim() ?? "";
          if (cleanNoProof.length < 10) {
            throw new BadRequestException({
              message:
                "Ushbu murojaat uchun tasdiqlovchi dalil (foto, video yoki PDF) yuklash majburiy. Fayl ilova qilish imkoni bo‘lmasa, sababini kamida 10 ta belgi bilan ko‘rsatib admin tasdig‘iga yuboring.",
              errors: { proof: proofReasons },
            });
          }
          if (!holdReason) {
            holdReason = `Dalilsiz yuborildi (admin tasdig‘i shart): ${cleanNoProof}`;
          }
        }

        // 3) SHA-256 duplicate-proof check (skips files whitelisted by provincial admin for 24h).
        if (!holdReason && resolutionAttachmentRefs.length > 0) {
          for (const ref of resolutionAttachmentRefs) {
            if (ref.sha256 && shared.approvedFileHashes.has(ref.sha256)) continue;
            const dupPublicNo = await this.findDuplicateProof(id, ref.sha256);
            if (dupPublicNo) {
              holdReason = `Takroriy dalil fayli: ushbu fayl avval ${dupPublicNo} murojaatida ishlatilgan — admin tekshiruvi kerak`;
              break;
            }
          }
        }

        if (!holdReason && review.reason && !dto.coachGenerated && !bypassAiReturnAndRepeat) {
          holdReason = review.reason;
        }
        if (!holdReason && !bypassAiReturnAndRepeat) {
          const normKey = normalizeForRepeatCheck(rawResolution);
          if (normKey.length >= 12) {
            const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
            const recentSameActor = await this.prisma.issue.findMany({
              where: {
                id: { not: issue.id },
                OR: [
                  { reviewedBy: scope.userId, reviewedAt: { gte: since24h }, status: IssueStatus.resolved },
                  { replyRequester: scope.userId, updatedAt: { gte: since24h }, replyDraft: { not: null } },
                ],
              },
              take: 60,
              orderBy: { updatedAt: "desc" },
              select: { resolution: true, replyDraft: true },
            });
            const repeatMatches = recentSameActor.filter((row) => {
              const t = row.resolution ?? row.replyDraft ?? "";
              if (!t) return false;
              const normExisting = normalizeForRepeatCheck(t);
              return normExisting === normKey || normExisting === normalizeForRepeatCheck(polishedText);
            }).length;
            if (repeatMatches >= 2) {
              holdReason = `Bir xil shablon javob 24 soat ichida ${repeatMatches + 1} marta takrorlandi — admin tekshiruvi kerak`;
            }
          }
        }
      }

      if (holdReason) {
        const draftText = polishedText;
        const result = await this.prisma.issue.updateMany({
          where: { id, updatedAt: issue.updatedAt, replyDraft: null, status: issue.status },
          data: {
            replyDraft: draftText,
            replyRequester: scope.userId,
            replyReviewReason: holdReason,
            aiReturnedDraft: null,
            aiReturnReason: null,
            aiReturnedAt: null,
          },
        });
        if (result.count !== 1) throw new ConflictException("Murojaat yangilangan");
        if (resolutionAttachmentRefs.length > 0) {
          await this.prisma.issueAttachment.createMany({
            data: resolutionAttachmentRefs.map((ref) => ({
              issueId: id,
              kind: ref.kind,
              path: ref.path,
              mimeType: ref.mime,
              size: ref.size,
              originalName: ref.originalName,
              purpose: "resolution",
              uploadedById: scope.userId,
              sha256: ref.sha256 ?? null,
            })),
          });
        }
        this.logger.log(
          `[AUDIT] issue.reply_held_for_admin issueId=${id} publicNo=${issue.publicNo} actor=${scope.userId} reason=${holdReason}`,
        );
        void this.notify
          .notifyAdminsApproval({
            districtId: issue.mahalla?.districtId,
            kind: "reply",
            requesterUserId: scope.userId,
            directionName: issue.category.orgName || issue.category.name,
            reason: holdReason,
            itemLabel: issue.publicNo + " — " + draftText,
            issueId: id,
          })
          .catch(() => undefined);
        return { id, replyPending: true, status: issue.status, reason: holdReason };
      }

      resolutionText = polishedText;
      wasAiPolished = review.polished && polishedText !== rawResolution;
    }

    if (dto.rejected) {
      if (resolutionText.length < 15) {
        throw new BadRequestException("Rad etish sababi kamida 15 ta belgidan iborat bo'lishi kerak");
      }

      if (scope.role === "viewer") {
        const now = new Date();
        await this.prisma.issue.update({
          where: { id,operatorTask:null },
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
            issueId: id,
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
      where: { id, updatedAt: issue.updatedAt, replyDraft: issue.replyDraft, status: issue.status },
      data: {
        status,
        replyDraft: null,
        replyReviewReason: null,
        replyRequester: null,
        aiReturnedDraft: null,
        aiReturnReason: null,
        aiReturnCount: 0,
        aiReturnedAt: null,
        aiReturnedByUserId: null,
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
      void this.notify.clearApprovalBotMessages("issue", id).catch(() => undefined);
    }
    if (approving) {
      void this.notify.clearApprovalBotMessages("reply", id).catch(() => undefined);
      // Self-learning: if provincial admin approved a reply that AI had flagged, teach AI immediately!
      const prevReason = issue.replyReviewReason ?? "";
      if (
        prevReason &&
        !/Dalilsiz yuborildi|Takroriy dalil|Bir xil shablon|Avtomatik tekshiruv/i.test(prevReason)
      ) {
        const metaObj =
          issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
            ? (issue.sourceMeta as Record<string, unknown>)
            : null;
        const snippet =
          typeof metaObj?.originalText === "string" && metaObj.originalText.trim()
            ? metaObj.originalText.trim()
            : issue.body || issue.title;
        await this.prisma.aiReplyLesson
          .create({
            data: {
              categoryId: issue.categoryId,
              categoryName: issue.category.name,
              issueId: id,
              issuePublicNo: issue.publicNo,
              appealSnippet: snippet.slice(0, 400),
              executorReply: (issue.replyDraft ?? resolutionText).slice(0, 800),
              aiReason: prevReason.slice(0, 300),
              adminAction: "approved_override",
              adminUserId: scope.userId,
            },
          })
          .then(() => invalidateAiLessonsCache())
          .catch(() => undefined);
      }
    }

    if (resolutionAttachmentRefs.length > 0) {
      await this.prisma.issueAttachment.createMany({
        data: resolutionAttachmentRefs.map((ref) => ({
          issueId: id,
          kind: ref.kind,
          path: ref.path,
          mimeType: ref.mime,
          size: ref.size,
          originalName: ref.originalName,
          purpose: "resolution",
          uploadedById: scope.userId,
          sha256: ref.sha256 ?? null,
        })),
      });
    }

    if (wasAiPolished) {
      this.logger.log(
        `[AUDIT] issue.ai_polished issueId=${id} publicNo=${issue.publicNo} actor=${scope.userId}`,
      );
    }

    const resolutionPhotos = !dto.rejected
      ? await this.prisma.issueAttachment.findMany({
          where: { issueId: id, purpose: "resolution" },
          orderBy: { createdAt: "asc" },
          take: 5,
          select: { kind: true, path: true, originalName: true },
        })
      : [];

    const meta =
      issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
        ? (issue.sourceMeta as Record<string, unknown>)
        : null;
    const originalMessage =
      typeof meta?.originalText === "string" && meta.originalText.trim()
        ? meta.originalText.trim()
        : issue.body;
    const groupTitle = typeof meta?.groupTitle === "string" ? meta.groupTitle : null;
    const orgLabel = organizationLabel(issue.category, issue.mahalla?.district.name);

    if (!dto.rejected && issue.source === IssueSource.signal) {
      const groupChatId = typeof meta?.groupChatId === "string" ? meta.groupChatId : null;
      const messageId =
        typeof meta?.messageId === "string" || typeof meta?.messageId === "number" ? meta.messageId : null;
      const senderName = typeof meta?.senderName === "string" ? meta.senderName : "Fuqaro";
      let waitingForSiblings = false;
      let pendingCount = 0;
      const gKey = issue.signalGroupKey;
      const isPowerAuto = meta?.autoAttached === true && meta?.autoAttachReason === "power_outage";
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
        // Auto-attached electricity outage issues must NOT stall waiting on an unattached sibling signal
        // from another category (e.g. if a citizen mentioned both power and gas in one message).
        const shouldCoordinateSiblings = sibIssues.length > 1 || (!isPowerAuto && openSigs > 0);
        if (shouldCoordinateSiblings) {
          const combinedRes = await this.maybeSendCombinedGroupReply(gKey, false);
          if (!combinedRes.sent && !combinedRes.alreadySent) {
            waitingForSiblings = true;
            pendingCount = combinedRes.pendingCount ?? 0;
          }
        } else if (groupChatId && messageId) {
          const delivered = await this.notify.sendSignalGroupResolution({
            chatId: groupChatId,
            replyToMessageId: messageId,
            senderName,
            organizationName: orgLabel,
            resolution: resolutionText,
            originalMessage,
            resolutionPhotos,
            botUsername: "e_murojaat_bot",
          });
          if (delivered)
            await this.prisma.issue.update({ where: { id }, data: { groupReplySentAt: new Date() } });
        }
      } else if (groupChatId && messageId) {
        const delivered = await this.notify.sendSignalGroupResolution({
          chatId: groupChatId,
          replyToMessageId: messageId,
          senderName,
          organizationName: orgLabel,
          resolution: resolutionText,
          originalMessage,
          resolutionPhotos,
          botUsername: "e_murojaat_bot",
        });
        if (delivered)
          await this.prisma.issue.update({ where: { id }, data: { groupReplySentAt: new Date() } });
      }
      if (waitingForSiblings) {
        (updated as Record<string, unknown>).waitingForSiblings = true;
        (updated as Record<string, unknown>).pendingCount = pendingCount;
      }
      // Dual delivery: if the group author also has an active bot chat, send their appeal & official reply to bot!
      const botTarget = await this.resolveActiveBotChat(issue);
      if (botTarget?.chatId) {
        const botDelivered = await this.notify.sendResolution({
          chatId: botTarget.chatId,
          issueId: updated.id,
          publicNo: updated.publicNo,
          title: updated.title,
          originalMessage,
          organizationName: orgLabel,
          groupTitle,
          resolution: resolutionText,
          rejected: false,
          resolutionPhotos,
        });
        if (botDelivered) {
          await this.prisma.issue
            .update({
              where: { id },
              data: { botNotifiedAt: new Date(), citizenVerifyStatus: "pending" },
            })
            .catch(() => undefined);
        }
      }
    } else {
      const botTarget = await this.resolveActiveBotChat(issue);
      if (botTarget?.chatId) {
        const botDelivered = await this.notify.sendResolution({
          chatId: botTarget.chatId,
          issueId: updated.id,
          publicNo: updated.publicNo,
          title: updated.title,
          originalMessage,
          organizationName: orgLabel,
          groupTitle,
          resolution: resolutionText,
          rejected: Boolean(dto.rejected),
          resolutionPhotos,
        });
        if (botDelivered && !dto.rejected) {
          await this.prisma.issue
            .update({
              where: { id },
              data: { botNotifiedAt: new Date(), citizenVerifyStatus: "pending" },
            })
            .catch(() => undefined);
        }
      }
    }

    if (!dto.rejected && issue.citizenId) {
      await this.prisma.citizen
        .update({
          where: { id: issue.citizenId },
          data: { points: { increment: POINTS.APPEAL_RESOLVED } },
        })
        .catch(() => undefined);
    }

    await this.closeDuplicates(id, { ...dto, resolution: resolutionText }, scope, updated.publicNo);

    if (dto.rejected && issue.source === IssueSource.signal && issue.signalGroupKey) {
      void this.maybeSendCombinedGroupReply(issue.signalGroupKey, false).catch(() => undefined);
    }

    // 24-hour province-wide whitelist + auto-approve matching pending held replies in /approvals
    if (isAdminOrOwner && !dto.rejected && dto.allowForAllMfy) {
      const adminUser = await this.prisma.user.findUnique({
        where: { id: scope.userId },
        select: { firstName: true, lastName: true, username: true },
      });
      const adminUserName =
        [adminUser?.firstName, adminUser?.lastName].filter(Boolean).join(" ").trim() ||
        adminUser?.username ||
        "Admin";

      const allResAtts = await this.prisma.issueAttachment.findMany({
        where: { issueId: id, purpose: "resolution" },
        select: { sha256: true, originalName: true, kind: true },
      });

      const registered = await registerSharedWhitelist(this.prisma, {
        adminUserId: scope.userId,
        adminUserName,
        sourceIssueId: id,
        sourcePublicNo: updated.publicNo,
        texts: [issue.replyDraft, resolutionText, ...extraSharedTexts],
        files: allResAtts,
        allowWithoutProof: allResAtts.length === 0,
      });

      this.logger.log(
        `[AUDIT] issue.shared_reply_whitelisted issueId=${id} publicNo=${updated.publicNo} admin=${scope.userId} texts=${registered.textFingerprints.size} files=${registered.fileHashes.size} expiresAt=${registered.expiresAt.toISOString()}`,
      );

      const autoApprovedPublicNos: string[] = [];
      if (registered.textFingerprints.size > 0 || registered.fileHashes.size > 0) {
        const pendingScopeClause = mahallaScopeWhere(scope, {
          includeUnassigned: isProvinceWide(scope),
        }) as Prisma.IssueWhereInput;
        const pendingRows = await this.prisma.issue.findMany({
          where: {
            id: { not: id },
            status: { notIn: CLOSED_STATUSES },
            replyDraft: { not: null },
            ...pendingScopeClause,
          },
          orderBy: { updatedAt: "asc" },
          take: 100,
          select: {
            id: true,
            publicNo: true,
            replyDraft: true,
            attachments: {
              where: { purpose: "resolution" },
              select: { sha256: true },
            },
          },
        });

        for (const pending of pendingRows) {
          if (!pending.replyDraft) continue;
          const pendingFp = textFingerprint(pending.replyDraft);
          const matchedByText = Boolean(pendingFp && registered.textFingerprints.has(pendingFp));
          const matchedByFile = pending.attachments.some(
            (a) => Boolean(a.sha256 && registered.fileHashes.has(a.sha256)),
          );
          if (!matchedByText && !matchedByFile) continue;

          try {
            // If matched by identical text and admin polished/edited it, use admin's clean resolutionText;
            // if matched only by shared schedule file (different MFY-specific text), preserve that MFY's draft.
            const targetResolution = matchedByText ? resolutionText : pending.replyDraft;
            await this.resolve(
              pending.id,
              {
                resolution: targetResolution,
                approveDraft: pending.replyDraft,
                rejected: false,
              },
              scope,
            );
            autoApprovedPublicNos.push(pending.publicNo);
          } catch (err) {
            this.logger.warn(
              `Auto-approve pending shared reply failed (${pending.publicNo}): ${(err as Error).message}`,
            );
          }
        }
      }

      return {
        ...updated,
        sharedAllowedUntil: registered.expiresAt.toISOString(),
        autoApprovedCount: autoApprovedPublicNos.length,
        autoApprovedPublicNos,
      };
    }

    return updated;
  }

  async maybeSendCombinedGroupReply(
    signalGroupKey: string,
    force = false,
  ): Promise<{ sent: boolean; alreadySent?: boolean; pendingCount?: number; count?: number }> {
    if (force && (await this.prisma.issue.count({ where: { signalGroupKey, replyDraft: { not: null } } }))) {
      throw new ConflictException("Avval kutilayotgan javoblarni tasdiqlang");
    }
    const [siblingIssues, openSiblingSignals] = await Promise.all([
      this.prisma.issue.findMany({
        where: { signalGroupKey, status: { not: IssueStatus.rejected }, groupReplySentAt: null },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          status: true,
          resolution: true,
          sourceMeta: true,
          groupReplySentAt: true,
          mahalla: { select: { district: { select: { name: true } } } },
          category: { select: { name: true, orgName: true } },
          attachments: {
            where: { purpose: "resolution" },
            orderBy: { createdAt: "asc" },
            take: 5,
            select: { kind: true, path: true, originalName: true },
          },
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
      throw new BadRequestException(
        "Guruhga yuborish uchun kamida bitta hal qilingan murojaat bo'lishi kerak",
      );
    }

    const now = new Date();
    const claimed = await this.prisma.issue.updateMany({
      where: {
        signalGroupKey,
        groupReplySentAt: null,
        id: { in: resolvedSiblings.map((s) => s.id) },
        status: IssueStatus.resolved,
        replyDraft: null,
      },
      data: { groupReplySentAt: now },
    });
    if (claimed.count === 0) return { sent: false, alreadySent: true };

    const firstMeta = resolvedSiblings.find((s) => s.sourceMeta && typeof s.sourceMeta === "object")
      ?.sourceMeta as Record<string, unknown> | undefined;
    const chatId = typeof firstMeta?.groupChatId === "string" ? firstMeta.groupChatId : null;
    const msgId =
      typeof firstMeta?.messageId === "string" || typeof firstMeta?.messageId === "number"
        ? firstMeta.messageId
        : null;
    const senderName = typeof firstMeta?.senderName === "string" ? firstMeta.senderName : "Fuqaro";
    const combinedOrigText =
      typeof firstMeta?.originalText === "string" && firstMeta.originalText.trim()
        ? firstMeta.originalText.trim()
        : null;

    try {
      if (
        !chatId ||
        !msgId ||
        !(await this.notify.sendCombinedSignalGroupResolution({
          chatId,
          replyToMessageId: msgId,
          senderName,
          originalMessage: combinedOrigText,
          entries: resolvedSiblings.map((s) => ({
            organizationName: organizationLabel(s.category, s.mahalla?.district.name),
            resolution: s.resolution?.trim() || "Murojaat hal qilindi",
            resolutionPhotos: s.attachments,
          })),
          botUsername: "e_murojaat_bot",
        }))
      )
        throw new Error("Telegram xabari yuborilmadi");
    } catch (error) {
      await this.prisma.issue.updateMany({
        where: { signalGroupKey, groupReplySentAt: now, id: { in: resolvedSiblings.map((s) => s.id) } },
        data: { groupReplySentAt: null },
      });
      this.logger.warn("Telegram javobi yuborilmadi, qayta yuborish mumkin");
      if (force) throw new BadRequestException("Telegram xabari yuborilmadi");
      return { sent: false };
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
    if (issue.replyDraft) throw new ConflictException("Avval javobni tasdiqlang");
    if (issue.groupReplySentAt) {
      throw new ConflictException("Guruhga javob allaqachon yuborilgan");
    }
    if (issue.signalGroupKey) {
      const res = await this.maybeSendCombinedGroupReply(issue.signalGroupKey, true);
      if (res.alreadySent) {
        throw new ConflictException("Guruhga javob allaqachon yuborilgan");
      }
      this.logger.log(
        `[AUDIT] issue.group_reply_forced issueId=${id} actor=${scope.userId} count=${res.count ?? 1}`,
      );
      return { sent: true, count: res.count ?? 1 };
    }
    if (issue.status !== IssueStatus.resolved) {
      throw new BadRequestException("Guruhga javob yuborish uchun murojaat avval hal qilinishi kerak");
    }
    const meta =
      issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
        ? (issue.sourceMeta as Record<string, unknown>)
        : null;
    const groupChatId = typeof meta?.groupChatId === "string" ? meta.groupChatId : null;
    const messageId =
      typeof meta?.messageId === "string" || typeof meta?.messageId === "number" ? meta.messageId : null;
    const senderName = typeof meta?.senderName === "string" ? meta.senderName : "Fuqaro";
    if (!groupChatId || !messageId) {
      throw new BadRequestException("Guruh xabari ma'lumotlari topilmadi");
    }
    const resolutionPhotos = await this.prisma.issueAttachment.findMany({
      where: { issueId: id, purpose: "resolution" },
      orderBy: { createdAt: "asc" },
      take: 5,
      select: { kind: true, path: true, originalName: true },
    });
    const origMsg =
      typeof meta?.originalText === "string" && meta.originalText.trim()
        ? meta.originalText.trim()
        : issue.body;
    const delivered = await this.notify.sendSignalGroupResolution({
      chatId: groupChatId,
      replyToMessageId: messageId,
      senderName,
      organizationName: organizationLabel(issue.category, issue.mahalla?.district.name),
      resolution: issue.resolution?.trim() || "Murojaat hal qilindi",
      originalMessage: origMsg,
      resolutionPhotos,
      botUsername: "e_murojaat_bot",
    });
    if (delivered) await this.prisma.issue.update({ where: { id }, data: { groupReplySentAt: new Date() } });
    if (!delivered) throw new BadRequestException("Telegram xabari yuborilmadi");
    this.logger.log(`[AUDIT] issue.group_reply_forced issueId=${id} actor=${scope.userId} count=1`);
    return { sent: true, count: 1 };
  }

  async returnReply(id: string, note: string, scope: ScopeContext) {
    const issue = await this.loadForWrite(id, scope);
    if (scope.role !== "admin" && scope.role !== "owner") {
      throw new ForbiddenException("Javobni faqat viloyat ma'muri (admin) qaytara oladi");
    }
    if (!issue.replyDraft || !note.trim()) throw new BadRequestException("Javob yoki izoh yo‘q");
    await this.prisma.issue.update({
      where: { id, updatedAt: issue.updatedAt },
      data: {
        replyDraft: null,
        replyReviewReason: null,
        replyRequester: null,
        comments: {
          create: { userId: scope.userId, isPublic: false, body: "Javob qaytarildi — " + note.trim() },
        },
      },
    });
    void this.notify.clearApprovalBotMessages("reply", id).catch(() => undefined);
    if (issue.replyRequester)
      void this.notify
        .notifyStaffReturned({
          requesterUserId: issue.replyRequester,
          kind: "reply",
          label: issue.publicNo,
          note,
          linkPath: "/issues/" + id,
        })
        .catch(() => undefined);
    return { id };
  }

  async coachReply(id: string, dto: CoachReplyDto, scope: ScopeContext) {
    const issue = await this.loadForWrite(id, scope);
    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException("Bu muammo allaqachon yopilgan");
    }
    if (issue.replyDraft) {
      throw new ConflictException("Javob viloyat ma'muri (admin) tasdig‘i uchun yuborilgan");
    }

    const cleanMessages = (dto.messages ?? [])
      .filter((m) => m && (m.role === "executor" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
      .map((m) => ({ role: m.role, text: m.text.trim().slice(0, 2000) }))
      .slice(-12);

    if (!cleanMessages.some((m) => m.role === "executor")) {
      throw new BadRequestException("Avval bajarilgan ish yoki holat haqida qisqacha yozing");
    }

    const uploadedRefs = (dto.attachmentTokens ?? [])
      .slice(0, 5)
      .map((t) => this.uploads.resolveToken(t))
      .filter((r): r is NonNullable<typeof r> => r !== null);
    const existingRes = issue.attachments.filter((a) => a.purpose === "resolution");

    const hasPriorDisputeCount = await this.prisma.issueComment.count({
      where: {
        issueId: id,
        OR: [
          { body: { contains: "Admin qayta ochdi" } },
          { body: { contains: "Fuqaro muammo hal bo‘lmaganini bildirdi" } },
        ],
      },
    });
    const staticReq = this.evaluateStaticProofRequirement({
      priority: issue.priority,
      citizenVerifyStatus: issue.citizenVerifyStatus,
      operatorTask: issue.operatorTask,
      category: issue.category,
      attachments: issue.attachments,
      hasPriorDispute: hasPriorDisputeCount > 0,
    });
    const lessonsBlock = await loadAiLessonsBlock(this.prisma, issue.categoryId);
    const meta =
      issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
        ? (issue.sourceMeta as Record<string, unknown>)
        : null;
    const originalText =
      typeof meta?.originalText === "string" && meta.originalText.trim()
        ? meta.originalText.trim()
        : issue.body;

    return coachExecutorReply({
      category: issue.category.name,
      orgName: issue.category.orgName,
      title: issue.title,
      body: issue.body,
      originalText,
      messages: cleanMessages,
      staticProofRequired:
        scope.role !== "admin" && scope.role !== "owner" && staticReq.required,
      staticProofReasons: staticReq.reasons,
      allowAiProof:
        scope.role !== "admin" && scope.role !== "owner" && staticReq.mode !== "optional",
      uploadedProofCount: existingRes.length + uploadedRefs.length,
      uploadedKinds: [...existingRes.map((a) => a.kind), ...uploadedRefs.map((r) => r.kind)],
      lessonsBlock,
    });
  }

  async approveAiReturned(id: string, dto: ApproveAiReturnedDto, scope: ScopeContext) {
    if (scope.role !== "admin" && scope.role !== "owner") {
      throw new ForbiddenException("Faqat viloyat ma'muri (admin) AI qaytargan javobni tasdiqlay oladi");
    }
    const issue = await this.loadForWrite(id, scope, true);
    if (CLOSED_STATUSES.includes(issue.status)) {
      throw new BadRequestException("Bu muammo allaqachon yopilgan");
    }
    if (!issue.aiReturnedDraft) {
      throw new ConflictException("AI qaytargan javob topilmadi yoki allaqachon ko‘rib chiqilgan");
    }

    const finalResolution = dto.resolution?.trim() || issue.aiReturnedDraft;
    const meta =
      issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
        ? (issue.sourceMeta as Record<string, unknown>)
        : null;
    const snippet =
      typeof meta?.originalText === "string" && meta.originalText.trim()
        ? meta.originalText.trim()
        : issue.body || issue.title;

    // Record self-learning lesson so AI immediately stops making this mistake!
    await this.prisma.aiReplyLesson
      .create({
        data: {
          categoryId: issue.categoryId,
          categoryName: issue.category.name,
          issueId: id,
          issuePublicNo: issue.publicNo,
          appealSnippet: snippet.slice(0, 400),
          executorReply: issue.aiReturnedDraft.slice(0, 800),
          aiReason: (issue.aiReturnReason ?? "AI qaytargan").slice(0, 300),
          adminAction: "approved_override",
          adminNote: dto.adminNote?.trim() || null,
          adminUserId: scope.userId,
        },
      })
      .then(() => invalidateAiLessonsCache())
      .catch(() => undefined);

    this.logger.log(
      `[AUDIT] issue.ai_return_overridden issueId=${id} publicNo=${issue.publicNo} admin=${scope.userId}`,
    );

    // Resolve directly as admin (delivers to group + citizen bot chat + clears aiReturned* fields)
    return this.resolve(
      id,
      { resolution: finalResolution, allowForAllMfy: dto.allowForAllMfy },
      scope,
      [issue.aiReturnedDraft],
    );
  }

  async confirmAiReturned(id: string, dto: ConfirmAiReturnDto, scope: ScopeContext) {
    if (scope.role !== "admin" && scope.role !== "owner") {
      throw new ForbiddenException("Faqat viloyat ma'muri (admin) tasdiqlay oladi");
    }
    const issue = await this.loadForWrite(id, scope, true);
    if (!issue.aiReturnedDraft) {
      return { id, ok: true };
    }

    const meta =
      issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
        ? (issue.sourceMeta as Record<string, unknown>)
        : null;
    const snippet =
      typeof meta?.originalText === "string" && meta.originalText.trim()
        ? meta.originalText.trim()
        : issue.body || issue.title;

    await this.prisma.aiReplyLesson
      .create({
        data: {
          categoryId: issue.categoryId,
          categoryName: issue.category.name,
          issueId: id,
          issuePublicNo: issue.publicNo,
          appealSnippet: snippet.slice(0, 400),
          executorReply: issue.aiReturnedDraft.slice(0, 800),
          aiReason: (issue.aiReturnReason ?? "AI qaytargan").slice(0, 300),
          adminAction: "confirmed_return",
          adminNote: dto.note?.trim() || null,
          adminUserId: scope.userId,
        },
      })
      .then(() => invalidateAiLessonsCache())
      .catch(() => undefined);

    await this.prisma.issue.update({
      where: { id },
      data: {
        aiReturnedDraft: null,
        aiReturnReason: null,
        aiReturnedAt: null,
      },
    });
    return { id, ok: true };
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

    await this.closeDuplicates(id, { resolution: reason, rejected: true }, scope, updated.publicNo);

    this.logger.log(
      `[AUDIT] issue.reject_approved issueId=${id} publicNo=${updated.publicNo} actor=${scope.userId} requestedBy=${issue.rejectRequestedBy ?? "none"}`,
    );
    void this.notify.clearApprovalBotMessages("issue", id).catch(() => undefined);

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
    void this.notify.clearApprovalBotMessages("issue", id).catch(() => undefined);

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
          replyDraft: null,
          source: { not: IssueSource.signal },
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

      const parentResolutionPhotos = !dto.rejected
        ? await this.prisma.issueAttachment.findMany({
            where: { issueId: parentId, purpose: "resolution" },
            orderBy: { createdAt: "asc" },
            take: 5,
            select: { kind: true, path: true, originalName: true },
          })
        : [];

      for (const duplicate of duplicates) {
        const botDelivered = await this.notify.sendResolution({
          chatId: this.replyChatId(duplicate),
          issueId: duplicate.id,
          publicNo: duplicate.publicNo,
          title: duplicate.title,
          resolution,
          rejected: Boolean(dto.rejected),
          resolutionPhotos: parentResolutionPhotos,
        });
        if (botDelivered && !dto.rejected) {
          await this.prisma.issue
            .update({
              where: { id: duplicate.id },
              data: { botNotifiedAt: new Date(), citizenVerifyStatus: "pending" },
            })
            .catch(() => undefined);
        }

        if (!dto.rejected && duplicate.citizenId) {
          await this.prisma.citizen
            .update({
              where: { id: duplicate.citizenId },
              data: { points: { increment: POINTS.APPEAL_RESOLVED } },
            })
            .catch(() => undefined);
        }
      }

      this.logger.log(`${parentPublicNo}: ${duplicates.length} ta takroriy murojaat birga yopildi`);
    } catch (error) {
      this.logger.warn(`Takroriy murojaatlar yopilmadi (${parentId}): ${(error as Error).message}`);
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
        botNotifiedAt: null,
        citizenVerifyStatus: null,
        citizenVerifiedAt: null,
        citizenVerifyNote: null,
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
    const issue = await this.loadForWrite(id, scope, !dto.isPublic);

    if (dto.isPublic && issue.source === IssueSource.signal && (issue.replyDraft || issue.rejectPending))
      throw new ConflictException("Avval operator qarorini kuting");
    if (dto.isPublic && (dto.body.trim().length < 2 || dto.body.length > 3500))
      throw new BadRequestException("Ochiq izoh 2–3500 belgidan iborat bo‘lishi kerak");

    let commentBody = dto.body.trim();
    if (dto.isPublic) {
      const polished = await polishPublicComment(
        { category: issue.category.name, title: issue.title },
        commentBody,
      );
      if (polished.changed) {
        this.logger.log(`[AUDIT] issue.comment_polished issueId=${id} actor=${scope.userId} script=${polished.script}`);
      }
      commentBody = polished.text;
    }

    const comment = await this.prisma.issueComment.create({
      data: {
        issueId: id,
        userId: scope.userId,
        body: commentBody,
        isPublic: dto.isPublic ?? false,
      },
      include: { user: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!comment.isPublic) return comment;
    const meta = (issue.sourceMeta ?? {}) as Record<string, unknown>;
    const group =
      issue.source === IssueSource.signal && typeof meta.groupChatId === "string" ? meta.groupChatId : null;
    const privateChat = this.replyChatId(issue);
    const sender = String(group ? (meta.senderTgId ?? "") : (issue.citizen?.telegramId ?? privateChat ?? ""));
    const canReply = /^[1-9][0-9]{0,19}$/.test(sender);
    const chatId = group ?? privateChat;
    const validGroup =
      group &&
      issue.mahalla?.districtId &&
      (await this.prisma.telegramGroup.findFirst({
        where: {
          chatId: group,
          mahalla: { districtId: issue.mahalla.districtId },
          leftAt: null,
          type: { in: ["group", "supergroup"] },
        },
      }));
    let delivery = "app";
    if (issue.source === IssueSource.signal || privateChat) {
      delivery = "failed";
      if (
        chatId &&
        (group ? validGroup : issue.source !== IssueSource.signal && chatId === sender && canReply)
      ) {
        const messageId = await this.notify.postComment({
          chatId,
          publicNo: issue.publicNo,
          commentId: comment.id,
          body: comment.body,
          title: issue.category.orgName || issue.category.name,
          replyTo: group ? Number(meta.messageId) || undefined : undefined,
          canReply,
        });
        if (messageId) {
          delivery = group ? "group" : "bot";
          if (canReply)
            await this.prisma.commentPost.create({
              data: { chatId, messageId, senderId: sender, commentId: comment.id },
            });
        }
      }
      // Mirror public clarifying question on group-originated appeals into the author's active bot chat too.
      if (group) {
        const botTarget = await this.resolveActiveBotChat(issue);
        if (botTarget?.chatId) {
          const origText =
            typeof meta.originalText === "string" && meta.originalText.trim()
              ? meta.originalText.trim()
              : issue.body;
          const grpTitle = typeof meta.groupTitle === "string" ? meta.groupTitle : null;
          const botMessageId = await this.notify.postComment({
            chatId: botTarget.chatId,
            publicNo: issue.publicNo,
            commentId: comment.id,
            body: comment.body,
            title: issue.category.orgName || issue.category.name,
            originalMessage: origText,
            groupTitle: grpTitle,
            canReply: true,
          });
          if (botMessageId) {
            await this.prisma.commentPost
              .create({
                data: {
                  chatId: botTarget.chatId,
                  messageId: botMessageId,
                  senderId: botTarget.chatId,
                  commentId: comment.id,
                },
              })
              .catch(() => undefined);
            if (delivery === "failed") delivery = "bot";
          }
        }
      }
    }
    await this.prisma.issueComment.update({ where: { id: comment.id }, data: { delivery } });
    return { ...comment, delivery };
  }

  async recordCitizenVerification(dto: CitizenVerifyDto) {
    const issue = await this.prisma.issue.findUnique({
      where: { id: dto.issueId },
      select: {
        id: true,
        publicNo: true,
        status: true,
        source: true,
        sourceMeta: true,
        authorChatId: true,
        citizenId: true,
        citizenVerifyStatus: true,
        resolution: true,
        operatorTask: true,
        category: { select: { name: true, orgName: true } },
        mahalla: { select: { districtId: true } },
        citizen: { select: { id: true, telegramId: true } },
      },
    });
    if (!issue) throw new NotFoundException("Murojaat topilmadi");

    const meta =
      issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
        ? (issue.sourceMeta as Record<string, unknown>)
        : null;
    const senderTgId = typeof meta?.senderTgId === "string" ? meta.senderTgId.trim() : "";
    const isAuthor =
      issue.citizen?.telegramId === dto.telegramId ||
      issue.authorChatId === dto.telegramId ||
      (senderTgId && senderTgId === dto.telegramId);
    if (!isAuthor) {
      throw new ForbiddenException("Faqat murojaat muallifi tasdiqlay oladi");
    }

    if (issue.status !== IssueStatus.resolved) {
      return {
        ok: false,
        alreadyHandled: true,
        status: issue.status,
        publicNo: issue.publicNo,
        message: "Bu murojaat hozir qayta ko‘rib chiqilmoqda yoki ochiq holatda.",
      };
    }

    if (!dto.confirmed && issue.operatorTask === "recheck") {
      return {
        ok: false,
        alreadyHandled: true,
        status: "disputed",
        publicNo: issue.publicNo,
        message: "E’tirozingiz allaqachon viloyat ma’muriyatiga (admin) tekshiruv uchun yuborilgan.",
      };
    }

    if (!dto.confirmed && (issue.citizenVerifyStatus === "confirmed" || issue.citizenVerifyStatus === "admin_closed")) {
      return {
        ok: false,
        alreadyHandled: true,
        status: issue.citizenVerifyStatus,
        publicNo: issue.publicNo,
        message: "Bu murojaat bo‘yicha yakuniy qaror qabul qilingan.",
      };
    }

    if (dto.confirmed && issue.citizenVerifyStatus === "confirmed") {
      return {
        ok: true,
        alreadyHandled: true,
        status: "confirmed",
        publicNo: issue.publicNo,
        message: "✅ Murojaatingiz allaqachon tasdiqlangan.",
      };
    }

    const now = new Date();
    const cleanNote = dto.note?.trim() || null;

    if (dto.confirmed) {
      await this.prisma.issue.update({
        where: { id: issue.id },
        data: {
          citizenVerifyStatus: "confirmed",
          citizenVerifiedAt: now,
          citizenVerifyNote: cleanNote,
        },
      });
      await this.prisma.issueComment.create({
        data: {
          issueId: issue.id,
          citizenId: issue.citizenId,
          isPublic: false,
          delivery: "privateReply",
          body: cleanNote
            ? `✅ Fuqaro bot orqali muammo hal qilinganini tasdiqladi: ${cleanNote}`
            : "✅ Fuqaro bot orqali muammo hal qilinganini tasdiqladi.",
        },
      });
      this.logger.log(`[AUDIT] issue.citizen_confirmed issueId=${issue.id} publicNo=${issue.publicNo}`);
      return {
        ok: true,
        status: "confirmed",
        publicNo: issue.publicNo,
        message: "✅ Tasdiqlaganingiz uchun rahmat! Murojaatingiz muvaffaqiyatli yopildi.",
      };
    }

    const disputeReason = cleanNote || "Fuqaro muammo amalda hal bo‘lmaganini bildirdi";

    // Optionally save a dispute photo/video sent by citizen in Telegram bot.
    if (dto.fileId && env.botToken) {
      try {
        const gfRes = await fetch(`https://api.telegram.org/bot${env.botToken}/getFile`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ file_id: dto.fileId }),
          signal: AbortSignal.timeout(15_000),
        });
        const gfJson = (await gfRes.json()) as {
          ok?: boolean;
          result?: { file_path?: string; file_size?: number };
        };
        if (gfJson?.ok && gfJson.result?.file_path && (gfJson.result.file_size ?? 0) <= MAX_FILE_SIZE) {
          const dlRes = await fetch(
            `https://api.telegram.org/file/bot${env.botToken}/${gfJson.result.file_path}`,
            { signal: AbortSignal.timeout(45_000) },
          );
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer());
            const saved = await this.uploads.save({ buffer: buf, size: buf.length }, ["photo", "video"]);
            const ref = this.uploads.resolveToken(saved.token);
            if (ref) {
              await this.prisma.issueAttachment.create({
                data: {
                  issueId: issue.id,
                  kind: ref.kind,
                  path: ref.path,
                  mimeType: ref.mime,
                  size: ref.size,
                  originalName: ref.originalName,
                  purpose: "citizen_dispute",
                },
              });
            }
          }
        }
      } catch (err) {
        this.logger.warn(`Dispute media yuklanmadi (${issue.publicNo}): ${(err as Error).message}`);
      }
    }

    await this.prisma.issue.update({
      where: { id: issue.id },
      data: {
        citizenVerifyStatus: "disputed",
        citizenVerifiedAt: now,
        citizenVerifyNote: disputeReason,
        operatorTask: "recheck",
        operatorToken: randomUUID(),
        operatorReason: disputeReason,
        operatorRequester: null,
        operatorRequestedAt: now,
      },
    });
    await this.prisma.issueComment.create({
      data: {
        issueId: issue.id,
        citizenId: issue.citizenId,
        isPublic: false,
        delivery: "privateReply",
        body: `❌ Fuqaro muammo hal bo‘lmaganini bildirdi (admin qayta tekshiruviga yuborildi): ${disputeReason}`,
      },
    });

    this.logger.log(`[AUDIT] issue.citizen_disputed issueId=${issue.id} publicNo=${issue.publicNo}`);
    void this.notify
      .notifyAdminsApproval({
        districtId: issue.mahalla?.districtId,
        kind: "recheck",
        issueId: issue.id,
        directionName: issue.category.orgName || issue.category.name,
        itemLabel: issue.publicNo,
        reason: disputeReason,
      })
      .catch(() => undefined);

    return {
      ok: true,
      status: "disputed",
      publicNo: issue.publicNo,
      message:
        "🔄 E’tirozingiz qabul qilindi va viloyat ma’muriyatiga (admin) qayta tekshirish uchun yuborildi.",
    };
  }

  async openThread({ senderId, commentId }: import("./dto/issues.dto").OpenThreadDto) {
    const post = await this.prisma.commentPost.findFirst({
      where: { senderId, commentId, chatId: { startsWith: "-" } },
      include: {
        comment: {
          include: {
            issue: { select: { publicNo: true, category: { select: { orgName: true, name: true } } } },
          },
        },
      },
    });
    if (!post || !post.comment.isPublic) return { matched: false };
    const { issue, body } = post.comment;
    const messageId = await this.notify.postComment({
      chatId: senderId,
      publicNo: issue.publicNo,
      body,
      commentId,
      title: issue.category.orgName || issue.category.name,
      privatePrompt: true,
      canReply: true,
    });
    if (!messageId) return { matched: false };
    await this.prisma.commentPost.create({ data: { chatId: senderId, messageId, senderId, commentId } });
    return { matched: true };
  }

  async receiveReply(dto: import("./dto/issues.dto").CitizenReplyDto) {
    const { chatId, senderId, replyTo, messageId } = dto;
    const post = await this.prisma.commentPost.findUnique({
      where: { chatId_messageId: { chatId, messageId: replyTo } },
      include: {
        comment: {
          include: { issue: { select: { id: true, publicNo: true, citizenId: true, assigneeId: true } } },
        },
      },
    });
    if (!post || !post.comment.isPublic || post.senderId !== senderId || !dto.text.trim())
      return { matched: false };
    const { issue } = post.comment;
    const inserted = await this.prisma.issueComment.createMany({
      skipDuplicates: true,
      data: [
        {
          issueId: issue.id,
          citizenId: issue.citizenId,
          isPublic: false,
          body: dto.text.trim(),
          delivery: chatId === senderId ? "privateReply" : "groupReply",
          incomingKey: chatId + ":" + messageId,
          replyToId: post.commentId,
        },
      ],
    });
    if (inserted.count) {
      const recipient = issue.assigneeId ?? post.comment.userId;
      if (recipient)
        void this.notify.alertCitizenReply(issue.id, issue.publicNo, recipient).catch(() => undefined);
    }
    return { matched: true };
  }

  private async loadForWrite(id: string, scope: ScopeContext, allowPending=false) {
    const issue = await this.prisma.issue.findUnique({
      where: { id },
      select: {
        id: true,
        publicNo: true,
        title: true,
        status: true,
        priority: true,
        duplicateOfId: true,
        citizenVerifyStatus: true,
        rejectPending: true,
        operatorTask: true,
        replyDraft: true,
        replyReviewReason: true,
        replyRequester: true,
        aiReturnedDraft: true,
        aiReturnReason: true,
        aiReturnCount: true,
        aiReturnedAt: true,
        aiReturnedByUserId: true,
        body: true,
        updatedAt: true,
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
        category: {
          select: {
            name: true,
            orgName: true,
            slaHours: true,
            requireResolutionPhoto: true,
            resolutionProofMode: true,
          },
        },
        // ⚠️ MOBIL MUROJAATDA `authorChatId` NULL: javob fuqaroning
        // SHAXSIY chatiga (`citizen.telegramId`) boradi. Manzilni bir
        // joydan o'qiymiz — `replyChatId` ikkisidan mavjudini tanlaydi.
        citizen: { select: { telegramId: true, isBlocked: true, deletedAt: true } },
        mahalla: { select: { districtId: true, district: { select: { name: true } } } },
        attachments: {
          select: { id: true, kind: true, path: true, originalName: true, purpose: true, sha256: true },
        },
      },
    });
    if (!issue) throw new NotFoundException("Muammo topilmadi");

    this.assertScope(scope, issue.mahalla?.districtId ?? null, issue.mahallaId);
    if(issue.operatorTask && !allowPending) throw new ConflictException("Avval hudud operatori qarorini kuting");
    if (
      scope.role === "viewer" &&
      issue.assigneeId !== scope.userId &&
      !scope.assignedCategoryIds?.includes(issue.categoryId)
    )
      throw new ForbiddenException("Faqat o‘z yo‘nalishingizdagi murojaatga javob bera olasiz");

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
  private assertScope(scope: ScopeContext, districtId: string | null, mahallaId: string | null): void {
    if (isProvinceWide(scope)) return;

    // ⚠️ HUDUDI QO'YILMAGAN MUAMMO (botdan kelgani) — faqat VILOYAT
    // darajasida ko'rinadi: u qaysi tumanga tegishli ekani ma'lum
    // emas va "menikidir" deb qabul qilish boshqa tumanning ishiga
    // aralashish bo'lardi.
    if (mahallaId === null) {
      throw new ForbiddenException("Hududi belgilanmagan murojaat — viloyat darajasida ko'riladi");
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

function organizationLabel(category:{orgName:string|null;name:string}, district?:string) {
  const organization=category.orgName?.trim();
  if (!organization) return "Mas’ul tashkilot";
  if (!district) return organization;
  if (/^Shahar va tuman /i.test(organization)) return organization.replace(/^Shahar va tuman /i,district+" ");
  if (category.name==="Toza hudud" || category.name==="Ekologiya") return district+" · "+organization;
  return organization;
}
