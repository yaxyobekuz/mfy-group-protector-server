import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
} from "@nestjs/common";
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Length,
  Matches,
} from "class-validator";
import { CurrentUser, RequirePermissions, type RequestUser } from "../../common/decorators";
import { PrismaService } from "../../prisma/prisma.service";
import { IssueNotifyService } from "../issues/issue-notify.service";
import type { Prisma } from "@prisma/client";

class RequestReminder {
  @IsString() @Length(1, 80) categoryId!: string;
  @IsString() @Length(10, 3500) message!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @Matches(/^-\d+$/, { each: true })
  chatIds!: string[];
}
class ReviewReminder {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() @Length(1, 500) note?: string;
}
const targets = (districtId: string) => ({
  mahalla: { districtId },
  type: { in: ["group", "supergroup"] },
  isOfficial: true,
  status: { in: ["administrator", "member"] },
  leftAt: null,
});
const assigned = (districtId: string, userId: string) => ({
  districtId,
  userId,
  isActive: true,
  category: { isActive: true },
  user: {
    districtId,
    role: "viewer" as const,
    scopeKind: "district" as const,
    isArchived: false,
    isActive: true,
  },
});

@Controller("reminders")
export class ReminderController {
  constructor(
    private db: PrismaService,
    private notify: IssueNotifyService,
  ) {}
  private district(user: RequestUser, role: string) {
    if (user.role !== role || user.scopeKind !== "district" || !user.districtId)
      throw new ForbiddenException("Bu amal faqat o‘z hududingiz uchun ochiq");
    return user.districtId;
  }

  @Get()
  @RequirePermissions("signals.view")
  async list(@CurrentUser() user: RequestUser) {
    const review = user.role === "operator";
    const districtId = this.district(user, review ? "operator" : "viewer");
    if (review && !user.permissions.includes("broadcast.district_remind")) throw new ForbiddenException();
    const [groups, rules, items] = await Promise.all([
      this.db.telegramGroup.findMany({
        where: targets(districtId),
        select: { chatId: true, title: true, mahalla: { select: { name: true } } },
        orderBy: { title: "asc" },
      }),
      this.db.districtAssignee.findMany({
        where: assigned(districtId, user.id),
        select: { category: { select: { id: true, name: true, orgName: true } } },
      }),
      this.db.broadcast.findMany({
        where: {
          districtId,
          ...(review ? { reviewState: "pending" } : { createdBy: user.id, reviewState: { not: null } }),
        },
        orderBy: { createdAt: review ? "asc" : "desc" },
        take: review ? undefined : 50,
        select: {
          id: true,
          title: true,
          categoryId: true,
          chatIds: true,
          text: true,
          reviewState: true,
          reviewNote: true,
          createdAt: true,
          status: true,
          sent: true,
          failed: true,
          author: { select: { firstName: true, lastName: true } },
          district: { select: { name: true } },
        },
      }),
    ]);
    return { groups, categories: rules.map((r) => r.category), items };
  }

  private async validate(
    tx: Prisma.TransactionClient,
    districtId: string,
    userId: string,
    categoryId: string,
    chatIds: string[],
  ) {
    const rule = await tx.districtAssignee.findFirst({
      where: { ...assigned(districtId, userId), categoryId },
      include: { category: true },
    });
    if (
      !rule ||
      !chatIds.length ||
      (await tx.telegramGroup.count({ where: { ...targets(districtId), chatId: { in: chatIds } } })) !==
        chatIds.length
    )
      throw new ForbiddenException("Yo‘nalish yoki guruh hududga mos emas");
    return rule.category.orgName || rule.category.name;
  }

  @Post()
  @RequirePermissions("signals.view")
  async request(@Body() dto: RequestReminder, @CurrentUser() user: RequestUser) {
    const districtId = this.district(user, "viewer");
    if (dto.message.trim().length < 10) throw new BadRequestException("Kamida 10 ta belgi yozing");
    const item = await this.db.$transaction(async (tx) => {
      const title = await this.validate(tx, districtId, user.id, dto.categoryId, dto.chatIds);
      const text = "📢 " + title + "\n\n" + dto.message.trim();
      return tx.broadcast.create({
        data: {
          title,
          categoryId: dto.categoryId,
          chatIds: dto.chatIds,
          districtId,
          text,
          audience: "chats",
          mode: "text",
          status: "draft",
          reviewState: "pending",
          createdBy: user.id,
          via: "panel",
        },
        select: { id: true, title: true, text: true },
      });
    });
    void this.notify.notifyDistrictOperatorsApproval({
      districtId,
      kind: "reminder",
      broadcastId: item.id,
      requesterUserId: user.id,
      directionName: item.title,
      reason: dto.message.trim(),
      itemLabel: dto.chatIds.length + " ta guruh",
    });
    return { id: item.id };
  }

  @Post(":id/review")
  @RequirePermissions("broadcast.district_remind")
  async review(@Param("id") id: string, @Body() dto: ReviewReminder, @CurrentUser() user: RequestUser) {
    const districtId = this.district(user, "operator");
    if (!dto.approve && (dto.note?.trim().length ?? 0) < 5)
      throw new BadRequestException("Qaytarish sababini yozing");
    const result = await this.db.$transaction(async (tx) => {
      const where = {
        id,
        districtId,
        status: "draft" as const,
        reviewState: "pending",
        createdBy: { not: user.id },
      };
      const item = await tx.broadcast.findFirst({ where });
      if (!item || !item.categoryId) throw new ConflictException("So‘rov topilmadi yoki ko‘rib chiqilgan");
      if (dto.approve) {
        const title = await this.validate(tx, districtId, item.createdBy, item.categoryId, item.chatIds);
        if (title !== item.title) throw new ConflictException("Tashkilot o‘zgargan. Tuzatishga qaytaring");
      }
      const now = new Date();
      const change = await tx.broadcast.updateMany({
        where,
        data: {
          reviewedAt: now,
          reviewedBy: user.id,
          reviewNote: dto.approve ? null : dto.note!.trim(),
          ...(dto.approve
            ? { status: "scheduled", scheduledAt: now, reviewState: "approved" }
            : { status: "cancelled", cancelledAt: now, reviewState: "returned" }),
        },
      });
      if (!change.count) throw new ConflictException("So‘rov ko‘rib chiqilgan");
      return item;
    });
    void this.notify.clearApprovalBotMessages("reminder", id).catch(() => undefined);
    if (!dto.approve)
      void this.notify.notifyStaffReturned({
        requesterUserId: result.createdBy,
        kind: "reminder",
        label: result.title ?? "Eslatma",
        note: dto.note!.trim(),
        linkPath: "/broadcasts",
      });
    return { id };
  }
}
