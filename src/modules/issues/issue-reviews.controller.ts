import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { IsBoolean, IsString, Length, IsOptional } from "class-validator";
import type { Prisma } from "@prisma/client";
import { CurrentUser, RequirePermissions, type RequestUser } from "../../common/decorators";
import { PrismaService } from "../../prisma/prisma.service";
import { IssueNotifyService } from "./issue-notify.service";

class TransferRequest {
  @IsString() @Length(1, 80) categoryId!: string;
  @IsString() @Length(5, 1500) reason!: string;
}
class Decision {
  @IsString() @Length(1, 80) token!: string;
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() @Length(0, 1500) note?: string;
}
const pending = {
  operatorTask: null,
  operatorReason: null,
  operatorToken: null,
  operatorRequester: null,
  operatorTargetId: null,
  operatorRequestedAt: null,
};

@Controller("issue-reviews")
export class IssueReviewsController {
  constructor(
    private db: PrismaService,
    private notify: IssueNotifyService,
  ) {}
  private district(u: RequestUser, role: string) {
    if (u.role !== role || u.scopeKind !== "district" || !u.districtId)
      throw new ForbiddenException("Faqat tegishli hudud uchun");
    return u.districtId;
  }
  private async rule(tx: Prisma.TransactionClient, districtId: string, categoryId: string) {
    const rule = await tx.districtAssignee.findFirst({
      where: {
        districtId,
        categoryId,
        isActive: true,
        category: { isActive: true },
        user: { isActive: true, isArchived: false, scopeKind: "district", districtId },
      },
      select: { userId: true, category: { select: { name: true } } },
    });
    if (!rule) throw new BadRequestException("Bu hududda faol mas’ul topilmadi");
    return rule;
  }
  @Post(":id/transfer")
  @RequirePermissions("issues.resolve")
  async transfer(@Param("id") id: string, @Body() dto: TransferRequest, @CurrentUser() user: RequestUser) {
    const districtId = this.district(user, "viewer");
    const reason = dto.reason.trim();
    if (reason.length < 5) throw new BadRequestException("Sababni yozing");
    const info = await this.db.$transaction(async (tx) => {
      const issue = await tx.issue.findFirst({
        where: { id, mahalla: { districtId }, assigneeId: user.id },
        include: { category: { select: { name: true } } },
      });
      if (!issue)
        throw new ForbiddenException("Faqat o‘zingizga biriktirilgan murojaatni o‘tkazishingiz mumkin");
      if (dto.categoryId === issue.categoryId) throw new BadRequestException("Boshqa yo‘nalish tanlang");
      const rule = await this.rule(tx, districtId, dto.categoryId);
      if (rule.userId === user.id) throw new BadRequestException("Boshqa mas’ulni tanlang");
      const changed = await tx.issue.updateMany({
        where: {
          id,
          updatedAt: issue.updatedAt,
          operatorTask: null,
          status: { in: ["new", "in_progress"] },
          rejectPending: false,
          replyDraft: null,
        },
        data: {
          operatorTask: "transfer",
          operatorTargetId: dto.categoryId,
          operatorToken: randomUUID(),
          operatorReason: reason,
          operatorRequester: user.id,
          operatorRequestedAt: new Date(),
        },
      });
      if (!changed.count) throw new ConflictException("Murojaat yopilgan yoki qaror kutilmoqda");
      const label = issue.category.name + " → " + rule.category.name;
      await tx.issueComment.create({
        data: {
          issueId: id,
          userId: user.id,
          body: "Yo‘nalishni o‘zgartirish so‘rovi · " + label + " · " + reason,
        },
      });
      return { label, publicNo: issue.publicNo };
    });
    void this.notify.notifyDistrictOperatorsApproval({
      districtId,
      kind: "transfer",
      issueId: id,
      requesterUserId: user.id,
      directionName: info.label,
      itemLabel: info.publicNo,
      reason,
    });
    return { id };
  }
  @Get()
  @RequirePermissions("issues.assign")
  async queue(@CurrentUser() user: RequestUser, @Query("districtId") queryDistrictId?: string) {
    const isAdmin = user.role === "admin" || user.role === "owner";
    let where: Prisma.IssueWhereInput;

    if (isAdmin) {
      const effectiveDistrict =
        user.scopeKind === "province" ? queryDistrictId?.trim() || undefined : user.districtId ?? undefined;
      where = {
        operatorTask: "recheck",
        ...(effectiveDistrict ? { mahalla: { districtId: effectiveDistrict } } : {}),
      };
    } else {
      const districtId = this.district(user, "operator");
      where = { mahalla: { districtId }, operatorTask: "transfer" };
    }

    const rows = await this.db.issue.findMany({
      where,
      orderBy: { operatorRequestedAt: "asc" },
      select: {
        id: true,
        publicNo: true,
        title: true,
        body: true,
        sourceMeta: true,
        category: { select: { name: true } },
        mahalla: { select: { name: true, district: { select: { name: true } } } },
        operatorTask: true,
        operatorReason: true,
        operatorToken: true,
        operatorRequestedAt: true,
        operatorTargetId: true,
        resolution: true,
        groupReplySentAt: true,
        operatorRequester: true,
        citizenVerifyStatus: true,
        citizenVerifyNote: true,
        attachments: {
          select: { id: true, kind: true, path: true, purpose: true, originalName: true },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    const target = await this.db.issueCategory.findMany({
      where: { id: { in: rows.flatMap((r) => (r.operatorTargetId ? [r.operatorTargetId] : [])) } },
      select: { id: true, name: true },
    });
    const users = await this.db.user.findMany({
      where: { id: { in: rows.flatMap((r) => (r.operatorRequester ? [r.operatorRequester] : [])) } },
      select: { id: true, firstName: true, lastName: true },
    });
    return rows.map(({ sourceMeta, operatorTargetId, operatorRequester, ...r }) => {
      const original = (sourceMeta as Record<string, unknown> | null)?.originalText;
      const author = users.find((u) => u.id === operatorRequester);
      return {
        ...r,
        original: typeof original === "string" ? original : r.body,
        target: target.find((c) => c.id === operatorTargetId)?.name,
        requester: author ? [author.firstName, author.lastName].filter(Boolean).join(" ") : null,
      };
    });
  }
  @Post(":id/decision")
  @RequirePermissions("issues.assign")
  async decide(@Param("id") id: string, @Body() dto: Decision, @CurrentUser() user: RequestUser) {
    const isAdmin = user.role === "admin" || user.role === "owner";
    const isDistrictOperator = user.role === "operator" && user.scopeKind === "district" && Boolean(user.districtId);
    if (!isAdmin && !isDistrictOperator) {
      throw new ForbiddenException("Faqat ma'mur yoki hudud operatori qaror chiqara oladi");
    }
    const note = dto.note?.trim() || undefined;
    const result = await this.db.$transaction(async (tx) => {
      const issue = await tx.issue.findFirst({
        where: {
          id,
          operatorToken: dto.token,
          operatorTask: { not: null },
          ...(!isAdmin ? { mahalla: { districtId: user.districtId! } } : {}),
          ...(isAdmin && user.scopeKind === "district" && user.districtId
            ? { mahalla: { districtId: user.districtId } }
            : {}),
        },
        include: {
          category: { select: { name: true } },
          mahalla: { select: { districtId: true } },
        },
      });
      if (!issue || issue.operatorRequester === user.id)
        throw new ConflictException("So‘rov yangilangan yoki topilmadi");
      const transfer = issue.operatorTask === "transfer";
      if (!transfer && !isAdmin) {
        throw new ForbiddenException("Qayta tekshiruvni faqat viloyat ma'muri (admin) ko‘rib chiqadi");
      }
      if (transfer && !dto.approve && (!note || note.length < 5)) {
        throw new BadRequestException("Qaror sababini yozing");
      }
      const data: Prisma.IssueUncheckedUpdateManyInput = { ...pending };
      let audit = transfer ? "Yo‘nalish o‘zgartirilmadi" : "Admin murojaatni yopiq qoldirdi";
      let notify: string | null = null;
      if (dto.approve && transfer) {
        const districtId = issue.mahalla?.districtId;
        if (!districtId) throw new BadRequestException("Murojaat hududi belgilanmagan");
        if (
          !issue.operatorTargetId ||
          issue.rejectPending ||
          issue.replyDraft ||
          !["new", "in_progress"].includes(issue.status)
        )
          throw new ConflictException("Murojaat holati o‘zgargan");
        const categoryId = issue.operatorTargetId;
        const next = await this.rule(tx, districtId, categoryId);
        if (
          issue.signalGroupKey &&
          (await tx.groupSignal.findFirst({
            where: { groupKey: issue.signalGroupKey, categoryId, status: { not: "dismissed" } },
          }))
        )
          throw new ConflictException("Ushbu yo‘nalishda signal mavjud");
        data.categoryId = categoryId;
        data.assigneeId = next.userId;
        notify = next.userId;
        audit = "Operator tasdiqladi · " + issue.category.name + " → " + next.category.name;
        await tx.groupSignal.updateMany({ where: { issueId: id }, data: { categoryId, utilityKind: null } });
      } else if (dto.approve) {
        if (issue.operatorTask !== "recheck" || issue.status !== "resolved")
          throw new ConflictException("Murojaat holati o‘zgargan");
        data.status = issue.assigneeId ? "in_progress" : "new";
        data.resolution = null;
        data.reviewedAt = null;
        data.reviewedBy = null;
        data.groupReplySentAt = null;
        data.botNotifiedAt = null;
        data.citizenVerifyStatus = null;
        data.citizenVerifiedAt = null;
        data.citizenVerifyNote = null;
        notify = issue.assigneeId;
        audit = "Admin qayta ijroga qaytardi · Avvalgi javob · " + (issue.resolution ?? "");
      } else if (!transfer) {
        // Admin keeps the issue closed ("Yopiq qoldirish"):
        // Mark citizenVerifyStatus = "admin_closed" so neither group monitoring (incident.ts)
        // nor duplicate citizen bot clicks can bounce this resolved issue back into recheck.
        data.citizenVerifyStatus = "admin_closed";
        data.citizenVerifiedAt = new Date();
      }
      const updated = await tx.issue.updateMany({
        where: { id, updatedAt: issue.updatedAt, operatorToken: dto.token },
        data,
      });
      if (updated.count !== 1) throw new ConflictException("Qaror allaqachon qabul qilingan");
      const commentParts = [audit, issue.operatorReason?.trim(), note].filter(Boolean);
      await tx.issueComment.create({
        data: {
          issueId: id,
          userId: user.id,
          body: commentParts.join("\n"),
        },
      });
      return {
        notify,
        requester: issue.operatorRequester,
        publicNo: issue.publicNo,
        kind: (transfer ? "transfer" : "recheck") as "transfer" | "recheck",
        recheckReason: issue.operatorReason?.trim() || null,
      };
    });
    void this.notify.clearApprovalBotMessages(result.kind, id).catch(() => undefined);
    if (result.notify) {
      if (result.kind === "recheck" && dto.approve && note) {
        void this.notify
          .notifyStaffReturned({
            kind: "recheck",
            requesterUserId: result.notify,
            label: result.publicNo,
            note,
            linkPath: "/issues/" + id,
          })
          .catch(() => undefined);
      } else {
        void this.notify.notifyStaffAssigned(id, user.id).catch(() => undefined);
      }
    }
    if (!dto.approve && result.kind === "transfer" && result.requester && note)
      void this.notify.notifyStaffReturned({
        kind: "transfer",
        requesterUserId: result.requester,
        label: result.publicNo,
        note,
        linkPath: "/issues/" + id,
      });
    return { id };
  }
}
