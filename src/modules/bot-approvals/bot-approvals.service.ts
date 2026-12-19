import * as path from "path";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { IssueStatus, SignalStatus, type Prisma } from "@prisma/client";
import { formatDateTimeUz } from "../../common/date.util";
import type { ScopeContext } from "../../common/scope.util";
import { sendMedia } from "../../common/telegram";
import { PrismaService } from "../../prisma/prisma.service";
import {
  buildQuickReturnButtons,
  CODE_TO_KIND,
  QUICK_RETURN_REASONS,
  type ApprovalCode,
  type ApprovalKind,
  type RenderedApprovalCard,
  type TelegramInlineButton,
} from "../issues/approval-card.util";
import { IssueNotifyService } from "../issues/issue-notify.service";
import { IssuesService } from "../issues/issues.service";
import { SignalsService } from "../signals/signals.service";
import { UPLOADS_DIR } from "../uploads/uploads.constants";

const CLOSED_ISSUE_STATUSES: IssueStatus[] = [IssueStatus.resolved, IssueStatus.rejected];

export type ApprovalQueueTab = "all" | "s" | "p" | "i" | "v" | "r";

export interface BotApprovalSummary {
  districtName: string;
  operatorName: string;
  counts: {
    signals: number;
    replies: number;
    issues: number;
    reviews: number;
    reminders: number;
    total: number;
  };
}

export interface BotApprovalQueueItem {
  tab: ApprovalQueueTab;
  index: number;
  total: number;
  card: RenderedApprovalCard | null;
}

export interface BotApprovalDecisionResult {
  ok: boolean;
  alreadyHandled?: boolean;
  statusLine: string;
  autoApprovedCount?: number;
  actorName: string;
  decidedAt: string;
  panelUrl: string | null;
}

const CLEAR_OPERATOR_TASK = {
  operatorTask: null,
  operatorReason: null,
  operatorToken: null,
  operatorRequester: null,
  operatorTargetId: null,
  operatorRequestedAt: null,
};

@Injectable()
export class BotApprovalsService {
  private readonly logger = new Logger(BotApprovalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly signals: SignalsService,
    private readonly issues: IssuesService,
    private readonly notify: IssueNotifyService,
  ) {}

  private async resolveOperator(telegramId: string) {
    const tgId = telegramId?.trim();
    if (!tgId || !/^\d{5,20}$/.test(tgId)) {
      throw new ForbiddenException("Telegram akkauntingiz xodim profiliga bog‘lanmagan (/xodim)");
    }

    const user = await this.prisma.user.findFirst({
      where: {
        telegramId: tgId,
        isActive: true,
        isArchived: false,
      },
      select: {
        id: true,
        username: true,
        firstName: true,
        lastName: true,
        role: true,
        scopeKind: true,
        districtId: true,
        permissions: true,
        viewCategoryId: true,
        district: { select: { name: true } },
      },
    });

    if (!user) {
      throw new ForbiddenException("Telegram akkauntingiz xodim profiliga bog‘lanmagan (/xodim)");
    }

    const isAdmin = user.role === "admin" || user.role === "owner";
    const isDistrictOperator = user.role === "operator" && user.scopeKind === "district" && Boolean(user.districtId);

    if (!isAdmin && !isDistrictOperator) {
      throw new ForbiddenException("Bu bo‘lim faqat administrator va tuman operatorlari uchun");
    }

    const scope: ScopeContext = {
      userId: user.id,
      role: user.role,
      scopeKind: user.scopeKind,
      districtId: user.districtId,
      permissions: user.permissions,
      viewCategoryId: user.viewCategoryId,
      assignedCategoryIds: [],
    };

    const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username;
    const effectiveDistrictId =
      isAdmin && user.scopeKind === "province" ? null : (user.districtId ?? null);
    return { user, scope, districtId: effectiveDistrictId, isAdmin, fullName };
  }

  private assertPermission(role: string, permissions: string[], required: string) {
    if (role === "owner") return;
    if (!permissions.includes(required)) {
      throw new ForbiddenException("Sizda bu tasdiqlash amali uchun ruxsat yo‘q");
    }
  }

  async summary(telegramId: string): Promise<BotApprovalSummary> {
    const { user, districtId, isAdmin, fullName } = await this.resolveOperator(telegramId);
    const canReviews = user.role === "owner" || user.permissions.includes("issues.assign");
    const canReminders = !isAdmin && user.permissions.includes("broadcast.district_remind");
    const mahallaWhere = districtId ? { mahalla: { districtId } } : {};

    const canSignals = user.role === "owner" || user.permissions.includes("signals.dismiss");
    const canRejects = user.role === "owner" || user.permissions.includes("issues.resolve");
    const groupMahallaWhere = districtId ? { group: { mahalla: { districtId } } } : {};

    const [signals, replies, issues, reviews, reminders] = await Promise.all([
      canSignals && (isAdmin || Boolean(districtId))
        ? this.prisma.groupSignal.count({
            where: {
              status: SignalStatus.dismiss_pending,
              ...groupMahallaWhere,
            },
          })
        : Promise.resolve(0),
      isAdmin
        ? this.prisma.issue.count({
            where: {
              ...mahallaWhere,
              replyDraft: { not: null },
              status: { notIn: CLOSED_ISSUE_STATUSES },
            },
          })
        : Promise.resolve(0),
      canRejects && (isAdmin || Boolean(districtId))
        ? this.prisma.issue.count({
            where: {
              ...mahallaWhere,
              rejectPending: true,
              status: { notIn: CLOSED_ISSUE_STATUSES },
            },
          })
        : Promise.resolve(0),
      canReviews
        ? this.prisma.issue.count({
            where: {
              ...mahallaWhere,
              operatorTask: isAdmin ? "recheck" : "transfer",
            },
          })
        : Promise.resolve(0),
      canReminders && districtId
        ? this.prisma.broadcast.count({
            where: {
              districtId,
              status: "draft",
              reviewState: "pending",
              createdBy: { not: user.id },
            },
          })
        : Promise.resolve(0),
    ]);

    return {
      districtName: user.district?.name ?? (isAdmin ? "Viloyat (Admin)" : "Tuman"),
      operatorName: fullName,
      counts: {
        signals,
        replies,
        issues,
        reviews,
        reminders,
        total: signals + replies + issues + reviews + reminders,
      },
    };
  }

  async getQueueItem(
    telegramId: string,
    rawTab?: string,
    rawOffset?: number,
  ): Promise<BotApprovalQueueItem> {
    const { user, districtId, isAdmin } = await this.resolveOperator(telegramId);
    const tab: ApprovalQueueTab =
      rawTab === "s" || rawTab === "p" || rawTab === "i" || rawTab === "v" || rawTab === "r"
        ? rawTab
        : "all";
    const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.floor(rawOffset!) : 0);

    const canSignals = user.role === "owner" || user.permissions.includes("signals.dismiss");
    const canRejects = user.role === "owner" || user.permissions.includes("issues.resolve");
    const canReviews = user.role === "owner" || user.permissions.includes("issues.assign");
    const canReminders = !isAdmin && user.permissions.includes("broadcast.district_remind");
    const mahallaWhere = districtId ? { mahalla: { districtId } } : {};
    const groupMahallaWhere = districtId ? { group: { mahalla: { districtId } } } : {};

    type Ref = { kind: ApprovalKind; id: string; at: number };
    const refs: Ref[] = [];

    if (canSignals && (isAdmin || Boolean(districtId)) && (tab === "all" || tab === "s")) {
      const rows = await this.prisma.groupSignal.findMany({
        where: { status: SignalStatus.dismiss_pending, ...groupMahallaWhere },
        orderBy: { dismissRequestedAt: "asc" },
        take: 100,
        select: { id: true, dismissRequestedAt: true, createdAt: true },
      });
      for (const r of rows) {
        refs.push({ kind: "signal", id: r.id, at: (r.dismissRequestedAt ?? r.createdAt).getTime() });
      }
    }

    if (isAdmin && (tab === "all" || tab === "p")) {
      const rows = await this.prisma.issue.findMany({
        where: {
          ...mahallaWhere,
          replyDraft: { not: null },
          status: { notIn: CLOSED_ISSUE_STATUSES },
        },
        orderBy: { updatedAt: "asc" },
        take: 100,
        select: { id: true, updatedAt: true },
      });
      for (const r of rows) {
        refs.push({ kind: "reply", id: r.id, at: r.updatedAt.getTime() });
      }
    }

    if (canRejects && (isAdmin || Boolean(districtId)) && (tab === "all" || tab === "i")) {
      const rows = await this.prisma.issue.findMany({
        where: {
          ...mahallaWhere,
          rejectPending: true,
          status: { notIn: CLOSED_ISSUE_STATUSES },
        },
        orderBy: { rejectRequestedAt: "asc" },
        take: 100,
        select: { id: true, rejectRequestedAt: true, updatedAt: true },
      });
      for (const r of rows) {
        refs.push({ kind: "issue", id: r.id, at: (r.rejectRequestedAt ?? r.updatedAt).getTime() });
      }
    }

    if ((tab === "all" || tab === "v") && canReviews) {
      const rows = await this.prisma.issue.findMany({
        where: {
          ...mahallaWhere,
          operatorTask: isAdmin ? "recheck" : "transfer",
        },
        orderBy: { operatorRequestedAt: "asc" },
        take: 100,
        select: { id: true, operatorTask: true, operatorRequestedAt: true, updatedAt: true },
      });
      for (const r of rows) {
        const kind: ApprovalKind = r.operatorTask === "transfer" ? "transfer" : "recheck";
        refs.push({ kind, id: r.id, at: (r.operatorRequestedAt ?? r.updatedAt).getTime() });
      }
    }

    if (districtId && (tab === "all" || tab === "r") && canReminders) {
      const rows = await this.prisma.broadcast.findMany({
        where: {
          districtId,
          status: "draft",
          reviewState: "pending",
          createdBy: { not: user.id },
        },
        orderBy: { createdAt: "asc" },
        take: 100,
        select: { id: true, createdAt: true },
      });
      for (const r of rows) {
        refs.push({ kind: "reminder", id: r.id, at: r.createdAt.getTime() });
      }
    }

    if (tab === "all") {
      refs.sort((a, b) => a.at - b.at);
    }

    if (refs.length === 0) {
      return { tab, index: 0, total: 0, card: null };
    }

    const safeIndex = Math.min(offset, refs.length - 1);
    const picked = refs[safeIndex]!;
    const card = await this.notify.loadApprovalCard(picked.kind, picked.id);

    return {
      tab,
      index: safeIndex,
      total: refs.length,
      card,
    };
  }

  async getCard(
    telegramId: string,
    code: ApprovalCode,
    id: string,
  ): Promise<{ card: RenderedApprovalCard | null; quickReturnButtons: TelegramInlineButton[][] }> {
    const { districtId } = await this.resolveOperator(telegramId);
    const kind = CODE_TO_KIND[code];
    if (!kind) throw new BadRequestException("Noto‘g‘ri so‘rov turi");

    await this.assertEntityInDistrict(kind, id, districtId);
    const card = await this.notify.loadApprovalCard(kind, id);
    return {
      card,
      quickReturnButtons: buildQuickReturnButtons(code, id),
    };
  }

  private async assertEntityInDistrict(kind: ApprovalKind, id: string, districtId: string | null) {
    if (!districtId) return;
    if (kind === "signal") {
      const s = await this.prisma.groupSignal.findUnique({
        where: { id },
        select: { group: { select: { mahalla: { select: { districtId: true } } } } },
      });
      if (!s) return;
      if (s.group.mahalla?.districtId !== districtId) {
        throw new ForbiddenException("Bu signal sizning hududingizda emas");
      }
      return;
    }
    if (kind === "reminder") {
      const b = await this.prisma.broadcast.findUnique({
        where: { id },
        select: { districtId: true },
      });
      if (!b) return;
      if (b.districtId !== districtId) {
        throw new ForbiddenException("Bu eslatma sizning hududingizda emas");
      }
      return;
    }
    const issue = await this.prisma.issue.findUnique({
      where: { id },
      select: { mahalla: { select: { districtId: true } } },
    });
    if (!issue) return;
    if (issue.mahalla?.districtId !== districtId) {
      throw new ForbiddenException("Bu murojaat sizning hududingizda emas");
    }
  }

  async trackMessage(telegramId: string, code: ApprovalCode, id: string, messageId: string) {
    const kind = CODE_TO_KIND[code];
    if (!kind || !id || !messageId) return { ok: false };
    await this.notify.trackApprovalBotMessage(kind, id, telegramId, messageId);
    return { ok: true };
  }

  async decide(input: {
    telegramId: string;
    code: ApprovalCode;
    id: string;
    action: "approve" | "approve_shared" | "reroute" | "return";
    quickReasonIndex?: number;
    note?: string;
    messageId?: string;
  }): Promise<BotApprovalDecisionResult> {
    const { user, scope, districtId, isAdmin, fullName } = await this.resolveOperator(input.telegramId);
    const kind = CODE_TO_KIND[input.code];
    if (!kind) throw new BadRequestException("Noto‘g‘ri so‘rov turi");

    // Preserve the exact clicked bot card (bot will edit it in place), while clearing all other tracked copies.
    if (input.messageId) {
      await this.prisma.approvalBotMessage
        .deleteMany({
          where: {
            kind,
            itemId: input.id,
            chatId: input.telegramId,
            messageId: input.messageId,
          },
        })
        .catch(() => undefined);
    }

    const nowLabel = formatDateTimeUz(new Date());
    let resolvedNote = input.note?.trim() ?? "";
    if (
      input.action === "return" &&
      !resolvedNote &&
      typeof input.quickReasonIndex === "number"
    ) {
      const preset = QUICK_RETURN_REASONS[input.code]?.[input.quickReasonIndex];
      if (preset) resolvedNote = preset.full;
    }

    const panelUrl =
      kind === "signal"
        ? "https://admin.e-murojaat.org/approvals?tab=signals"
        : kind === "reminder"
          ? "https://admin.e-murojaat.org/approvals?tab=reminders"
          : `https://admin.e-murojaat.org/issues/${encodeURIComponent(input.id)}`;

    try {
      if (kind === "signal") {
        this.assertPermission(user.role, user.permissions, "signals.dismiss");
        if (input.action === "reroute") {
          const res = await this.signals.approveReroute(input.id, {}, scope);
          return {
            ok: true,
            statusLine: res.mergedDuplicate
              ? `✅ Takroriy signal yopildi («${res.categoryName}» yo‘nalishida allaqachon mavjud) · ${fullName} · ${nowLabel}`
              : `🔀 Yo‘nalish o‘zgartirildi → ${res.categoryName} · ${fullName} · ${nowLabel}`,
            actorName: fullName,
            decidedAt: nowLabel,
            panelUrl,
          };
        }
        if (input.action === "approve") {
          await this.signals.approveDismiss(input.id, scope);
          return {
            ok: true,
            statusLine: `✅ Tasdiqlandi (Muammo emas) · ${fullName} · ${nowLabel}`,
            actorName: fullName,
            decidedAt: nowLabel,
            panelUrl,
          };
        }
        if (resolvedNote.length < 5) {
          throw new BadRequestException("Qaytarish sababi kamida 5 ta belgidan iborat bo‘lishi kerak");
        }
        await this.signals.returnDismiss(input.id, resolvedNote, scope);
        return {
          ok: true,
          statusLine: `↩️ Qaytarildi (Yangi) · ${fullName} · ${nowLabel}\nIzoh: ${resolvedNote}`,
          actorName: fullName,
          decidedAt: nowLabel,
          panelUrl,
        };
      }

      if (kind === "reply") {
        if (!isAdmin) {
          throw new ForbiddenException("Javoblarni faqat viloyat ma'muri (admin) tasdiqlaydi");
        }
        this.assertPermission(user.role, user.permissions, "issues.resolve");
        const issue = await this.prisma.issue.findUnique({
          where: { id: input.id },
          select: {
            id: true,
            status: true,
            replyDraft: true,
            mahalla: { select: { districtId: true } },
          },
        });
        if (!issue || !issue.replyDraft || CLOSED_ISSUE_STATUSES.includes(issue.status)) {
          return {
            ok: false,
            alreadyHandled: true,
            statusLine: "ℹ️ Bu javob allaqachon ko‘rib chiqilgan.",
            actorName: fullName,
            decidedAt: nowLabel,
            panelUrl,
          };
        }
        if (districtId && issue.mahalla?.districtId !== districtId) {
          throw new ForbiddenException("Bu murojaat sizning hududingizda emas");
        }

        if (input.action === "approve" || input.action === "approve_shared") {
          const allowForAllMfy = input.action === "approve_shared";
          const resolved = await this.issues.resolve(
            input.id,
            {
              resolution: issue.replyDraft,
              approveDraft: issue.replyDraft,
              rejected: false,
              allowForAllMfy,
            },
            scope,
          );
          const autoApprovedCount =
            resolved && typeof resolved === "object" && "autoApprovedCount" in resolved
              ? Number((resolved as { autoApprovedCount?: number }).autoApprovedCount ?? 0)
              : 0;
          const statusLine = allowForAllMfy
            ? `🌐 Tasdiqlandi + 24 soatga barcha MFY uchun ruxsat berildi${
                autoApprovedCount > 0 ? ` (+${autoApprovedCount} ta o‘xshash javob ham yuborildi)` : ""
              } · ${fullName} · ${nowLabel}`
            : `✅ Javob tasdiqlandi va yuborildi · ${fullName} · ${nowLabel}`;
          return {
            ok: true,
            statusLine,
            autoApprovedCount,
            actorName: fullName,
            decidedAt: nowLabel,
            panelUrl,
          };
        }

        if (resolvedNote.length < 5) {
          throw new BadRequestException("Qaytarish sababi kamida 5 ta belgidan iborat bo‘lishi kerak");
        }
        await this.issues.returnReply(input.id, resolvedNote, scope);
        return {
          ok: true,
          statusLine: `↩️ Javob ijrochiga qaytarildi · ${fullName} · ${nowLabel}\nIzoh: ${resolvedNote}`,
          actorName: fullName,
          decidedAt: nowLabel,
          panelUrl,
        };
      }

      if (kind === "issue") {
        this.assertPermission(user.role, user.permissions, "issues.resolve");
        if (input.action === "approve") {
          await this.issues.approveReject(input.id, scope);
          return {
            ok: true,
            statusLine: `✅ Rad etish tasdiqlandi · ${fullName} · ${nowLabel}`,
            actorName: fullName,
            decidedAt: nowLabel,
            panelUrl,
          };
        }
        if (resolvedNote.length < 5) {
          throw new BadRequestException("Qaytarish sababi kamida 5 ta belgidan iborat bo‘lishi kerak");
        }
        await this.issues.returnReject(input.id, resolvedNote, scope);
        return {
          ok: true,
          statusLine: `↩️ Murojaat ishga qaytarildi · ${fullName} · ${nowLabel}\nIzoh: ${resolvedNote}`,
          actorName: fullName,
          decidedAt: nowLabel,
          panelUrl,
        };
      }

      if (kind === "transfer" || kind === "recheck") {
        if (kind === "recheck" && !isAdmin) {
          throw new ForbiddenException("Qayta tekshiruvni faqat viloyat ma'muri (admin) ko‘rib chiqadi");
        }
        this.assertPermission(user.role, user.permissions, "issues.assign");
        const approve = input.action === "approve";
        if (kind === "transfer" && !approve && resolvedNote.length < 5) {
          throw new BadRequestException("Qaror sababi kamida 5 ta belgidan iborat bo‘lishi kerak");
        }

        const result = await this.prisma.$transaction(async (tx) => {
          const issue = await tx.issue.findFirst({
            where: {
              id: input.id,
              ...(districtId ? { mahalla: { districtId } } : {}),
              operatorTask: kind,
            },
            include: {
              category: { select: { name: true } },
              mahalla: { select: { districtId: true } },
            },
          });
          if (!issue || !issue.operatorToken) {
            return { alreadyHandled: true as const };
          }
          if (issue.operatorRequester && issue.operatorRequester === user.id) {
            throw new ForbiddenException("O‘zingiz yuborgan so‘rovni tasdiqlay olmaysiz");
          }

          const transfer = issue.operatorTask === "transfer";
          const data: Prisma.IssueUncheckedUpdateManyInput = { ...CLEAR_OPERATOR_TASK };
          let audit = transfer ? "Yo‘nalish o‘zgartirilmadi" : "Admin murojaatni yopiq qoldirdi";
          let notifyUserId: string | null = null;
          let targetName = "";

          if (approve && transfer) {
            const issueDistrictId = issue.mahalla?.districtId;
            if (!issueDistrictId) throw new BadRequestException("Murojaat hududi belgilanmagan");
            if (
              !issue.operatorTargetId ||
              issue.rejectPending ||
              issue.replyDraft ||
              !["new", "in_progress"].includes(issue.status)
            ) {
              throw new ConflictException("Murojaat holati o‘zgargan");
            }
            const categoryId = issue.operatorTargetId;
            const nextRule = await tx.districtAssignee.findFirst({
              where: {
                districtId: issueDistrictId,
                categoryId,
                isActive: true,
                category: { isActive: true },
                user: { isActive: true, isArchived: false, scopeKind: "district", districtId: issueDistrictId },
              },
              select: { userId: true, category: { select: { name: true } } },
            });
            if (!nextRule) throw new BadRequestException("Bu hududda faol mas’ul topilmadi");
            if (
              issue.signalGroupKey &&
              (await tx.groupSignal.findFirst({
                where: { groupKey: issue.signalGroupKey, categoryId, status: { not: "dismissed" } },
              }))
            ) {
              throw new ConflictException("Ushbu yo‘nalishda signal mavjud");
            }
            data.categoryId = categoryId;
            data.assigneeId = nextRule.userId;
            notifyUserId = nextRule.userId;
            targetName = nextRule.category.name;
            audit = `Operator tasdiqladi · ${issue.category.name} → ${nextRule.category.name}`;
            await tx.groupSignal.updateMany({ where: { issueId: input.id }, data: { categoryId, utilityKind: null } });
          } else if (approve) {
            if (issue.operatorTask !== "recheck" || issue.status !== "resolved") {
              throw new ConflictException("Murojaat holati o‘zgargan");
            }
            data.status = issue.assigneeId ? "in_progress" : "new";
            data.resolution = null;
            data.reviewedAt = null;
            data.reviewedBy = null;
            data.groupReplySentAt = null;
            data.botNotifiedAt = null;
            data.citizenVerifyStatus = null;
            data.citizenVerifiedAt = null;
            data.citizenVerifyNote = null;
            notifyUserId = issue.assigneeId;
            audit = "Admin qayta ijroga qaytardi · Avvalgi javob · " + (issue.resolution ?? "");
          } else if (!transfer) {
            data.citizenVerifyStatus = "admin_closed";
            data.citizenVerifiedAt = new Date();
          }

          const updated = await tx.issue.updateMany({
            where: { id: input.id, updatedAt: issue.updatedAt, operatorToken: issue.operatorToken },
            data,
          });
          if (updated.count !== 1) return { alreadyHandled: true as const };

          const commentParts = [audit, issue.operatorReason?.trim(), resolvedNote || undefined].filter(Boolean);
          await tx.issueComment.create({
            data: {
              issueId: input.id,
              userId: user.id,
              body: commentParts.join("\n"),
            },
          });

          return {
            alreadyHandled: false as const,
            notifyUserId,
            requester: issue.operatorRequester,
            publicNo: issue.publicNo,
            targetName,
          };
        });

        if (result.alreadyHandled) {
          return {
            ok: false,
            alreadyHandled: true,
            statusLine: "ℹ️ Bu so‘rov allaqachon ko‘rib chiqilgan.",
            actorName: fullName,
            decidedAt: nowLabel,
            panelUrl,
          };
        }

        if (result.notifyUserId) {
          void this.notify.notifyStaffAssigned(input.id, user.id).catch(() => undefined);
        }
        void this.notify.clearApprovalBotMessages(kind, input.id).catch(() => undefined);
        if (kind === "transfer" && !approve && result.requester && resolvedNote) {
          void this.notify.notifyStaffReturned({
            kind: "transfer",
            requesterUserId: result.requester,
            label: result.publicNo,
            note: resolvedNote,
            linkPath: "/issues/" + input.id,
          });
        }

        const statusLine =
          kind === "transfer"
            ? approve
              ? `✅ Yo‘nalish o‘zgartirildi → ${result.targetName} · ${fullName} · ${nowLabel}`
              : `↩️ O‘tkazish rad etildi · ${fullName} · ${nowLabel}\nIzoh: ${resolvedNote}`
            : approve
              ? `🔄 Murojaat ijroga qaytarildi · ${fullName} · ${nowLabel}`
              : `✅ Murojaat yopiq qoldirildi · ${fullName} · ${nowLabel}${resolvedNote ? `\nIzoh: ${resolvedNote}` : ""}`;

        return { ok: true, statusLine, actorName: fullName, decidedAt: nowLabel, panelUrl };
      }

      if (kind === "reminder") {
        if (!districtId) throw new ForbiddenException("Faqat tuman operatori eslatmalarni tasdiqlaydi");
        this.assertPermission(user.role, user.permissions, "broadcast.district_remind");
        const approve = input.action === "approve";
        if (!approve && resolvedNote.length < 5) {
          throw new BadRequestException("Qaytarish sababi kamida 5 ta belgidan iborat bo‘lishi kerak");
        }

        const result = await this.prisma.$transaction(async (tx) => {
          const where = {
            id: input.id,
            districtId,
            status: "draft" as const,
            reviewState: "pending",
            createdBy: { not: user.id },
          };
          const item = await tx.broadcast.findFirst({ where });
          if (!item || !item.categoryId) return { alreadyHandled: true as const };

          if (approve) {
            const rule = await tx.districtAssignee.findFirst({
              where: {
                districtId,
                userId: item.createdBy,
                categoryId: item.categoryId,
                isActive: true,
                category: { isActive: true },
                user: {
                  districtId,
                  role: "viewer",
                  scopeKind: "district",
                  isArchived: false,
                  isActive: true,
                },
              },
              include: { category: true },
            });
            const expectedTitle = rule ? rule.category.orgName || rule.category.name : null;
            const validGroups = item.chatIds.length
              ? await tx.telegramGroup.count({
                  where: {
                    mahalla: { districtId },
                    type: { in: ["group", "supergroup"] },
                    isOfficial: true,
                    status: { in: ["administrator", "member"] },
                    leftAt: null,
                    chatId: { in: item.chatIds },
                  },
                })
              : 0;
            if (!rule || validGroups !== item.chatIds.length) {
              throw new ForbiddenException("Yo‘nalish yoki guruh hududga mos emas");
            }
            if (expectedTitle !== item.title) {
              throw new ConflictException("Tashkilot o‘zgargan. Tuzatishga qaytaring");
            }
          }

          const now = new Date();
          const change = await tx.broadcast.updateMany({
            where,
            data: {
              reviewedAt: now,
              reviewedBy: user.id,
              reviewNote: approve ? null : resolvedNote,
              ...(approve
                ? { status: "scheduled", scheduledAt: now, reviewState: "approved" }
                : { status: "cancelled", cancelledAt: now, reviewState: "returned" }),
            },
          });
          if (!change.count) return { alreadyHandled: true as const };
          return { alreadyHandled: false as const, item };
        });

        if (result.alreadyHandled) {
          return {
            ok: false,
            alreadyHandled: true,
            statusLine: "ℹ️ Bu eslatma allaqachon ko‘rib chiqilgan.",
            actorName: fullName,
            decidedAt: nowLabel,
            panelUrl,
          };
        }

        if (!approve) {
          void this.notify.notifyStaffReturned({
            requesterUserId: result.item.createdBy,
            kind: "reminder",
            label: result.item.title ?? "Eslatma",
            note: resolvedNote,
            linkPath: "/broadcasts",
          });
        }
        void this.notify.clearApprovalBotMessages("reminder", input.id).catch(() => undefined);

        return {
          ok: true,
          statusLine: approve
            ? `✅ Eslatma tasdiqlandi va yuborishga qo‘yildi · ${fullName} · ${nowLabel}`
            : `↩️ Eslatma tuzatishga qaytarildi · ${fullName} · ${nowLabel}\nIzoh: ${resolvedNote}`,
          actorName: fullName,
          decidedAt: nowLabel,
          panelUrl,
        };
      }

      throw new BadRequestException("Qo‘llab-quvvatlanmaydigan so‘rov turi");
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof NotFoundException ||
        (error instanceof BadRequestException &&
          /allaqachon|kutilayotgan holatda emas|so'rovi yo'q|yopilgan/i.test(error.message))
      ) {
        return {
          ok: false,
          alreadyHandled: true,
          statusLine: `ℹ️ ${error.message}`,
          actorName: fullName,
          decidedAt: nowLabel,
          panelUrl,
        };
      }
      throw error;
    }
  }

  async sendIssueAttachments(telegramId: string, issueId: string): Promise<{ sent: number; total: number }> {
    const { districtId } = await this.resolveOperator(telegramId);
    const issue = await this.prisma.issue.findUnique({
      where: { id: issueId },
      select: {
        id: true,
        publicNo: true,
        mahalla: { select: { districtId: true } },
        attachments: {
          orderBy: { createdAt: "asc" },
          take: 10,
          select: { id: true, kind: true, path: true, originalName: true, purpose: true },
        },
      },
    });
    if (!issue) throw new NotFoundException("Murojaat topilmadi");
    if (districtId && issue.mahalla?.districtId !== districtId) {
      throw new ForbiddenException("Bu murojaat sizning hududingizda emas");
    }

    let sent = 0;
    for (let i = 0; i < issue.attachments.length; i++) {
      const att = issue.attachments[i]!;
      const absPath = path.resolve(UPLOADS_DIR, path.basename(att.path));
      const mediaType =
        att.kind === "video" ? "video" : att.kind === "document" ? "document" : "photo";
      const purposeLabel =
        att.purpose === "resolution"
          ? att.kind === "document"
            ? "📄 Ijrochi dalili (hujjat)"
            : "📷 Ijrochi dalili (natija)"
          : att.purpose === "citizen_dispute"
            ? "🚨 Fuqaro e’tirozi dalili"
            : "📎 Fuqaro fayli";
      const res = await sendMedia(telegramId, {
        mediaType,
        mediaPath: absPath,
        mediaName: att.originalName ?? att.path,
        caption: `${purposeLabel} · <b>${issue.publicNo}</b> (${i + 1}/${issue.attachments.length})`,
      });
      if (res.ok) sent += 1;
      else this.logger.warn(`Attachment send failed (${att.id}): ${res.description}`);
    }

    return { sent, total: issue.attachments.length };
  }
}
