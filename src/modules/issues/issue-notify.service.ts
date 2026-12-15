import { Injectable, Logger } from "@nestjs/common";
import { env } from "../../config/env.config";
import { PrismaService } from "../../prisma/prisma.service";

const TELEGRAM_API = "https://api.telegram.org";
const ADMIN_URL = "https://admin.e-murojaat.org";
const RETRY_DELAYS_MS = [1000, 2500];

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const formatTashkentDateTime = (date: Date): string =>
  new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Asia/Tashkent",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);

const truncateText = (text: string, max: number): string => {
  const clean = text.trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 3).trimEnd() + "...";
};

@Injectable()
export class IssueNotifyService {
  private readonly logger = new Logger(IssueNotifyService.name);

  constructor(private readonly prisma: PrismaService) {}

  async sendResolution(input: {
    chatId: string | null;
    publicNo: string;
    title: string;
    resolution: string;
    rejected: boolean;
  }): Promise<void> {
    if (!input.chatId) return;

    const heading = input.rejected
      ? "❌ <b>Murojaatingiz rad etildi</b>"
      : "✅ <b>Murojaatingiz hal qilindi</b>";

    const text = [
      heading,
      "",
      `<b>Raqam:</b> ${this.escapeHtml(input.publicNo)}`,
      `<b>Mavzu:</b> ${this.escapeHtml(input.title)}`,
      "",
      "<b>Javob:</b>",
      this.escapeHtml(input.resolution),
    ].join("\n");

    await this.send(input.chatId, text);
  }

  async sendSignalGroupResolution(input: {
    chatId: string;
    replyToMessageId: string | number;
    senderName: string | null;
    organizationName: string;
    resolution: string;
    botUsername?: string;
  }): Promise<boolean> {
    if (!env.botToken || !input.chatId) return false;
    const msgId = Number(input.replyToMessageId);
    if (!Number.isFinite(msgId) || msgId <= 0) return false;

    const botUser = (input.botUsername || "e_murojaat_bot").replace(/^@/, "");
    const text = [
      `<b>Hurmatli ${this.escapeHtml(input.senderName || "Fuqaro")}!</b>`,
      `<b>Mas’ul tashkilot:</b> ${this.escapeHtml(input.organizationName || "Mas’ul tashkilot")}`,
      "",
      this.escapeHtml(input.resolution),
      "",
      `<blockquote>Rasmiy murojaat yuborish uchun botimizdan foydalaning: @${this.escapeHtml(botUser)}</blockquote>`,
    ].join("\n");

    return this.sendPayload(
      {
        chat_id: input.chatId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_parameters: {
          message_id: msgId,
          allow_sending_without_reply: false,
        },
      },
      "Guruh reply xabari yuborilmadi",
    );
  }

  async sendCombinedSignalGroupResolution(input: {
    chatId: string;
    replyToMessageId: string | number;
    senderName: string | null;
    entries: Array<{ organizationName: string; resolution: string }>;
    botUsername?: string;
  }): Promise<boolean> {
    if (!env.botToken || !input.chatId || input.entries.length === 0) return false;
    const msgId = Number(input.replyToMessageId);
    if (!Number.isFinite(msgId) || msgId <= 0) return false;

    if (input.entries.length === 1) {
      return this.sendSignalGroupResolution({
        chatId: input.chatId,
        replyToMessageId: msgId,
        senderName: input.senderName,
        organizationName: input.entries[0].organizationName,
        resolution: input.entries[0].resolution,
        botUsername: input.botUsername,
      });
    }

    const botUser = (input.botUsername || "e_murojaat_bot").replace(/^@/, "");
    const greeting = `Hurmatli <b>${this.escapeHtml(input.senderName?.trim() || "Fuqaro")}</b>!`;
    const footer = `<blockquote>@${this.escapeHtml(botUser)}</blockquote>`;

    const buildText = (maxPerEntry: number) => {
      const blocks = input.entries.map((entry, idx) => {
        const resClean = truncateText(entry.resolution.trim(), maxPerEntry);
        return `<b>${idx + 1}. Mas'ul tashkilot:</b> ${this.escapeHtml(entry.organizationName)}\n${this.escapeHtml(resClean)}`;
      });
      return [greeting, "", ...blocks.flatMap((b) => [b, ""]), footer].join("\n");
    };

    let text = buildText(1800);
    if (text.length > 3900) {
      const overhead = greeting.length + footer.length + input.entries.length * 140 + 40;
      const budget = Math.max(120, Math.floor((3900 - overhead) / input.entries.length));
      text = buildText(budget);
    }
    if (text.length > 3900) {
      text = buildText(Math.max(80, Math.floor(2400 / input.entries.length)));
    }

    return this.sendPayload(
      {
        chat_id: input.chatId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_parameters: {
          message_id: msgId,
          allow_sending_without_reply: false,
        },
      },
      "Guruh birlashgan reply xabari yuborilmadi",
    );
  }

  async postComment(input: {
    chatId: string;
    publicNo: string;
    body: string;
    title: string;
    commentId: string;
    replyTo?: number;
    privatePrompt?: boolean;
    canReply: boolean;
  }) {
    const lines = [
      "💬 <b>" + this.escapeHtml(input.title) + "</b> · " + this.escapeHtml(input.publicNo),
      "",
      this.escapeHtml(input.body),
    ];
    if (input.canReply) lines.push("", "Javob berish uchun shu xabarga «Reply» orqali yozing.");
    let messageId: string | null = null;
    await this.sendPayload(
      {
        chat_id: input.chatId,
        text: lines.join("\n"),
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(input.replyTo
          ? { reply_parameters: { message_id: input.replyTo, allow_sending_without_reply: true } }
          : {}),
        ...(input.privatePrompt
          ? { reply_markup: { force_reply: true, selective: true } }
          : input.chatId.startsWith("-") && input.canReply
            ? {
                reply_markup: {
                  inline_keyboard: [
                    [
                      {
                        text: "Bot orqali shaxsiy javob",
                        url: "https://t.me/e_murojaat_bot?start=reply_" + input.commentId,
                      },
                    ],
                  ],
                },
              }
            : {}),
      },
      "Izoh yetkazilmadi",
      (id) => {
        messageId = id;
      },
    );
    return messageId as string | null;
  }

  async alertCitizenReply(issueId: string, publicNo: string, userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, isActive: true, isArchived: false },
      select: { telegramId: true },
    });
    if (user?.telegramId)
      await this.send(
        user.telegramId,
        '💬 Fuqaro javob berdi · <a href="' +
          ADMIN_URL +
          "/issues/" +
          encodeURIComponent(issueId) +
          '">' +
          this.escapeHtml(publicNo) +
          "</a>",
      );
  }

  async sendSignalAlert(input: {
    chatIds: string[];
    organizationName?: string | null;
    groupTitle: string;
    mahallaName: string | null;
    summary: string;
    messageLink: string | null;
  }): Promise<void> {
    if (input.chatIds.length === 0) return;

    const lines = [
      "🔴 <b>Yuqori jiddiylikdagi signal</b>",
      "",
      `<b>Guruh:</b> ${this.escapeHtml(input.groupTitle)}`,
    ];

    if (input.organizationName) lines.push("<b>Tashkilot:</b> " + this.escapeHtml(input.organizationName));
    if (input.mahallaName) {
      lines.push(`<b>MFY:</b> ${this.escapeHtml(input.mahallaName)}`);
    }

    lines.push("", this.escapeHtml(input.summary));

    if (input.messageLink) {
      lines.push("", `<a href="${this.escapeHtml(input.messageLink)}">Xabarga o'tish</a>`);
    }

    lines.push("", "<i>Bu — AI taxmini. Panelda ko'rib chiqing.</i>");

    const text = lines.join("\n");

    for (const chatId of input.chatIds) {
      await this.send(chatId, text);
    }
  }

  async notifyStaffAssigned(issueId: string, actorUserId?: string | null): Promise<void> {
    try {
      const issue = await this.prisma.issue.findUnique({
        where: { id: issueId },
        select: {
          id: true,
          publicNo: true,
          title: true,
          body: true,
          dueAt: true,
          sourceMeta: true,
          category: { select: { name: true, orgName: true } },
          mahalla: {
            select: {
              name: true,
              district: { select: { name: true } },
            },
          },
          citizen: { select: { phone: true } },
          assignee: {
            select: {
              id: true,
              telegramId: true,
              isActive: true,
              isArchived: true,
            },
          },
        },
      });

      if (
        !issue ||
        !issue.assignee ||
        !issue.assignee.telegramId ||
        !issue.assignee.isActive ||
        issue.assignee.isArchived
      ) {
        return;
      }

      if (actorUserId && issue.assignee.id === actorUserId) {
        return;
      }

      const hudud =
        [issue.mahalla?.district?.name, issue.mahalla?.name].filter(Boolean).join(" · ") || "Belgilanmagan";
      const yonalish = issue.category?.orgName || issue.category?.name || "Noma'lum";

      const meta =
        issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
          ? (issue.sourceMeta as Record<string, unknown>)
          : null;
      const metaPhone =
        typeof meta?.senderPhone === "string" && meta.senderPhone.trim() ? meta.senderPhone.trim() : null;
      const phone = issue.citizen?.phone?.trim() || metaPhone;

      const lines = [
        `🔔 <b>Yangi murojaat biriktirildi (${this.escapeHtml(issue.publicNo)})</b>`,
        "",
        `<b>Hudud:</b> ${this.escapeHtml(hudud)}`,
        `<b>Tashkilot:</b> ${this.escapeHtml(yonalish)}`,
      ];

      if (issue.dueAt) {
        lines.push(`<b>Muddat:</b> ${this.escapeHtml(formatTashkentDateTime(issue.dueAt))}`);
      }

      if (phone) {
        lines.push(`<b>Telefon:</b> ${this.escapeHtml(phone)}`);
      }

      const snippet = truncateText(issue.body || issue.title || "", 350);
      if (snippet) {
        lines.push("", this.escapeHtml(snippet));
      }

      lines.push(
        "",
        `<a href="${ADMIN_URL}/issues/${encodeURIComponent(issue.id)}">Admin panelda ochish</a>`,
      );

      await this.send(issue.assignee.telegramId, lines.join("\n"));
    } catch (error) {
      this.logger.warn(`notifyStaffAssigned xatosi (issueId=${issueId}): ${(error as Error).message}`);
    }
  }

  async notifyStaffReturned(input: {
    requesterUserId: string | null | undefined;
    kind: "signal" | "issue" | "reply" | "reminder" | "transfer";
    label: string;
    note: string;
    linkPath: string;
  }): Promise<void> {
    try {
      if (!input.requesterUserId) return;

      const user = await this.prisma.user.findUnique({
        where: { id: input.requesterUserId },
        select: { telegramId: true, isActive: true, isArchived: true },
      });

      if (!user || !user.telegramId || !user.isActive || user.isArchived) {
        return;
      }

      const typeLabel = input.kind==="transfer"?"Yo‘nalishni o‘zgartirish":
        input.kind === "reminder"
          ? "Guruhga eslatma"
          : input.kind === "reply"
            ? "Guruhga javob"
            : input.kind === "signal"
              ? "Signal (Muammo emas)"
              : "Murojaat (Rad etish)";

      const lines = [
        "↩️ <b>So'rovingiz qaytarildi</b>",
        "",
        `<b>Turi:</b> ${this.escapeHtml(typeLabel)}`,
        `<b>Ob'yekt:</b> ${this.escapeHtml(truncateText(input.label, 140))}`,
        `<b>Operator izohi:</b> ${this.escapeHtml(truncateText(input.note, 300))}`,
        "",
        `<a href="${ADMIN_URL}${input.linkPath}">Admin panelda ochish</a>`,
      ];

      await this.send(user.telegramId, lines.join("\n"));
    } catch (error) {
      this.logger.warn(`notifyStaffReturned xatosi: ${(error as Error).message}`);
    }
  }

  async notifyDistrictOperatorsApproval(input: {
    districtId: string | null | undefined;
    kind: "signal" | "issue" | "reply" | "reminder" | "transfer" | "recheck";
    issueId?: string;
    requesterUserId: string;
    directionName: string | null;
    reason: string;
    itemLabel?: string;
  }): Promise<void> {
    try {
      if (!input.districtId) return;

      const [requester, operators] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: input.requesterUserId },
          select: { firstName: true, lastName: true, username: true },
        }),
        this.prisma.user.findMany({
          where: {
            role: "operator",
            scopeKind: "district",
            districtId: input.districtId,
            isActive: true,
            isArchived: false,
            telegramId: { not: null },
          },
          select: { id: true, telegramId: true },
        }),
      ]);

      if (operators.length === 0) return;

      const kindLabel =
        input.kind==="transfer"?"Murojaatni boshqa yo‘nalishga o‘tkazish":
        input.kind==="recheck"?"Fuqaro muammo davom etayotganini bildirdi":
        input.kind === "reminder"
          ? "Guruhga eslatma"
          : input.kind === "reply"
            ? "Guruhga javob"
            : input.kind === "signal"
              ? "Signal — Muammo emas"
              : "Murojaat — Rad etish";
      const requesterName = input.kind==="recheck"?"Fuqaro":
        [requester?.firstName, requester?.lastName].filter(Boolean).join(" ") ||
        requester?.username ||
        "Xodim";
      const link =
        input.kind==="transfer"||input.kind==="recheck"?ADMIN_URL+"/approvals?tab=reviews":
        input.kind === "reminder"
          ? ADMIN_URL + "/approvals?tab=reminders"
          : input.kind === "reply"
            ? ADMIN_URL + "/issues/" + input.issueId
            : input.kind === "issue"
              ? `${ADMIN_URL}/approvals?tab=issues`
              : `${ADMIN_URL}/approvals`;

      const lines = [
        "⏳ <b>Tasdiqlash kutilmoqda</b>",
        "",
        `<b>Turi:</b> ${this.escapeHtml(kindLabel)}`,
        `<b>So'rovchi:</b> ${this.escapeHtml(requesterName)}`,
        `<b>Tashkilot:</b> ${this.escapeHtml(input.directionName ?? "Noma'lum")}`,
      ];

      if (input.itemLabel) {
        lines.push(`<b>Ob'yekt:</b> ${this.escapeHtml(truncateText(input.itemLabel, 120))}`);
      }

      lines.push(
        `<b>Sabab:</b> ${this.escapeHtml(truncateText(input.reason, 300))}`,
        "",
        `<a href="${link}">Tasdiqlash sahifasini ochish</a>`,
      );

      const text = lines.join("\n");
      for (const op of operators) {
        if (!op.telegramId || op.id === input.requesterUserId) continue;
        await this.send(op.telegramId, text);
      }
    } catch (error) {
      this.logger.warn(`notifyDistrictOperatorsApproval xatosi: ${(error as Error).message}`);
    }
  }

  private async send(chatId: string, text: string): Promise<void> {
    await this.sendPayload(
      {
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      },
      "Telegram xabari yuborilmadi",
    );
  }

  private async sendPayload(
    payload: Record<string, unknown>,
    errorLabel: string,
    posted?: (messageId: string) => void,
  ): Promise<boolean> {
    if (!env.botToken) return false;

    const maxAttempts = RETRY_DELAYS_MS.length + 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const response = await fetch(`${TELEGRAM_API}/bot${env.botToken}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });

        if (response.ok) {
          if (posted) {
            const result = (await response.json().catch(() => null)) as {
              result?: { message_id?: number };
            } | null;
            if (result?.result?.message_id) posted(String(result.result.message_id));
          }
          return true;
        }

        const body = await response.text().catch(() => "");
        if (response.status >= 500 && attempt < RETRY_DELAYS_MS.length) {
          this.logger.warn(
            `${errorLabel} (${response.status}), qayta urinilmoqda (${attempt + 1}/${RETRY_DELAYS_MS.length}): ${body}`,
          );
          await sleep(RETRY_DELAYS_MS[attempt]!);
          continue;
        }

        this.logger.warn(`${errorLabel} (${response.status}): ${body}`);
        return false;
      } catch (error) {
        if (attempt < RETRY_DELAYS_MS.length) {
          this.logger.warn(
            `${errorLabel} (tarmoq xatosi), qayta urinilmoqda (${attempt + 1}/${RETRY_DELAYS_MS.length}): ${(error as Error).message}`,
          );
          await sleep(RETRY_DELAYS_MS[attempt]!);
          continue;
        }
        this.logger.warn(`${errorLabel}: ${(error as Error).message}`);
        return false;
      }
    }
    return false;
  }

  private escapeHtml(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
}
