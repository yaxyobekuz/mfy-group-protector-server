import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { IssueStatus, SignalStatus } from "@prisma/client";
import * as argon2 from "argon2";
import { PrismaService } from "../../prisma/prisma.service";

export interface BotStaffUser {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  role: string;
  scopeKind: string;
  districtName: string | null;
  pendingApprovalsCount?: number;
  assignedCategories: Array<{
    id: string;
    name: string;
    orgName: string | null;
  }>;
}

const MAX_FAILED_ATTEMPTS = 6;
const WINDOW_MS = 15 * 60 * 1000;

@Injectable()
export class BotStaffService {
  private readonly logger = new Logger(BotStaffService.name);
  private readonly failedAttempts = new Map<string, number[]>();

  constructor(private readonly prisma: PrismaService) {}

  private pruneAttempts(telegramId: string, now: number): number[] {
    const existing = this.failedAttempts.get(telegramId);
    if (!existing) return [];
    const fresh = existing.filter((ts) => now - ts < WINDOW_MS);
    if (fresh.length === 0) {
      this.failedAttempts.delete(telegramId);
    } else {
      this.failedAttempts.set(telegramId, fresh);
    }
    return fresh;
  }

  private recordFailure(telegramId: string, now: number): void {
    const fresh = this.pruneAttempts(telegramId, now);
    fresh.push(now);
    this.failedAttempts.set(telegramId, fresh);
    if (this.failedAttempts.size > 5000) {
      for (const [key, list] of this.failedAttempts.entries()) {
        if (list.every((ts) => now - ts >= WINDOW_MS)) {
          this.failedAttempts.delete(key);
        }
      }
    }
  }

  private async countPendingApprovals(user: {
    id: string;
    role: string;
    scopeKind: string;
    districtId: string | null;
    permissions: string[];
  }): Promise<number | undefined> {
    const closed: IssueStatus[] = [IssueStatus.resolved, IssueStatus.rejected];
    if (user.role === "admin" || user.role === "owner") {
      const mahallaWhere =
        user.scopeKind === "district" && user.districtId ? { mahalla: { districtId: user.districtId } } : {};
      const [replies, rechecks] = await Promise.all([
        this.prisma.issue.count({
          where: { ...mahallaWhere, replyDraft: { not: null }, status: { notIn: closed } },
        }),
        this.prisma.issue.count({
          where: { ...mahallaWhere, operatorTask: "recheck" },
        }),
      ]);
      return replies + rechecks;
    }
    if (user.role !== "operator" || user.scopeKind !== "district" || !user.districtId) {
      return undefined;
    }
    const [signals, issues, transfers, reminders] = await Promise.all([
      this.prisma.groupSignal.count({
        where: { status: SignalStatus.dismiss_pending, group: { mahalla: { districtId: user.districtId } } },
      }),
      this.prisma.issue.count({
        where: { mahalla: { districtId: user.districtId }, rejectPending: true, status: { notIn: closed } },
      }),
      user.permissions.includes("issues.assign")
        ? this.prisma.issue.count({
            where: { mahalla: { districtId: user.districtId }, operatorTask: "transfer" },
          })
        : Promise.resolve(0),
      user.permissions.includes("broadcast.district_remind")
        ? this.prisma.broadcast.count({
            where: {
              districtId: user.districtId,
              status: "draft",
              reviewState: "pending",
              createdBy: { not: user.id },
            },
          })
        : Promise.resolve(0),
    ]);
    return signals + issues + transfers + reminders;
  }

  private formatStaffUser(
    user: {
      id: string;
      username: string;
      firstName: string;
      lastName: string;
      role: string;
      scopeKind: string;
      district: { name: string } | null;
      assignmentRules: Array<{
        category: { id: string; name: string; orgName: string | null };
      }>;
    },
    pendingApprovalsCount?: number,
  ): BotStaffUser {
    return {
      id: user.id,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      scopeKind: user.scopeKind,
      districtName: user.district?.name ?? null,
      ...(pendingApprovalsCount !== undefined ? { pendingApprovalsCount } : {}),
      assignedCategories: user.assignmentRules.map((r) => ({
        id: r.category.id,
        name: r.category.name,
        orgName: r.category.orgName ?? null,
      })),
    };
  }

  async login(input: {
    username: string;
    password: string;
    telegramId: string;
  }): Promise<BotStaffUser> {
    const tgId = input.telegramId.trim();
    const cleanUsername = input.username.trim().toLowerCase();
    const now = Date.now();

    const recentFails = this.pruneAttempts(tgId, now);
    if (recentFails.length >= MAX_FAILED_ATTEMPTS) {
      throw new HttpException(
        "Juda ko'p noto'g'ri urinish. 15 daqiqadan so'ng qayta urinib ko'ring.",
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { username: cleanUsername },
      select: {
        id: true,
        username: true,
        firstName: true,
        lastName: true,
        role: true,
        scopeKind: true,
        districtId: true,
        permissions: true,
        isActive: true,
        isArchived: true,
        passwordHash: true,
        district: { select: { name: true } },
        assignmentRules: {
          where: { category: { isActive: true } },
          orderBy: { category: { sortOrder: "asc" } },
          select: {
            category: { select: { id: true, name: true, orgName: true } },
          },
        },
      },
    });

    const valid =
      user && user.isActive && !user.isArchived
        ? await argon2.verify(user.passwordHash, input.password).catch(() => false)
        : false;

    if (!user || !valid) {
      this.recordFailure(tgId, now);
      throw new UnauthorizedException("Login yoki parol noto'g'ri");
    }

    this.failedAttempts.delete(tgId);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.updateMany({
        where: { telegramId: tgId, id: { not: user.id } },
        data: { telegramId: null },
      });
      await tx.user.update({
        where: { id: user.id },
        data: { telegramId: tgId },
      });
    });

    this.logger.log(
      `[AUDIT] bot.staff_login userId=${user.id} username=${user.username} role=${user.role} telegramId=${tgId}`,
    );

    const pendingApprovalsCount = await this.countPendingApprovals(user);
    return this.formatStaffUser(user, pendingApprovalsCount);
  }

  async logout(telegramId: string): Promise<{ unlinked: boolean }> {
    const tgId = telegramId.trim();
    const result = await this.prisma.user.updateMany({
      where: { telegramId: tgId },
      data: { telegramId: null },
    });

    this.logger.log(
      `[AUDIT] bot.staff_logout telegramId=${tgId} unlinkedCount=${result.count}`,
    );

    return { unlinked: result.count > 0 };
  }

  async me(telegramId?: string): Promise<{ linked: boolean; user?: BotStaffUser }> {
    const tgId = telegramId?.trim();
    if (!tgId || !/^\d{5,20}$/.test(tgId)) {
      return { linked: false };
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
        district: { select: { name: true } },
        assignmentRules: {
          where: { category: { isActive: true } },
          orderBy: { category: { sortOrder: "asc" } },
          select: {
            category: { select: { id: true, name: true, orgName: true } },
          },
        },
      },
    });

    if (!user) return { linked: false };
    const pendingApprovalsCount = await this.countPendingApprovals(user);
    return { linked: true, user: this.formatStaffUser(user, pendingApprovalsCount) };
  }
}
