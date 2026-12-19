import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma, UnrestAlert } from "@prisma/client";
import { env } from "../../config/env.config";
import { formatDateTimeUz } from "../../common/date.util";
import { paginate } from "../../common/dto/pagination.dto";
import type { ScopeContext } from "../../common/scope.util";
import { PrismaService } from "../../prisma/prisma.service";
import {
  analyzeUnrestThreadWithAi,
  scoreGroupThreadForUnrest,
  type ThreadMessageInput,
  type UnrestRiskLevel,
} from "./unrest-detector";

const TELEGRAM_API = "https://api.telegram.org";
const ADMIN_URL = "https://admin.e-murojaat.org";

const RISK_RANK: Record<string, number> = {
  watch: 1,
  high: 2,
  critical: 3,
};

const VALID_STATUSES = new Set(["new", "in_review", "resolved", "false_positive"]);

export interface UnrestSnapshotMessage {
  messageId: string;
  senderName: string;
  senderTgId: string | null;
  sentAt: string;
  text: string;
  link: string | null;
  audioPath?: string | null;
  audioDuration?: number | null;
}

export interface UnrestScanSummary {
  groupsChecked: number;
  groupsFlaggedLocal: number;
  aiCalls: number;
  alertsCreated: number;
  alertsEscalated: number;
  alertsUpdated: number;
}

const esc = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function buildMessageLink(
  chatId: string,
  username: string | null | undefined,
  messageId: string,
): string | null {
  if (!messageId) return null;
  if (username?.trim()) return `https://t.me/${username.trim().replace(/^@/, "")}/${messageId}`;
  if (chatId.startsWith("-100")) return `https://t.me/c/${chatId.slice(4)}/${messageId}`;
  return null;
}

@Injectable()
export class UnrestService {
  private readonly logger = new Logger(UnrestService.name);
  /** Tracks the newest scanned `sentAt` per chatId so quiet groups never re-trigger AI. */
  private readonly lastScannedAt = new Map<string, Date>();

  constructor(private readonly prisma: PrismaService) {}

  assertProvincialAdmin(scope: ScopeContext): void {
    if (scope.role !== "owner" && scope.role !== "admin") {
      throw new ForbiddenException(
        "Ijtimoiy keskinlik bo‘limi faqat viloyat administratorlari uchun",
      );
    }
  }

  async runScan(options?: { force?: boolean; windowHours?: number }): Promise<UnrestScanSummary> {
    if (!env.aiApiKey) {
      return {
        groupsChecked: 0,
        groupsFlaggedLocal: 0,
        aiCalls: 0,
        alertsCreated: 0,
        alertsEscalated: 0,
        alertsUpdated: 0,
      };
    }

    const windowHours = options?.windowHours ?? (options?.force ? 12 : 6);
    const since = new Date(Date.now() - windowHours * 3_600_000);

    // Pull recent transcribed or text messages across official groups
    const recentGroups = await this.prisma.groupMessage.findMany({
      where: {
        sentAt: { gte: since },
        text: { not: "" },
        OR: [{ sttStatus: null }, { sttStatus: "done" }],
        group: { isOfficial: true, leftAt: null },
      },
      distinct: ["chatId"],
      select: { chatId: true },
    });

    let groupsChecked = 0;
    let groupsFlaggedLocal = 0;
    let aiCalls = 0;
    let alertsCreated = 0;
    let alertsEscalated = 0;
    let alertsUpdated = 0;

    for (const { chatId } of recentGroups) {
      const messages = await this.prisma.groupMessage.findMany({
        where: {
          chatId,
          sentAt: { gte: since },
          text: { not: "" },
          OR: [{ sttStatus: null }, { sttStatus: "done" }],
        },
        orderBy: { sentAt: "asc" },
        take: 80,
        select: {
          id: true,
          messageId: true,
          senderTgId: true,
          senderName: true,
          text: true,
          sentAt: true,
          mediaType: true,
          mediaPath: true,
          mediaDuration: true,
        },
      });
      if (messages.length === 0) continue;

      const newestSentAt = messages[messages.length - 1]!.sentAt;
      const prevCursor = options?.force ? undefined : this.lastScannedAt.get(chatId);
      if (prevCursor && newestSentAt.getTime() <= prevCursor.getTime()) {
        continue;
      }

      groupsChecked += 1;
      const stage1 = scoreGroupThreadForUnrest(messages as ThreadMessageInput[], prevCursor);
      this.lastScannedAt.set(chatId, newestSentAt);

      if (!stage1.shouldAnalyze) continue;
      groupsFlaggedLocal += 1;

      const group = await this.prisma.telegramGroup.findUnique({
        where: { chatId },
        select: {
          chatId: true,
          title: true,
          username: true,
          mahallaId: true,
          mahalla: {
            select: {
              id: true,
              name: true,
              chairmanName: true,
              chairmanPhone: true,
              districtId: true,
              district: { select: { id: true, name: true } },
            },
          },
        },
      });
      if (!group) continue;

      aiCalls += 1;
      const verdict = await analyzeUnrestThreadWithAi({
        groupTitle: group.title,
        districtName: group.mahalla?.district?.name ?? null,
        mahallaName: group.mahalla?.name ?? null,
        messages: messages as ThreadMessageInput[],
      });

      if (!verdict || !verdict.isRisk) continue;

      const keySet = new Set(verdict.keyMessageIds);
      // Preserve key trigger messages + immediate neighbors (up to 20 messages) permanently
      const selectedIndexes = new Set<number>();
      messages.forEach((m, idx) => {
        if (keySet.has(m.messageId)) {
          for (let d = -1; d <= 2; d++) {
            const j = idx + d;
            if (j >= 0 && j < messages.length) selectedIndexes.add(j);
          }
        }
      });
      const snapshotList: UnrestSnapshotMessage[] = Array.from(selectedIndexes)
        .sort((a, b) => a - b)
        .slice(-20)
        .map((idx) => {
          const m = messages[idx]!;
          return {
            messageId: m.messageId,
            senderName: m.senderName || "Fuqaro",
            senderTgId: m.senderTgId,
            sentAt: m.sentAt.toISOString(),
            text: m.text.slice(0, 600),
            link: buildMessageLink(group.chatId, group.username, m.messageId),
            ...(m.mediaPath ? { audioPath: m.mediaPath, audioDuration: m.mediaDuration ?? null } : {}),
          };
        });

      const activeCutoff = new Date(Date.now() - 12 * 3_600_000);
      const existing = await this.prisma.unrestAlert.findFirst({
        where: {
          chatId: group.chatId,
          status: { in: ["new", "in_review"] },
          createdAt: { gte: activeCutoff },
        },
        orderBy: { createdAt: "desc" },
      });

      if (existing) {
        const prevRank = RISK_RANK[existing.riskLevel] ?? 1;
        const nextRank = RISK_RANK[verdict.riskLevel] ?? 1;
        const escalated =
          nextRank > prevRank || verdict.involvedAuthorsCount >= existing.participantCount + 3;
        const mergedRisk: UnrestRiskLevel =
          nextRank >= prevRank ? verdict.riskLevel : (existing.riskLevel as UnrestRiskLevel);

        const prevSnaps = Array.isArray(existing.snapshotMessages)
          ? (existing.snapshotMessages as unknown as UnrestSnapshotMessage[])
          : [];
        const byMsgId = new Map<string, UnrestSnapshotMessage>();
        for (const s of [...prevSnaps, ...snapshotList]) {
          byMsgId.set(s.messageId, s);
        }
        const mergedSnapshots = Array.from(byMsgId.values())
          .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt))
          .slice(-20);

        const mergedTriggers = Array.from(
          new Set([...existing.triggerMessageIds, ...verdict.keyMessageIds]),
        ).slice(-20);

        const updated = await this.prisma.unrestAlert.update({
          where: { id: existing.id },
          data: {
            riskLevel: mergedRisk,
            title: verdict.title || existing.title,
            summary: verdict.summary || existing.summary,
            rootCause: verdict.rootCause || existing.rootCause,
            plannedWhen: verdict.plannedWhen || existing.plannedWhen,
            plannedWhere: verdict.plannedWhere || existing.plannedWhere,
            participantCount: Math.max(existing.participantCount, verdict.involvedAuthorsCount),
            messageCount: mergedSnapshots.length,
            triggerMessageIds: mergedTriggers,
            snapshotMessages: mergedSnapshots as unknown as Prisma.InputJsonValue,
            lastActivityAt: newestSentAt,
          },
        });

        if (escalated && (mergedRisk === "high" || mergedRisk === "critical")) {
          alertsEscalated += 1;
          await this.notifyProvincialAdmins(updated, true);
        } else {
          alertsUpdated += 1;
        }
        continue;
      }

      // Skip if admin already marked this exact trigger message as false_positive
      const priorFalsePositive = await this.prisma.unrestAlert.findFirst({
        where: {
          chatId: group.chatId,
          status: "false_positive",
          createdAt: { gte: activeCutoff },
          triggerMessageIds: { hasSome: verdict.keyMessageIds },
        },
        select: { id: true },
      });
      if (priorFalsePositive) continue;

      const created = await this.prisma.unrestAlert.create({
        data: {
          chatId: group.chatId,
          groupTitle: group.title,
          groupUsername: group.username,
          districtId: group.mahalla?.district?.id ?? null,
          districtName: group.mahalla?.district?.name ?? null,
          mahallaId: group.mahalla?.id ?? null,
          mahallaName: group.mahalla?.name ?? null,
          chairmanName: group.mahalla?.chairmanName ?? null,
          chairmanPhone: group.mahalla?.chairmanPhone ?? null,
          riskLevel: verdict.riskLevel,
          status: "new",
          title: verdict.title,
          summary: verdict.summary,
          rootCause: verdict.rootCause,
          plannedWhen: verdict.plannedWhen,
          plannedWhere: verdict.plannedWhere,
          participantCount: verdict.involvedAuthorsCount,
          messageCount: snapshotList.length,
          triggerMessageIds: verdict.keyMessageIds,
          snapshotMessages: snapshotList as unknown as Prisma.InputJsonValue,
          lastActivityAt: newestSentAt,
        },
      });

      alertsCreated += 1;
      this.logger.warn(
        `[UNREST_ALERT] level=${created.riskLevel} group="${created.groupTitle}" participants=${created.participantCount} title="${created.title}"`,
      );

      if (created.riskLevel === "high" || created.riskLevel === "critical") {
        await this.notifyProvincialAdmins(created, false);
      }
    }

    return {
      groupsChecked,
      groupsFlaggedLocal,
      aiCalls,
      alertsCreated,
      alertsEscalated,
      alertsUpdated,
    };
  }

  private async notifyProvincialAdmins(alert: UnrestAlert, isEscalation: boolean): Promise<void> {
    if (!env.botToken) return;
    try {
      const admins = await this.prisma.user.findMany({
        where: {
          role: { in: ["owner", "admin"] },
          isActive: true,
          isArchived: false,
          telegramId: { not: null },
        },
        select: { telegramId: true },
      });
      const chatIds = Array.from(
        new Set(admins.map((a) => a.telegramId?.trim()).filter((id): id is string => Boolean(id))),
      );
      if (chatIds.length === 0) return;

      const levelBadge =
        alert.riskLevel === "critical"
          ? "🔴 FAVQULODDA · IJTIMOIY KESKINLIK"
          : "🟠 YUQORI XAVF · TO‘PLANISH / NOROZILIK CHAQIROG‘I";
      const area =
        [alert.districtName, alert.mahallaName].filter(Boolean).join(" · ") || "Hudud biriktirilmagan";
      const snaps = Array.isArray(alert.snapshotMessages)
        ? (alert.snapshotMessages as unknown as UnrestSnapshotMessage[])
        : [];
      const triggerSet = new Set(alert.triggerMessageIds);
      const keySnaps = snaps.filter((s) => triggerSet.has(s.messageId)).slice(-4);
      const shownSnaps = keySnaps.length > 0 ? keySnaps : snaps.slice(-3);

      const lines: string[] = [
        `<b>${levelBadge}${isEscalation ? " (KUCHAYDI)" : ""}</b>`,
        "",
        `📍 <b>Hudud:</b> ${esc(area)}`,
        `👥 <b>Guruh:</b> ${esc(alert.groupTitle)}`,
      ];
      if (alert.chairmanName || alert.chairmanPhone) {
        lines.push(
          `👤 <b>MFY raisi:</b> ${esc([alert.chairmanName, alert.chairmanPhone].filter(Boolean).join(" · "))}`,
        );
      }
      lines.push(
        `🔥 <b>Holat:</b> ${esc(alert.title)}`,
        `📝 <b>Xulosa:</b> ${esc(alert.summary)}`,
      );
      if (alert.rootCause) lines.push(`🎯 <b>Asosiy sabab:</b> ${esc(alert.rootCause)}`);
      if (alert.plannedWhen || alert.plannedWhere) {
        lines.push(
          `⏰ <b>Reja:</b> ${esc([alert.plannedWhen, alert.plannedWhere].filter(Boolean).join(" · "))}`,
        );
      }
      lines.push(`👥 <b>Aloqador ishtirokchilar:</b> ~${alert.participantCount} kishi`);

      if (shownSnaps.length > 0) {
        lines.push("", "💬 <b>Asosiy xabarlar:</b>");
        for (const s of shownSnaps) {
          const quote = esc(s.text.slice(0, 220));
          const linkTag = s.link ? ` <a href="${s.link}">↗️</a>` : "";
          lines.push(`<blockquote><b>${esc(s.senderName)}:</b> ${quote}${linkTag}</blockquote>`);
        }
      }

      const markup = {
        inline_keyboard: [
          [
            { text: "👁 Nazoratga olindi", callback_data: `un:st:in_review:${alert.id}` },
            { text: "✅ Hal qilindi", callback_data: `un:st:resolved:${alert.id}` },
          ],
          [
            { text: "❌ Yolg‘on signal", callback_data: `un:st:false_positive:${alert.id}` },
            { text: "🌐 Panelda ochish", url: `${ADMIN_URL}/unrest` },
          ],
        ],
      };

      const html = lines.join("\n").slice(0, 4050);
      let delivered = false;
      for (const chatId of chatIds) {
        const res = await fetch(`${TELEGRAM_API}/bot${env.botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: chatId,
            text: html,
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            reply_markup: markup,
          }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        if (res?.ok) delivered = true;
      }

      if (delivered) {
        await this.prisma.unrestAlert
          .update({ where: { id: alert.id }, data: { alertSentAt: new Date() } })
          .catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(`Unrest admin alert xatosi: ${(error as Error).message}`);
    }
  }

  async list(
    scope: ScopeContext,
    query: {
      status?: string;
      riskLevel?: string;
      districtId?: string;
      page?: number;
      limit?: number;
    },
  ) {
    this.assertProvincialAdmin(scope);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(query.limit) || 20));
    const where: Prisma.UnrestAlertWhereInput = {};

    if (query.status && query.status !== "all") {
      if (query.status === "active") {
        where.status = { in: ["new", "in_review"] };
      } else if (VALID_STATUSES.has(query.status)) {
        where.status = query.status;
      }
    }
    if (query.riskLevel && ["watch", "high", "critical"].includes(query.riskLevel)) {
      where.riskLevel = query.riskLevel;
    }
    if (query.districtId) {
      where.districtId = query.districtId;
    }

    const [items, total] = await Promise.all([
      this.prisma.unrestAlert.findMany({
        where,
        orderBy: [{ createdAt: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.unrestAlert.count({ where }),
    ]);

    return paginate(items, total, { page, limit, skip: (page - 1) * limit });
  }

  async getStats(scope: ScopeContext) {
    this.assertProvincialAdmin(scope);
    const [byStatus, activeByRisk] = await Promise.all([
      this.prisma.unrestAlert.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      this.prisma.unrestAlert.groupBy({
        by: ["riskLevel"],
        where: { status: { in: ["new", "in_review"] } },
        _count: { _all: true },
      }),
    ]);

    const st: Record<string, number> = { new: 0, in_review: 0, resolved: 0, false_positive: 0 };
    for (const r of byStatus) st[r.status] = r._count._all;

    const rk: Record<string, number> = { critical: 0, high: 0, watch: 0 };
    for (const r of activeByRisk) rk[r.riskLevel] = r._count._all;

    return {
      newCount: st.new,
      inReview: st.in_review,
      activeTotal: st.new + st.in_review,
      resolved: st.resolved,
      falsePositive: st.false_positive,
      critical: rk.critical,
      high: rk.high,
      watch: rk.watch,
    };
  }

  async updateStatus(
    id: string,
    input: { status: string; adminNote?: string },
    scope: ScopeContext,
  ) {
    this.assertProvincialAdmin(scope);
    if (!VALID_STATUSES.has(input.status)) {
      throw new BadRequestException("Noto‘g‘ri holat");
    }
    const existing = await this.prisma.unrestAlert.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Ogohlantirish topilmadi");

    const actor = await this.prisma.user.findUnique({
      where: { id: scope.userId },
      select: { firstName: true, lastName: true, username: true },
    });
    const actorName =
      [actor?.firstName, actor?.lastName].filter(Boolean).join(" ").trim() ||
      actor?.username ||
      "Admin";

    return this.prisma.unrestAlert.update({
      where: { id },
      data: {
        status: input.status,
        ...(input.adminNote !== undefined ? { adminNote: input.adminNote.trim() || null } : {}),
        handledById: scope.userId,
        handledByName: actorName,
        handledAt: new Date(),
      },
    });
  }

  async updateStatusFromBot(input: { telegramId: string; id: string; status: string }) {
    if (!VALID_STATUSES.has(input.status)) {
      throw new BadRequestException("Noto‘g‘ri holat");
    }
    const user = await this.prisma.user.findFirst({
      where: {
        telegramId: input.telegramId,
        isActive: true,
        isArchived: false,
        role: { in: ["owner", "admin"] },
      },
      select: { id: true, firstName: true, lastName: true, username: true },
    });
    if (!user) {
      throw new ForbiddenException("Faqat viloyat administratorlari qaror bera oladi");
    }

    const existing = await this.prisma.unrestAlert.findUnique({ where: { id: input.id } });
    if (!existing) throw new NotFoundException("Ogohlantirish topilmadi");

    const actorName =
      [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.username || "Admin";
    const now = new Date();
    await this.prisma.unrestAlert.update({
      where: { id: input.id },
      data: {
        status: input.status,
        handledById: user.id,
        handledByName: actorName,
        handledAt: now,
      },
    });

    const label =
      input.status === "in_review"
        ? "👁 Nazoratga olindi"
        : input.status === "resolved"
          ? "✅ Hal qilindi"
          : "❌ Yolg‘on signal deb yopildi";

    return {
      ok: true,
      statusLine: `${label} · ${actorName} · ${formatDateTimeUz(now)}`,
    };
  }
}
