import * as fs from "fs";
import * as path from "path";
import { Injectable, Logger } from "@nestjs/common";
import { env } from "../../config/env.config";
import { sendMedia, sendMediaAlbum, type TelegramMediaType } from "../../common/telegram";
import { PrismaService } from "../../prisma/prisma.service";
import { UPLOADS_DIR } from "../uploads/uploads.constants";
import {
  buildSignalMessageLink,
  renderIssueRejectApprovalCard,
  renderRecheckApprovalCard,
  renderReminderApprovalCard,
  renderReplyApprovalCard,
  renderSignalApprovalCard,
  renderTransferApprovalCard,
  type ApprovalKind,
  type RenderedApprovalCard,
} from "./approval-card.util";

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
    issueId?: string;
    publicNo: string;
    title: string;
    originalMessage?: string | null;
    organizationName?: string | null;
    groupTitle?: string | null;
    resolution: string;
    rejected: boolean;
    resolutionPhotos?: Array<{ kind: string; path: string; originalName?: string | null }>;
  }): Promise<boolean> {
    if (!input.chatId) return false;

    const heading = input.rejected
      ? "❌ <b>Murojaatingiz rad etildi</b>"
      : "✅ <b>Murojaatingiz hal qilindi</b>";

    const appealQuote = truncateText(input.originalMessage?.trim() || input.title, 900);
    const lines: string[] = [
      heading,
      "",
      `<b>Raqam:</b> <code>${this.escapeHtml(input.publicNo)}</code>`,
    ];
    if (input.organizationName?.trim()) {
      lines.push(`<b>Mas’ul tashkilot:</b> ${this.escapeHtml(input.organizationName.trim())}`);
    }
    if (input.groupTitle?.trim()) {
      lines.push(`<b>Guruh:</b> ${this.escapeHtml(truncateText(input.groupTitle, 90))}`);
    }
    lines.push(
      "",
      "<b>Sizning ushbu murojaatingiz:</b>",
      `<blockquote>${this.escapeHtml(appealQuote)}</blockquote>`,
      "",
      "<b>Rasmiy javob:</b>",
      this.escapeHtml(truncateText(input.resolution, 2200)),
    );
    if (!input.rejected && input.issueId) {
      lines.push("", "<i>Muammo amalda hal bo‘ldimi? Quyidagi tugma orqali tasdiqlang:</i>");
    }

    const payload: Record<string, unknown> = {
      chat_id: input.chatId,
      text: lines.join("\n"),
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    };
    if (!input.rejected && input.issueId) {
      payload.reply_markup = {
        inline_keyboard: [
          [
            { text: "✅ Ha, hal bo‘ldi", callback_data: `cf:ok:${input.issueId}` },
            { text: "❌ Yo‘q, hal bo‘lmadi", callback_data: `cf:no:${input.issueId}` },
          ],
        ],
      };
    }

    let sentMessageId: string | null = null;
    const delivered = await this.sendPayload(payload, "Fuqaro bot javobi yuborilmadi", (id) => {
      sentMessageId = id;
    });
    if (delivered && !input.rejected && input.resolutionPhotos && input.resolutionPhotos.length > 0) {
      await this.sendResolutionAttachments(input.chatId, input.resolutionPhotos, {
        replyToMessageId: sentMessageId,
        caption: `📎 <b>${this.escapeHtml(input.publicNo)}</b> — bajarilgan ish bo‘yicha dalillar`,
      });
    }
    return delivered;
  }

  /**
   * Sends executor's resolution photos, videos, and documents (PDF/Word/Excel) cleanly
   * to either a citizen's private bot chat or an MFY Telegram group.
   * Multiple photos/videos are grouped into a single neat Telegram album (with per-file fallback);
   * documents are sent separately as downloadable files (Telegram API disallows mixing documents with photos).
   */
  private async sendResolutionAttachments(
    chatId: string,
    attachments: Array<{ kind: string; path: string; originalName?: string | null }>,
    options: {
      replyToMessageId?: string | number | null;
      caption?: string;
    } = {},
  ): Promise<void> {
    if (!chatId || !attachments || attachments.length === 0) return;

    const prepared: Array<{
      mediaType: TelegramMediaType;
      mediaPath: string;
      mediaName: string;
    }> = [];
    const seenPaths = new Set<string>();

    for (const att of attachments.slice(0, 10)) {
      if (!att?.path) continue;
      const absPath = path.resolve(UPLOADS_DIR, path.basename(att.path));
      if (seenPaths.has(absPath)) continue;
      if (!fs.existsSync(absPath)) {
        this.logger.warn(`Dalil fayli diskda topilmadi: ${absPath}`);
        continue;
      }
      seenPaths.add(absPath);
      const mediaType: TelegramMediaType =
        att.kind === "video" ? "video" : att.kind === "document" ? "document" : "photo";
      prepared.push({
        mediaType,
        mediaPath: absPath,
        mediaName: att.originalName?.trim() || path.basename(att.path),
      });
    }

    if (prepared.length === 0) return;

    const visuals = prepared.filter((p) => p.mediaType === "photo" || p.mediaType === "video");
    const documents = prepared.filter((p) => p.mediaType === "document");
    let captionUsed = false;

    const sendBatch = async (
      group: Array<{ mediaType: TelegramMediaType; mediaPath: string; mediaName: string }>,
    ) => {
      if (group.length === 0) return;
      const cap = !captionUsed ? options.caption : undefined;
      if (group.length >= 2) {
        const res = await sendMediaAlbum(
          chatId,
          group.map((item, idx) => ({
            mediaType: item.mediaType,
            mediaPath: item.mediaPath,
            mediaName: item.mediaName,
            caption: idx === 0 ? cap : undefined,
          })),
          { replyToMessageId: options.replyToMessageId },
        );
        if (res.ok) {
          if (cap) captionUsed = true;
          return;
        }
        // Fallback: send one-by-one so no file is dropped if album fails
      }
      for (let i = 0; i < group.length; i++) {
        const item = group[i]!;
        const itemCap = !captionUsed && i === 0 ? options.caption : undefined;
        const single = await sendMedia(chatId, {
          mediaType: item.mediaType,
          mediaPath: item.mediaPath,
          mediaName: item.mediaName,
          caption: itemCap,
          replyToMessageId: options.replyToMessageId,
        }).catch(() => ({ ok: false }));
        if (single.ok && itemCap) captionUsed = true;
      }
    };

    await sendBatch(visuals);
    await sendBatch(documents);
  }

  async sendSignalGroupResolution(input: {
    chatId: string;
    replyToMessageId: string | number;
    senderName: string | null;
    organizationName: string;
    resolution: string;
    originalMessage?: string | null;
    resolutionPhotos?: Array<{ kind: string; path: string; originalName?: string | null }>;
    botUsername?: string;
  }): Promise<boolean> {
    if (!env.botToken || !input.chatId) return false;
    const msgId = Number(input.replyToMessageId);
    const hasValidReplyId = Number.isFinite(msgId) && msgId > 0;

    const botUser = (input.botUsername || "e_murojaat_bot").replace(/^@/, "");
    const buildBody = (includeQuote: boolean) => {
      const parts = [
        `<b>Hurmatli ${this.escapeHtml(input.senderName || "Fuqaro")}!</b>`,
        `<b>Mas’ul tashkilot:</b> ${this.escapeHtml(input.organizationName || "Mas’ul tashkilot")}`,
      ];
      if (includeQuote && input.originalMessage?.trim()) {
        parts.push("", `<blockquote>${this.escapeHtml(truncateText(input.originalMessage, 220))}</blockquote>`);
      }
      parts.push(
        "",
        this.escapeHtml(input.resolution),
        "",
        `<blockquote>Rasmiy murojaat yuborish uchun botimizdan foydalaning: @${this.escapeHtml(botUser)}</blockquote>`,
      );
      return parts.join("\n");
    };

    let sentMsgId: string | null = null;
    let lastErrBody = "";
    let delivered = false;

    if (hasValidReplyId) {
      delivered = await this.sendPayload(
        {
          chat_id: input.chatId,
          text: buildBody(false),
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_parameters: {
            message_id: msgId,
            allow_sending_without_reply: false,
          },
        },
        "Guruh reply xabari yuborilmadi",
        (id) => {
          sentMsgId = id;
        },
        (err) => {
          lastErrBody = err;
        },
      );
    }

    // Smart fallback: if citizen deleted their original message in the group (or messageId missing),
    // still deliver the official answer to the group quoting their appeal instead of dropping it silently!
    if (
      !delivered &&
      (!hasValidReplyId ||
        /message to be replied not found|reply message not found|message_id_invalid|replied message not found/i.test(
          lastErrBody,
        ))
    ) {
      delivered = await this.sendPayload(
        {
          chat_id: input.chatId,
          text: buildBody(true),
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        },
        "Guruh fallback javobi yuborilmadi",
        (id) => {
          sentMsgId = id;
        },
      );
    }

    if (delivered && input.resolutionPhotos && input.resolutionPhotos.length > 0) {
      await this.sendResolutionAttachments(input.chatId, input.resolutionPhotos, {
        replyToMessageId: sentMsgId ?? (hasValidReplyId ? msgId : undefined),
        caption: `📎 <b>${this.escapeHtml(input.organizationName || "Mas’ul tashkilot")}</b> — tasdiqlovchi dalillar`,
      });
    }

    return delivered;
  }

  async sendCombinedSignalGroupResolution(input: {
    chatId: string;
    replyToMessageId: string | number;
    senderName: string | null;
    originalMessage?: string | null;
    entries: Array<{
      organizationName: string;
      resolution: string;
      resolutionPhotos?: Array<{ kind: string; path: string; originalName?: string | null }>;
    }>;
    botUsername?: string;
  }): Promise<boolean> {
    if (!env.botToken || !input.chatId || input.entries.length === 0) return false;
    const msgId = Number(input.replyToMessageId);
    const hasValidReplyId = Number.isFinite(msgId) && msgId > 0;

    if (input.entries.length === 1) {
      return this.sendSignalGroupResolution({
        chatId: input.chatId,
        replyToMessageId: msgId,
        senderName: input.senderName,
        organizationName: input.entries[0].organizationName,
        resolution: input.entries[0].resolution,
        originalMessage: input.originalMessage,
        resolutionPhotos: input.entries[0].resolutionPhotos,
        botUsername: input.botUsername,
      });
    }

    const botUser = (input.botUsername || "e_murojaat_bot").replace(/^@/, "");
    const greeting = `Hurmatli <b>${this.escapeHtml(input.senderName?.trim() || "Fuqaro")}</b>!`;
    const footer = `<blockquote>@${this.escapeHtml(botUser)}</blockquote>`;

    const buildText = (maxPerEntry: number, includeQuote: boolean) => {
      const blocks = input.entries.map((entry, idx) => {
        const resClean = truncateText(entry.resolution.trim(), maxPerEntry);
        return `<b>${idx + 1}. Mas'ul tashkilot:</b> ${this.escapeHtml(entry.organizationName)}\n${this.escapeHtml(resClean)}`;
      });
      const quoteBlock =
        includeQuote && input.originalMessage?.trim()
          ? [`<blockquote>${this.escapeHtml(truncateText(input.originalMessage, 200))}</blockquote>`, ""]
          : [];
      return [greeting, "", ...quoteBlock, ...blocks.flatMap((b) => [b, ""]), footer].join("\n");
    };

    const fitText = (includeQuote: boolean) => {
      let text = buildText(1800, includeQuote);
      if (text.length > 3900) {
        const overhead = greeting.length + footer.length + input.entries.length * 140 + (includeQuote ? 260 : 40);
        const budget = Math.max(120, Math.floor((3900 - overhead) / input.entries.length));
        text = buildText(budget, includeQuote);
      }
      if (text.length > 3900) {
        text = buildText(Math.max(80, Math.floor(2400 / input.entries.length)), includeQuote);
      }
      return text;
    };

    let sentMsgId: string | null = null;
    let lastErrBody = "";
    let delivered = false;

    if (hasValidReplyId) {
      delivered = await this.sendPayload(
        {
          chat_id: input.chatId,
          text: fitText(false),
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          reply_parameters: {
            message_id: msgId,
            allow_sending_without_reply: false,
          },
        },
        "Guruh birlashgan reply xabari yuborilmadi",
        (id) => {
          sentMsgId = id;
        },
        (err) => {
          lastErrBody = err;
        },
      );
    }

    if (
      !delivered &&
      (!hasValidReplyId ||
        /message to be replied not found|reply message not found|message_id_invalid|replied message not found/i.test(
          lastErrBody,
        ))
    ) {
      delivered = await this.sendPayload(
        {
          chat_id: input.chatId,
          text: fitText(true),
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        },
        "Guruh birlashgan fallback javobi yuborilmadi",
        (id) => {
          sentMsgId = id;
        },
      );
    }

    if (delivered) {
      const allPhotos = input.entries.flatMap((e) => e.resolutionPhotos ?? []);
      if (allPhotos.length > 0) {
        await this.sendResolutionAttachments(input.chatId, allPhotos, {
          replyToMessageId: sentMsgId ?? (hasValidReplyId ? msgId : undefined),
          caption: "📎 Mas’ul tashkilotlar taqdim etgan tasdiqlovchi dalillar",
        });
      }
    }

    return delivered;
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
    originalMessage?: string | null;
    groupTitle?: string | null;
  }) {
    const lines = [
      "💬 <b>" + this.escapeHtml(input.title) + "</b> · <code>" + this.escapeHtml(input.publicNo) + "</code>",
    ];
    if (input.groupTitle?.trim()) {
      lines.push(`<b>Guruh:</b> ${this.escapeHtml(truncateText(input.groupTitle, 90))}`);
    }
    if (input.originalMessage?.trim()) {
      lines.push(
        "",
        "<b>Sizning ushbu murojaatingiz:</b>",
        `<blockquote>${this.escapeHtml(truncateText(input.originalMessage, 600))}</blockquote>`,
      );
    }
    lines.push("", this.escapeHtml(input.body));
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
    kind: "signal" | "issue" | "reply" | "reminder" | "transfer" | "recheck";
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

      const typeLabel =
        input.kind === "recheck"
          ? "Qayta tekshiruv (Ijroga qaytarildi)"
          : input.kind === "transfer"
            ? "Yo‘nalishni o‘zgartirish"
            : input.kind === "reminder"
              ? "Guruhga eslatma"
              : input.kind === "reply"
                ? "Guruhga javob"
                : input.kind === "signal"
                  ? "Signal (Muammo emas)"
                  : "Murojaat (Rad etish)";

      const heading =
        input.kind === "recheck"
          ? "🔄 <b>Murojaat qayta ijroga qaytarildi</b>"
          : "↩️ <b>So'rovingiz qaytarildi</b>";
      const noteLabel = input.kind === "recheck" ? "Admin ko‘rsatmasi" : "Operator izohi";

      const lines = [
        heading,
        "",
        `<b>Turi:</b> ${this.escapeHtml(typeLabel)}`,
        `<b>Ob'yekt:</b> ${this.escapeHtml(truncateText(input.label, 140))}`,
        `<b>${noteLabel}:</b> ${this.escapeHtml(truncateText(input.note, 300))}`,
        "",
        `<a href="${ADMIN_URL}${input.linkPath}">Admin panelda ochish</a>`,
      ];

      await this.send(user.telegramId, lines.join("\n"));
    } catch (error) {
      this.logger.warn(`notifyStaffReturned xatosi: ${(error as Error).message}`);
    }
  }

  async loadApprovalCard(kind: ApprovalKind, id: string): Promise<RenderedApprovalCard | null> {
    if (!id) return null;

    if (kind === "signal") {
      const s = await this.prisma.groupSignal.findUnique({
        where: { id },
        select: {
          id: true,
          chatId: true,
          messageId: true,
          status: true,
          severity: true,
          summary: true,
          originalText: true,
          senderName: true,
          senderUsername: true,
          senderPhone: true,
          sentAt: true,
          createdAt: true,
          dismissRequestedAt: true,
          dismissReason: true,
          dismissedReason: true,
          suggestedCategoryId: true,
          category: { select: { name: true } },
          suggestedCategory: { select: { name: true } },
          dismissRequestedUser: { select: { firstName: true, lastName: true, username: true, phone: true } },
          group: {
            select: {
              title: true,
              username: true,
              mahalla: { select: { name: true, district: { select: { name: true } } } },
            },
          },
        },
      });
      if (!s || s.status !== "dismiss_pending") return null;
      return renderSignalApprovalCard({
        id: s.id,
        severity: s.severity,
        summary: s.summary,
        originalText: s.originalText,
        senderName: s.senderName,
        senderUsername: s.senderUsername,
        senderPhone: s.senderPhone,
        sentAt: s.sentAt,
        createdAt: s.createdAt,
        dismissRequestedAt: s.dismissRequestedAt,
        dismissReason: s.dismissReason ?? s.dismissedReason,
        categoryName: s.category?.name ?? null,
        suggestedCategoryId: s.suggestedCategoryId,
        suggestedCategoryName: s.suggestedCategory?.name ?? null,
        groupTitle: s.group.title,
        messageLink: buildSignalMessageLink(s.chatId, s.group.username, s.messageId),
        districtName: s.group.mahalla?.district?.name ?? null,
        mahallaName: s.group.mahalla?.name ?? null,
        requester: s.dismissRequestedUser,
      });
    }

    if (kind === "reminder") {
      const b = await this.prisma.broadcast.findUnique({
        where: { id },
        select: {
          id: true,
          title: true,
          text: true,
          chatIds: true,
          reviewState: true,
          status: true,
          createdAt: true,
          district: { select: { name: true } },
          author: { select: { firstName: true, lastName: true, username: true, phone: true } },
        },
      });
      if (!b || b.reviewState !== "pending" || b.status !== "draft") return null;
      const groups = b.chatIds.length
        ? await this.prisma.telegramGroup.findMany({
            where: { chatId: { in: b.chatIds } },
            select: { title: true, mahalla: { select: { name: true } } },
            orderBy: { title: "asc" },
          })
        : [];
      return renderReminderApprovalCard({
        id: b.id,
        title: b.title,
        text: b.text,
        districtName: b.district?.name ?? null,
        groupCount: b.chatIds.length,
        groupTitles: groups.map((g) => g.mahalla?.name || g.title),
        createdAt: b.createdAt,
        author: b.author,
      });
    }

    const issue = await this.prisma.issue.findUnique({
      where: { id },
      select: {
        id: true,
        publicNo: true,
        status: true,
        title: true,
        body: true,
        address: true,
        dueAt: true,
        sourceMeta: true,
        resolution: true,
        groupReplySentAt: true,
        replyDraft: true,
        replyReviewReason: true,
        replyRequester: true,
        rejectPending: true,
        rejectRequestReason: true,
        rejectRequestedUser: { select: { firstName: true, lastName: true, username: true, phone: true } },
        operatorTask: true,
        operatorReason: true,
        operatorRequester: true,
        operatorTargetId: true,
        category: { select: { name: true, orgName: true } },
        mahalla: { select: { name: true, districtId: true, district: { select: { name: true } } } },
        citizen: { select: { phone: true } },
        assignee: { select: { firstName: true, lastName: true, username: true, phone: true } },
        attachments: { select: { purpose: true } },
        _count: { select: { attachments: true } },
      },
    });
    if (!issue) return null;
    const resolutionPhotoCount = issue.attachments.filter((a) => a.purpose === "resolution").length;

    const meta =
      issue.sourceMeta && typeof issue.sourceMeta === "object" && !Array.isArray(issue.sourceMeta)
        ? (issue.sourceMeta as Record<string, unknown>)
        : null;
    const originalText =
      typeof meta?.originalText === "string" && meta.originalText.trim() ? meta.originalText.trim() : null;
    const metaPhone =
      typeof meta?.senderPhone === "string" && meta.senderPhone.trim() ? meta.senderPhone.trim() : null;
    const phone = issue.citizen?.phone?.trim() || metaPhone;

    if (kind === "reply") {
      if (!issue.replyDraft || issue.status === "resolved" || issue.status === "rejected") return null;
      const reqUser = issue.replyRequester
        ? await this.prisma.user.findUnique({
            where: { id: issue.replyRequester },
            select: { firstName: true, lastName: true, username: true, phone: true },
          })
        : issue.assignee;
      return renderReplyApprovalCard({
        id: issue.id,
        publicNo: issue.publicNo,
        title: issue.title,
        body: issue.body,
        originalText,
        categoryName: issue.category.name,
        orgName: issue.category.orgName,
        districtName: issue.mahalla?.district?.name ?? null,
        mahallaName: issue.mahalla?.name ?? null,
        dueAt: issue.dueAt,
        replyDraft: issue.replyDraft,
        replyReviewReason: issue.replyReviewReason,
        requester: reqUser,
        attachmentCount: issue._count.attachments,
        resolutionPhotoCount,
      });
    }

    if (kind === "issue") {
      if (!issue.rejectPending || issue.status === "resolved" || issue.status === "rejected") return null;
      return renderIssueRejectApprovalCard({
        id: issue.id,
        publicNo: issue.publicNo,
        title: issue.title,
        body: issue.body,
        originalText,
        categoryName: issue.category.name,
        districtName: issue.mahalla?.district?.name ?? null,
        mahallaName: issue.mahalla?.name ?? null,
        address: issue.address,
        phone,
        dueAt: issue.dueAt,
        rejectReason: issue.rejectRequestReason,
        requester: issue.rejectRequestedUser,
        attachmentCount: issue._count.attachments,
      });
    }

    if (kind === "transfer") {
      if (issue.operatorTask !== "transfer") return null;
      const [targetCat, reqUser, targetRule] = await Promise.all([
        issue.operatorTargetId
          ? this.prisma.issueCategory.findUnique({
              where: { id: issue.operatorTargetId },
              select: { name: true },
            })
          : Promise.resolve(null),
        issue.operatorRequester
          ? this.prisma.user.findUnique({
              where: { id: issue.operatorRequester },
              select: { firstName: true, lastName: true, username: true, phone: true },
            })
          : Promise.resolve(null),
        issue.operatorTargetId && issue.mahalla?.districtId
          ? this.prisma.districtAssignee.findFirst({
              where: {
                districtId: issue.mahalla.districtId,
                categoryId: issue.operatorTargetId,
                isActive: true,
              },
              select: { user: { select: { firstName: true, lastName: true, phone: true } } },
            })
          : Promise.resolve(null),
      ]);
      const targetAssigneeName = targetRule?.user
        ? [targetRule.user.firstName, targetRule.user.lastName].filter(Boolean).join(" ")
        : null;
      return renderTransferApprovalCard({
        id: issue.id,
        publicNo: issue.publicNo,
        title: issue.title,
        body: issue.body,
        originalText,
        fromCategoryName: issue.category.name,
        toCategoryName: targetCat?.name ?? "Yangi yo‘nalish",
        targetAssigneeName,
        districtName: issue.mahalla?.district?.name ?? null,
        mahallaName: issue.mahalla?.name ?? null,
        reason: issue.operatorReason,
        requester: reqUser,
        attachmentCount: issue._count.attachments,
      });
    }

    if (kind === "recheck") {
      if (issue.operatorTask !== "recheck") return null;
      const assigneeName = issue.assignee
        ? [issue.assignee.firstName, issue.assignee.lastName].filter(Boolean).join(" ")
        : null;
      return renderRecheckApprovalCard({
        id: issue.id,
        publicNo: issue.publicNo,
        categoryName: issue.category.name,
        districtName: issue.mahalla?.district?.name ?? null,
        mahallaName: issue.mahalla?.name ?? null,
        assigneeName,
        resolution: issue.resolution,
        groupReplySentAt: issue.groupReplySentAt,
        citizenComplaint: issue.operatorReason,
        attachmentCount: issue._count.attachments,
        resolutionPhotoCount,
      });
    }

    return null;
  }

  async notifyAdminsApproval(input: {
    districtId: string | null | undefined;
    kind: "reply" | "recheck";
    issueId: string;
    requesterUserId?: string;
    directionName: string | null;
    reason: string;
    itemLabel?: string;
  }): Promise<void> {
    try {
      const [admins, richCard] = await Promise.all([
        this.prisma.user.findMany({
          where: {
            role: { in: ["admin", "owner"] },
            isActive: true,
            isArchived: false,
            telegramId: { not: null },
            OR: [
              { scopeKind: "province" },
              ...(input.districtId ? [{ scopeKind: "district" as const, districtId: input.districtId }] : []),
            ],
          },
          select: { id: true, telegramId: true },
        }),
        this.loadApprovalCard(input.kind, input.issueId).catch(() => null),
      ]);

      if (admins.length === 0) return;

      if (richCard) {
        for (const adm of admins) {
          if (!adm.telegramId || (input.requesterUserId && adm.id === input.requesterUserId)) continue;
          const chatId = adm.telegramId;
          await this.sendPayload(
            {
              chat_id: chatId,
              text: richCard.html,
              parse_mode: "HTML",
              link_preview_options: { is_disabled: true },
              reply_markup: { inline_keyboard: richCard.buttons },
            },
            "Admin tasdiqlash xabari yuborilmadi",
            (msgId) => {
              void this.trackApprovalBotMessage(input.kind, input.issueId, chatId, msgId);
            },
          );
        }
        return;
      }

      const link =
        input.kind === "recheck"
          ? `${ADMIN_URL}/approvals?tab=reviews`
          : `${ADMIN_URL}/issues/${encodeURIComponent(input.issueId)}#reply-review`;
      const text = [
        input.kind === "recheck"
          ? "🔄 <b>Admin tekshiruvi · Fuqaro e’tirozi</b>"
          : "✉️ <b>Admin tekshiruvi · Yakuniy javob</b>",
        "",
        `<b>Tashkilot:</b> ${this.escapeHtml(input.directionName ?? "Noma'lum")}`,
        input.itemLabel ? `<b>Murojaat:</b> ${this.escapeHtml(truncateText(input.itemLabel, 140))}` : null,
        `<b>Sabab:</b> ${this.escapeHtml(truncateText(input.reason, 300))}`,
        "",
        `<a href="${link}">Panelda ochish</a>`,
      ]
        .filter((l): l is string => l !== null)
        .join("\n");

      for (const adm of admins) {
        if (!adm.telegramId || (input.requesterUserId && adm.id === input.requesterUserId)) continue;
        const chatId = adm.telegramId;
        await this.send(chatId, text, (msgId) => {
          void this.trackApprovalBotMessage(input.kind, input.issueId, chatId, msgId);
        });
      }
    } catch (error) {
      this.logger.warn(`notifyAdminsApproval xatosi: ${(error as Error).message}`);
    }
  }

  async notifyDistrictOperatorsApproval(input: {
    districtId: string | null | undefined;
    kind: ApprovalKind;
    issueId?: string;
    signalId?: string;
    broadcastId?: string;
    requesterUserId: string;
    directionName: string | null;
    reason: string;
    itemLabel?: string;
  }): Promise<void> {
    try {
      if (!input.districtId) return;

      const entityId =
        input.kind === "signal"
          ? input.signalId
          : input.kind === "reminder"
            ? input.broadcastId
            : input.issueId;

      const [requester, operators, richCard] = await Promise.all([
        input.requesterUserId
          ? this.prisma.user.findUnique({
              where: { id: input.requesterUserId },
              select: { firstName: true, lastName: true, username: true },
            })
          : Promise.resolve(null),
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
        entityId ? this.loadApprovalCard(input.kind, entityId).catch(() => null) : Promise.resolve(null),
      ]);

      if (operators.length === 0) return;

      if (richCard) {
        for (const op of operators) {
          if (!op.telegramId || (input.requesterUserId && op.id === input.requesterUserId)) continue;
          const chatId = op.telegramId;
          await this.sendPayload(
            {
              chat_id: chatId,
              text: richCard.html,
              parse_mode: "HTML",
              link_preview_options: { is_disabled: true },
              reply_markup: { inline_keyboard: richCard.buttons },
            },
            "Operator tasdiqlash xabari yuborilmadi",
            (msgId) => {
              if (entityId) void this.trackApprovalBotMessage(input.kind, entityId, chatId, msgId);
            },
          );
        }
        return;
      }

      const kindLabel =
        input.kind === "transfer"
          ? "Murojaatni boshqa yo‘nalishga o‘tkazish"
          : input.kind === "recheck"
            ? "Fuqaro muammo davom etayotganini bildirdi"
            : input.kind === "reminder"
              ? "Guruhga eslatma"
              : input.kind === "reply"
                ? "Guruhga javob"
                : input.kind === "signal"
                  ? "Signal — Muammo emas"
                  : "Murojaat — Rad etish";
      const requesterName =
        input.kind === "recheck"
          ? "Fuqaro"
          : [requester?.firstName, requester?.lastName].filter(Boolean).join(" ") ||
            requester?.username ||
            "Xodim";
      const link =
        input.kind === "transfer" || input.kind === "recheck"
          ? ADMIN_URL + "/approvals?tab=reviews"
          : input.kind === "reminder"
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
        if (!op.telegramId || (input.requesterUserId && op.id === input.requesterUserId)) continue;
        const chatId = op.telegramId;
        await this.send(chatId, text, (msgId) => {
          if (entityId) void this.trackApprovalBotMessage(input.kind, entityId, chatId, msgId);
        });
      }
    } catch (error) {
      this.logger.warn(`notifyDistrictOperatorsApproval xatosi: ${(error as Error).message}`);
    }
  }

  async trackApprovalBotMessage(
    kind: ApprovalKind,
    itemId: string,
    chatId: string,
    messageId: string,
  ): Promise<void> {
    if (!itemId || !chatId || !messageId) return;
    await this.prisma.approvalBotMessage
      .upsert({
        where: {
          kind_itemId_chatId_messageId: { kind, itemId, chatId, messageId },
        },
        create: { kind, itemId, chatId, messageId },
        update: {},
      })
      .catch(() => undefined);
  }

  async clearApprovalBotMessages(
    kind: ApprovalKind,
    itemId: string,
    opts?: { excludeChatId?: string; excludeMessageId?: string },
  ): Promise<void> {
    if (!itemId) return;
    try {
      const rows = await this.prisma.approvalBotMessage.findMany({
        where: { kind, itemId },
        select: { id: true, chatId: true, messageId: true },
      });
      if (rows.length === 0) return;

      await this.prisma.approvalBotMessage.deleteMany({ where: { kind, itemId } });
      if (!env.botToken) return;

      for (const row of rows) {
        if (
          opts?.excludeChatId &&
          opts?.excludeMessageId &&
          row.chatId === opts.excludeChatId &&
          row.messageId === opts.excludeMessageId
        ) {
          continue;
        }
        const msgIdNum = Number(row.messageId);
        if (!Number.isFinite(msgIdNum) || msgIdNum <= 0) continue;

        const delRes = await fetch(`${TELEGRAM_API}/bot${env.botToken}/deleteMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: row.chatId, message_id: msgIdNum }),
          signal: AbortSignal.timeout(8_000),
        }).catch(() => null);

        if (delRes?.ok) continue;
        const delText = delRes ? await delRes.text().catch(() => "") : "";
        if (/message to delete not found|message_id_invalid/i.test(delText)) continue;

        // Fallback if message is older than 48h and Telegram disallows deletion: clear buttons & mark handled.
        await fetch(`${TELEGRAM_API}/bot${env.botToken}/editMessageText`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: row.chatId,
            message_id: msgIdNum,
            text: "✅ Ushbu tasdiqlash so‘rovi panelda ko‘rib chiqildi.",
            reply_markup: { inline_keyboard: [] },
          }),
          signal: AbortSignal.timeout(8_000),
        }).catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(`clearApprovalBotMessages xatosi (${kind}/${itemId}): ${(error as Error).message}`);
    }
  }

  private async send(
    chatId: string,
    text: string,
    posted?: (messageId: string) => void,
  ): Promise<void> {
    await this.sendPayload(
      {
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      },
      "Telegram xabari yuborilmadi",
      posted,
    );
  }

  private async sendPayload(
    payload: Record<string, unknown>,
    errorLabel: string,
    posted?: (messageId: string) => void,
    onErrorBody?: (body: string) => void,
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

        onErrorBody?.(body);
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
