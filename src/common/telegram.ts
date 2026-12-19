/**
 * TELEGRAM BOT API — SERVER TOMONIDAN YUBORISH.
 *
 * ── NIMA UCHUN SERVER YUBORADI, BOT EMAS ──────────────────────────────
 *
 * ⚠️ BOT — KUZATUVCHI VA SUHBATDOSH, TARQATUVCHI EMAS. Tarqatma
 * minglab xabar bo'lishi mumkin va uni botga topshirish ikki
 * muammoni tug'dirardi: (1) bot qayta ishga tushganda navbat
 * yo'qolardi, (2) `getUpdates` oqimi tarqatma davomida sekinlashardi
 * — ya'ni xavfsizlik qalqoni ham, kuzatuv ham kechikardi.
 *
 * ⚠️ SERVERDA ESA HOLAT BAZADA (`Broadcast`): jarayon uzilsa ham
 * qayerda to'xtagani ko'rinadi.
 *
 * ── NIMA UCHUN AYRIM FAYL ─────────────────────────────────────────────
 *
 * ⚠️ UCHINCHI NUSXANING OLDINI OLADI: `sendMessage` chaqiruvi avval
 * `issue-notify.service.ts` da ham, `citizens.service.ts` da ham
 * ALOHIDA yozilgan edi. Uchinchisi qo'shilganda "`parse_mode` qayerda
 * HTML, qayerda yo'q" degan savol paydo bo'lardi.
 */

import * as fs from "fs";
import * as path from "path";
import { Logger } from "@nestjs/common";

import { env } from "../config/env.config";

const TELEGRAM_API = "https://api.telegram.org";

const logger = new Logger("Telegram");

/**
 * ⚠️ `parse_mode: HTML` BILAN YUBORILADIGAN MATN UCHUN. Belgilar
 * qochirilmasa, fuqaro yozgan `<` xabarni butunlay RAD ETTIRARDI
 * (Telegram 400) — ya'ni bitta belgi tufayli xabar yetib bormasdi.
 */
export const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface TelegramResult {
  ok: boolean;
  fileId?: string;
  /** Telegram tushuntirishi — panelda sabab sifatida ko'rsatiladi. */
  description?: string;
  /** `429` da Telegram necha soniya kutishni aytadi. */
  retryAfter?: number;
  /**
   * ODAM BOTNI BLOKLAGAN (yoki chat yo'q) — NOSOZLIK EMAS.
   *
   * ⚠️ TARMOQ XATOSIDAN AJRATILADI: bloklangan manzilga qayta
   * yuborish BEFOYDA, tarmoq xatosi esa aynan qayta yuborishni
   * talab qiladi. Bitta "failed" ga qo'shilsa, operator har
   * tarqatmadan keyin yuzlab "xato"ni ko'rib, sababini izlab
   * yurardi — holbuki ularning hammasi normal hol.
   */
  blocked?: boolean;
  /** Yuborilgan xabar id'si — qadash (`pin`) uchun kerak. */
  messageId?: number;
}

/**
 * "BLOKLANGAN" DEB HISOBLANADIGAN JAVOBLAR.
 *
 * ⚠️ MATN BO'YICHA ANIQLANADI, CHUNKI TELEGRAM KOD BERMAYDI:
 * hamma holat uchun `403` yoki `400` qaytadi va farqni faqat
 * `description` dan bilish mumkin.
 */
const BLOCKED_PATTERNS = [
  "bot was blocked by the user",
  "user is deactivated",
  "chat not found",
  "bot was kicked",
  "peer_id_invalid",
  "the group chat was deleted",
  "bot is not a member",
];

const isBlockedDescription = (description?: string): boolean => {
  if (!description) return false;
  const text = description.toLowerCase();
  return BLOCKED_PATTERNS.some((pattern) => text.includes(pattern));
};

/**
 * INLINE TUGMA — FAQAT HAVOLALI.
 *
 * ⚠️ `callback_data` QO'LLAB-QUVVATLANMAYDI: bosilganda botga
 * hodisa keladi va uni ishlovchi kod kerak bo'lardi — aks holda
 * tugma bosiladi-yu, hech narsa bo'lmaydi.
 */
export interface TelegramButton {
  text: string;
  url: string;
}

export interface SendOptions {
  /** `plain` bo'lsa matn EKRANLANADI (standart). */
  html?: boolean;
  disablePreview?: boolean;
  silent?: boolean;
  buttons?: TelegramButton[];
}

/**
 * ⚠️ TUGMALAR BITTA USTUNDA: ikki ustunli joylashuvda uzun matnli
 * tugma qirqilardi va telefonda u ayniqsa yomon ko'rinardi.
 */
const replyMarkup = (buttons?: TelegramButton[]): Record<string, unknown> | undefined =>
  buttons && buttons.length > 0
    ? { inline_keyboard: buttons.map((button) => [{ text: button.text, url: button.url }]) }
    : undefined;

/**
 * BITTA CHAQIRUV.
 *
 * ⚠️ XATO OTILMAYDI: tarqatma BITTA manzilda to'xtamasligi kerak —
 * kimdir botni bloklagan bo'lsa (403), qolgan ming kishiga xabar
 * baribir ketishi kerak.
 */
export const callTelegram = async (
  method: string,
  payload: Record<string, unknown>,
): Promise<TelegramResult> => {
  if (!env.botToken) {
    return { ok: false, description: "BOT_TOKEN sozlanmagan" };
  }

  try {
    const response = await fetch(`${TELEGRAM_API}/bot${env.botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      // ⚠️ TIMEOUT MAJBURIY: javobsiz so'rov tarqatmani butunlay
      // muzlatib qo'yardi va `Broadcast.status` abadiy `sending` da
      // qolardi.
      signal: AbortSignal.timeout(20_000),
    });

    const body = (await response.json().catch(() => null)) as
      | {
          ok?: boolean;
          description?: string;
          parameters?: { retry_after?: number };
          result?: { message_id?: number };
        }
      | null;

    if (response.ok && body?.ok) {
      return { ok: true, messageId: body.result?.message_id };
    }

    const description = body?.description ?? `HTTP ${response.status}`;

    return {
      ok: false,
      description,
      retryAfter: body?.parameters?.retry_after,
      blocked: isBlockedDescription(description),
    };
  } catch (error) {
    logger.warn(`${method} xatosi: ${(error as Error).message}`);
    return { ok: false, description: (error as Error).message };
  }
};

/**
 * Oddiy matnli xabar (HTML).
 *
 * ⚠️ `options` IXTIYORIY VA STANDART QIYMATLAR ESKI XATTI-HARAKAT
 * BILAN AYNI: bu funksiyani o'nlab joy chaqiradi (javob, e'lon,
 * ogohlantirish) va standart o'zgarsa, ularning hammasi jimgina
 * boshqacha ishlab ketardi.
 */
export const sendMessage = (
  chatId: string,
  html: string,
  options: SendOptions = {},
): Promise<TelegramResult> =>
  callTelegram("sendMessage", {
    chat_id: chatId,
    text: html,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: options.disablePreview !== false },
    ...(options.silent ? { disable_notification: true } : {}),
    ...(replyMarkup(options.buttons) ? { reply_markup: replyMarkup(options.buttons) } : {}),
  });

/**
 * XABARNI CHATGA QADAYDI.
 *
 * ⚠️ FAQAT GURUH VA KANALDA: shaxsiy chatda Telegram uni rad etadi
 * va tarqatma hisobotida yolg'on "xato" paydo bo'lardi.
 *
 * ⚠️ OVOZSIZ QADALADI: qadash haqidagi xizmat xabari guruhda
 * yana bitta bildirishnoma bo'lib, e'lonning o'zini pastga
 * surib yuborardi.
 */
export const pinChatMessage = (
  chatId: string,
  messageId: number,
  options?: { disableNotification?: boolean },
): Promise<TelegramResult> =>
  callTelegram("pinChatMessage", {
    chat_id: chatId,
    message_id: messageId,
    disable_notification: options?.disableNotification ?? true,
  });

export type TelegramMediaType = "photo" | "video" | "document";

const truncateTelegramCaption = (caption?: string): string | undefined => {
  if (!caption) return undefined;
  if (caption.length <= 1024) return caption;
  let cut = caption.slice(0, 1020);
  cut = cut.replace(/<[^>]*$/, "");
  return `${cut}…`;
};

export const sendMedia = async (
  chatId: string,
  params: {
    mediaType: TelegramMediaType;
    mediaPath?: string | null;
    fileId?: string | null;
    mediaName?: string | null;
    caption?: string;
    replyToMessageId?: number | string | null;
    options?: SendOptions;
  },
): Promise<TelegramResult> => {
  if (!env.botToken) {
    return { ok: false, description: "BOT_TOKEN sozlanmagan" };
  }
  const method =
    params.mediaType === "photo"
      ? "sendPhoto"
      : params.mediaType === "video"
        ? "sendVideo"
        : "sendDocument";
  const field = params.mediaType;
  const caption = truncateTelegramCaption(params.caption);
  const opts = params.options ?? {};
  const rm = replyMarkup(opts.buttons);
  const replyMsgId =
    params.replyToMessageId !== undefined && params.replyToMessageId !== null
      ? Number(params.replyToMessageId)
      : NaN;
  const replyParams =
    Number.isFinite(replyMsgId) && replyMsgId > 0
      ? { message_id: replyMsgId, allow_sending_without_reply: true }
      : undefined;

  if (params.fileId) {
    return callTelegram(method, {
      chat_id: chatId,
      [field]: params.fileId,
      ...(caption ? { caption, parse_mode: "HTML" } : {}),
      ...(params.mediaType === "video" ? { supports_streaming: true } : {}),
      ...(replyParams ? { reply_parameters: replyParams } : {}),
      ...(opts.silent ? { disable_notification: true } : {}),
      ...(rm ? { reply_markup: rm } : {}),
    });
  }

  if (!params.mediaPath) {
    return { ok: false, description: "Media fayl yo'li ko'rsatilmagan" };
  }

  try {
    const buf = await fs.promises.readFile(params.mediaPath);
    const filename = params.mediaName?.trim() || path.basename(params.mediaPath);
    const form = new FormData();
    form.append("chat_id", chatId);
    form.append(field, new Blob([buf]), filename);
    if (caption) {
      form.append("caption", caption);
      form.append("parse_mode", "HTML");
    }
    if (params.mediaType === "video") {
      form.append("supports_streaming", "true");
    }
    if (replyParams) {
      form.append("reply_parameters", JSON.stringify(replyParams));
    }
    if (opts.silent) {
      form.append("disable_notification", "true");
    }
    if (rm) {
      form.append("reply_markup", JSON.stringify(rm));
    }
    const response = await fetch(`${TELEGRAM_API}/bot${env.botToken}/${method}`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await response.json().catch(() => null)) as {
      ok?: boolean;
      description?: string;
      parameters?: { retry_after?: number };
      result?: {
        message_id?: number;
        photo?: Array<{ file_id?: string }>;
        video?: { file_id?: string };
        document?: { file_id?: string };
      };
    } | null;
    if (response.ok && body?.ok) {
      const res = body.result;
      const extractedFileId =
        res?.photo?.[res.photo.length - 1]?.file_id ??
        res?.video?.file_id ??
        res?.document?.file_id;
      return { ok: true, messageId: res?.message_id, fileId: extractedFileId };
    }
    const description = body?.description ?? `HTTP ${response.status}`;
    return {
      ok: false,
      description,
      retryAfter: body?.parameters?.retry_after,
      blocked: isBlockedDescription(description),
    };
  } catch (error) {
    logger.warn(`${method} xatosi: ${(error as Error).message}`);
    return { ok: false, description: (error as Error).message };
  }
};

/**
 * Sends 2–10 media files as a single neat Telegram album (`sendMediaGroup`).
 * Caller must ensure items are either all photo/video OR all document (Telegram API rule).
 */
export const sendMediaAlbum = async (
  chatId: string,
  items: Array<{
    mediaType: TelegramMediaType;
    mediaPath: string;
    mediaName?: string | null;
    caption?: string;
  }>,
  options?: {
    replyToMessageId?: number | string | null;
    silent?: boolean;
  },
): Promise<TelegramResult> => {
  if (!env.botToken) {
    return { ok: false, description: "BOT_TOKEN sozlanmagan" };
  }
  const batch = items.slice(0, 10);
  if (batch.length < 2) {
    return { ok: false, description: "Album uchun kamida 2 ta fayl kerak" };
  }

  try {
    const form = new FormData();
    form.append("chat_id", chatId);

    const mediaDescriptor: Array<Record<string, unknown>> = [];
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i]!;
      const buf = await fs.promises.readFile(item.mediaPath);
      const attachKey = `file${i}`;
      const filename = item.mediaName?.trim() || path.basename(item.mediaPath);
      form.append(attachKey, new Blob([buf]), filename);

      const cap = truncateTelegramCaption(item.caption);
      mediaDescriptor.push({
        type: item.mediaType,
        media: `attach://${attachKey}`,
        ...(item.mediaType === "video" ? { supports_streaming: true } : {}),
        ...(cap ? { caption: cap, parse_mode: "HTML" } : {}),
      });
    }

    form.append("media", JSON.stringify(mediaDescriptor));

    const replyMsgId =
      options?.replyToMessageId !== undefined && options?.replyToMessageId !== null
        ? Number(options.replyToMessageId)
        : NaN;
    if (Number.isFinite(replyMsgId) && replyMsgId > 0) {
      form.append(
        "reply_parameters",
        JSON.stringify({ message_id: replyMsgId, allow_sending_without_reply: true }),
      );
    }
    if (options?.silent) {
      form.append("disable_notification", "true");
    }

    const response = await fetch(`${TELEGRAM_API}/bot${env.botToken}/sendMediaGroup`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(90_000),
    });
    const body = (await response.json().catch(() => null)) as {
      ok?: boolean;
      description?: string;
      parameters?: { retry_after?: number };
      result?: Array<{ message_id?: number }>;
    } | null;

    if (response.ok && body?.ok) {
      return { ok: true, messageId: body.result?.[0]?.message_id };
    }
    const description = body?.description ?? `HTTP ${response.status}`;
    logger.warn(`sendMediaGroup xatosi: ${description}`);
    return {
      ok: false,
      description,
      retryAfter: body?.parameters?.retry_after,
      blocked: isBlockedDescription(description),
    };
  } catch (error) {
    logger.warn(`sendMediaGroup xatosi: ${(error as Error).message}`);
    return { ok: false, description: (error as Error).message };
  }
};

/**
 * XABARNI UZATADI — "Forwarded from" sarlavhasi BILAN.
 *
 * ⚠️ `copyMessage` DAN FARQI KO'RINADIGAN: forward manbani ko'rsatadi
 * (kanal/odam nomi), nusxa esa botning o'z xabari bo'lib ko'rinadi.
 * Qaysi biri kerakligi — YUBORUVCHINING qarori, shuning uchun ikkisi
 * ham bor.
 */
export const forwardMessage = (
  chatId: string,
  fromChatId: string,
  messageId: string,
  options: SendOptions = {},
): Promise<TelegramResult> =>
  callTelegram("forwardMessage", {
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: Number(messageId),
    ...(options.silent ? { disable_notification: true } : {}),
  });

/**
 * XABARNI NUSXALAYDI — manbasiz, "asl holatda".
 *
 * ⚠️ BAYTLAR SERVERDAN O'TMAYDI: Telegram xabarni O'ZI nusxalaydi,
 * ya'ni 25 MB li video ham server xotirasiga tushmaydi.
 */
export const copyMessage = (
  chatId: string,
  fromChatId: string,
  messageId: string,
  options: SendOptions = {},
): Promise<TelegramResult> =>
  callTelegram("copyMessage", {
    chat_id: chatId,
    from_chat_id: fromChatId,
    message_id: Number(messageId),
    ...(options.silent ? { disable_notification: true } : {}),
    /*
     * ⚠️ TUGMALAR FAQAT `copyMessage` DA: `forwardMessage`
     * Telegram'da `reply_markup` ni UMUMAN qabul qilmaydi —
     * uzatilgan xabar asl holatida qoladi.
     */
    ...(replyMarkup(options.buttons) ? { reply_markup: replyMarkup(options.buttons) } : {}),
  });


export type MessageExistenceStatus = "exists" | "deleted" | "unknown";

export interface TelegramMessageProbeResult {
  status: MessageExistenceStatus;
  retryAfter?: number;
  description?: string;
}

const MESSAGE_DELETED_RE =
  /message to react not found|message_id_invalid|message not found/i;
const MESSAGE_EXISTS_EMPTY_REACTION_RE =
  /reaction_empty|reaction_invalid/i;
const PROBE_TRANSIENT_OR_ACCESS_RE =
  /too many requests|429|chat not found|bot was kicked|bot is not a member|not enough rights|have no rights|admin|channel_private|forbidden|peer_id_invalid|group chat was deleted|reactions_too_many|reactions_disabled|timeout|abort|fetch failed|econn|etimedout/i;

/**
 * Telegram Bot API'da "xabar o'chirildi" hodisasi yo'q.
 * setMessageReaction(reaction: []) jonli tekshirilgan xatti-harakati:
 *  - Mavjud xabar: ok=true yoki 400 Bad Request: REACTION_EMPTY (ko'rinmas, reaksiyasiz)
 *  - O'chirilgan xabar: 400 Bad Request: message to react not found / MESSAGE_ID_INVALID
 *  - Huquq/tarmoq/429 xatolari: "unknown" (signal aslo noto'g'ri o'chirilmaydi)
 */
export const probeTelegramMessageExists = async (
  chatId: string,
  messageId: string | number,
): Promise<TelegramMessageProbeResult> => {
  const numericId = typeof messageId === "number" ? messageId : Number(messageId);
  if (!Number.isInteger(numericId) || numericId <= 0) {
    return { status: "unknown", description: "invalid numeric messageId" };
  }

  const res = await callTelegram("setMessageReaction", {
    chat_id: chatId,
    message_id: numericId,
    reaction: [],
  });

  if (res.ok) return { status: "exists" };

  const description = (res.description ?? "").trim();

  if (res.retryAfter || /too many requests|429/i.test(description)) {
    return {
      status: "unknown",
      retryAfter: res.retryAfter ?? 5,
      description,
    };
  }

  if (res.blocked || PROBE_TRANSIENT_OR_ACCESS_RE.test(description)) {
    return { status: "unknown", description };
  }

  if (MESSAGE_EXISTS_EMPTY_REACTION_RE.test(description)) {
    return { status: "exists", description };
  }

  if (MESSAGE_DELETED_RE.test(description)) {
    return { status: "deleted", description };
  }

  return { status: "unknown", description };
};

export const checkTelegramMessageExists = async (
  chatId: string,
  messageId: string | number,
): Promise<MessageExistenceStatus> => {
  const result = await probeTelegramMessageExists(chatId, messageId);
  return result.status;
};

export const leaveTelegramChat = async (
  botToken: string | undefined,
  chatId: string,
): Promise<{ left: boolean; note?: string }> => {
  if (!botToken) {
    return { left: false, note: "BOT_TOKEN sozlanmagan" };
  }
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${botToken}/leaveChat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId }),
        signal: AbortSignal.timeout(6000),
      },
    );
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; description?: string }
      | null;
    if (res.ok && data?.ok) {
      return { left: true };
    }
    return {
      left: false,
      note: data?.description || `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      left: false,
      note: err instanceof Error ? err.message : "Telegram so'rovi muvaffaqiyatsiz",
    };
  }
};
