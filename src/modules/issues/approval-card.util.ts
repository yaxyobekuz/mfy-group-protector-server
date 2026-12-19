import { formatDateTimeUz } from "../../common/date.util";

export const ADMIN_PANEL_URL = "https://admin.e-murojaat.org";

export type ApprovalKind = "signal" | "reply" | "issue" | "transfer" | "recheck" | "reminder";
export type ApprovalCode = "s" | "p" | "i" | "t" | "c" | "r";

export const KIND_TO_CODE: Record<ApprovalKind, ApprovalCode> = {
  signal: "s",
  reply: "p",
  issue: "i",
  transfer: "t",
  recheck: "c",
  reminder: "r",
};

export const CODE_TO_KIND: Record<ApprovalCode, ApprovalKind> = {
  s: "signal",
  p: "reply",
  i: "issue",
  t: "transfer",
  c: "recheck",
  r: "reminder",
};

export interface QuickReturnReason {
  short: string;
  full: string;
}

/**
 * Operator telefonda 1 bosishda qaytara olishi uchun tayyor sabablar.
 * ⚠️ Hamma `full` matnlar >= 20 belgi (serverdagi min 5/15 tekshiruvidan o'tadi).
 */
export const QUICK_RETURN_REASONS: Record<ApprovalCode, readonly QuickReturnReason[]> = {
  s: [
    { short: "📌 Haqiqiy murojaat", full: "Bu haqiqiy fuqaro murojaati — murojaatga aylantirib ko‘rib chiqing." },
    { short: "❓ Asos yetarli emas", full: "Muammo emas deyish uchun asos yetarli emas, qayta tekshiring." },
    { short: "🔍 Muammo hal bo‘lmagan", full: "Fuqaro ko‘targan muammo amalda hal qilinmagan, qayta ishlang." },
  ],
  p: [
    { short: "📝 Javob juda umumiy", full: "Javob juda umumiy yozilgan, aniq chora va muddatni ko‘rsating." },
    { short: "❓ Savol ochiq qolgan", full: "Fuqaro murojaatidagi asosiy savolga to‘liq javob berilmagan." },
    { short: "✏️ Imlo va mazmunni tuzating", full: "Javob matnini tushunarli va rasmiy uslubda qayta yozib yuboring." },
  ],
  i: [
    { short: "❓ Rad asosi yetarli emas", full: "Rad etish uchun asos yetarli emas, holatni joyida qayta o‘rganing." },
    { short: "📞 Fuqaro bilan bog‘laning", full: "Fuqaro bilan bog‘lanib aniqlik kiriting va muammoni hal qiling." },
    { short: "📎 Dalil / hujjat yetishmaydi", full: "Rad etish qarori uchun asoslovchi hujjat yoki foto-dalil ilova qiling." },
  ],
  t: [
    { short: "🏷 O‘z yo‘nalishingizga tegishli", full: "Murojaat sizning yo‘nalishingiz vakolatiga kiradi, o‘zingiz ko‘rib chiqing." },
    { short: "❓ O‘tkazish asosi yetarli emas", full: "Boshqa tashkilotga o‘tkazish sababi yetarlicha asoslanmagan." },
  ],
  c: [
    { short: "✅ Muammo bartaraf etilgan", full: "Holat tekshirildi, muammo amalda bartaraf etilgani tasdiqlandi." },
    { short: "📄 Avvalgi javob to‘liq", full: "Avval berilgan rasmiy javob to‘liq va asosli, murojaat yopiq qoladi." },
  ],
  r: [
    { short: "✏️ Matnni aniqlashtiring", full: "Eslatma matnini aniqroq va tushunarli qilib qayta yuboring." },
    { short: "👥 Guruhlar / mazmun mos emas", full: "Tanlangan guruhlar ro‘yxati yoki eslatma mazmuni talabga mos emas." },
  ],
};

export interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface RenderedApprovalCard {
  kind: ApprovalKind;
  code: ApprovalCode;
  id: string;
  html: string;
  buttons: TelegramInlineButton[][];
  panelUrl: string;
  attachmentCount?: number;
}

const esc = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const clip = (value: string | null | undefined, max: number): string => {
  const clean = (value ?? "").trim();
  if (!clean) return "";
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + "…";
};

const fullNameOf = (
  u: { firstName?: string | null; lastName?: string | null; username?: string | null; phone?: string | null } | null | undefined,
  fallback = "Xodim",
): string => {
  if (!u) return fallback;
  const name = [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.username || fallback;
  return u.phone?.trim() ? `${name} (${u.phone.trim()})` : name;
};

export const buildSignalMessageLink = (
  chatId: string,
  username: string | null | undefined,
  messageId: string | null | undefined,
): string | null => {
  if (!messageId) return null;
  if (username?.trim()) {
    return `https://t.me/${username.trim().replace(/^@/, "")}/${messageId}`;
  }
  if (chatId.startsWith("-100")) {
    return `https://t.me/c/${chatId.slice(4)}/${messageId}`;
  }
  return null;
};

export const buildQuickReturnButtons = (
  code: ApprovalCode,
  id: string,
): TelegramInlineButton[][] => {
  const reasons = QUICK_RETURN_REASONS[code] ?? [];
  const rows: TelegramInlineButton[][] = reasons.map((r, idx) => [
    { text: r.short, callback_data: `ap:qr:${code}:${idx}:${id}` },
  ]);
  rows.push([{ text: "✍️ Boshqa sabab yozish", callback_data: `ap:ct:${code}:${id}` }]);
  rows.push([{ text: "⬅️ Orqaga", callback_data: `ap:bk:${code}:${id}` }]);
  return rows;
};

export function renderSignalApprovalCard(input: {
  id: string;
  severity: string;
  summary: string;
  originalText: string | null;
  senderName: string | null;
  senderUsername?: string | null;
  senderPhone?: string | null;
  sentAt: Date | null;
  createdAt: Date;
  dismissRequestedAt?: Date | null;
  dismissReason: string | null;
  categoryName: string | null;
  suggestedCategoryId: string | null;
  suggestedCategoryName: string | null;
  groupTitle: string;
  messageLink: string | null;
  districtName: string | null;
  mahallaName: string | null;
  requester: { firstName?: string | null; lastName?: string | null; username?: string | null; phone?: string | null } | null;
}): RenderedApprovalCard {
  const hasReroute = Boolean(input.suggestedCategoryId && input.suggestedCategoryName);
  const panelUrl = `${ADMIN_PANEL_URL}/approvals?tab=signals`;
  const hudud = [input.districtName, input.mahallaName].filter(Boolean).join(" · ") || "Belgilanmagan";
  const sevLabel = input.severity === "high" ? "🔴 Yuqori" : "🟡 Oddiy";

  const lines: string[] = [
    hasReroute
      ? "🔀 <b>Tasdiqlash · Signalni qayta yo‘naltirish</b>"
      : "⏳ <b>Tasdiqlash · Signal (Muammo emas)</b>",
    "",
    `📍 <b>Hudud:</b> ${esc(hudud)}`,
    `💬 <b>Guruh:</b> ${esc(clip(input.groupTitle, 90))}`,
    `⚡ <b>Jiddiylik:</b> ${sevLabel} · 🕒 ${esc(formatDateTimeUz(input.sentAt ?? input.createdAt))}`,
  ];

  if (hasReroute) {
    lines.push(
      `🏷 <b>Yo‘nalish:</b> ${esc(input.categoryName ?? "Aniqlanmagan")} → <b>${esc(input.suggestedCategoryName!)}</b>`,
    );
  } else {
    lines.push(`🏷 <b>Yo‘nalish:</b> ${esc(input.categoryName ?? "Aniqlanmagan")}`);
  }

  const senderParts = [
    input.senderName?.trim(),
    input.senderUsername?.trim() ? `@${input.senderUsername.trim().replace(/^@/, "")}` : null,
    input.senderPhone?.trim(),
  ].filter(Boolean);
  if (senderParts.length > 0) {
    lines.push(`👤 <b>Fuqaro:</b> ${esc(senderParts.join(" · "))}`);
  }

  lines.push(`📝 <b>AI xulosasi:</b> ${esc(clip(input.summary, 350))}`);

  const orig = clip(input.originalText, 1200);
  if (orig) {
    lines.push("", `💬 <b>Guruhdagi asl xabar:</b>`, `<blockquote>${esc(orig)}</blockquote>`);
  }

  lines.push(
    "",
    `🧑‍💼 <b>So‘rovchi:</b> ${esc(fullNameOf(input.requester))}`,
    `⚠️ <b>So‘rov sababi:</b>`,
    `<blockquote>${esc(clip(input.dismissReason, 700) || "Ko‘rsatilmagan")}</blockquote>`,
  );

  const buttons: TelegramInlineButton[][] = [];
  if (hasReroute) {
    const shortTarget = clip(input.suggestedCategoryName, 26);
    buttons.push([{ text: `🔀 ${shortTarget} ga o‘tkazish`, callback_data: `ap:rr:${input.id}` }]);
    buttons.push([
      { text: "✅ Muammo emas", callback_data: `ap:ok:s:${input.id}` },
      { text: "↩️ Qaytarish", callback_data: `ap:rt:s:${input.id}` },
    ]);
  } else {
    buttons.push([{ text: "✅ Tasdiqlash (Muammo emas)", callback_data: `ap:ok:s:${input.id}` }]);
    buttons.push([{ text: "↩️ Qaytarish (Yangi)", callback_data: `ap:rt:s:${input.id}` }]);
  }

  const linkRow: TelegramInlineButton[] = [];
  if (input.messageLink) {
    linkRow.push({ text: "💬 Xabarni ochish", url: input.messageLink });
  }
  linkRow.push({ text: "🌐 Panelda ochish", url: panelUrl });
  buttons.push(linkRow);

  return {
    kind: "signal",
    code: "s",
    id: input.id,
    html: lines.join("\n"),
    buttons,
    panelUrl,
  };
}

export function renderReplyApprovalCard(input: {
  id: string;
  publicNo: string;
  title: string;
  body: string;
  originalText: string | null;
  categoryName: string;
  orgName: string | null;
  districtName: string | null;
  mahallaName: string | null;
  dueAt: Date | null;
  replyDraft: string;
  replyReviewReason: string | null;
  requester: { firstName?: string | null; lastName?: string | null; username?: string | null; phone?: string | null } | null;
  attachmentCount: number;
  resolutionPhotoCount?: number;
}): RenderedApprovalCard {
  const panelUrl = `${ADMIN_PANEL_URL}/issues/${encodeURIComponent(input.id)}#reply-review`;
  const hudud = [input.districtName, input.mahallaName].filter(Boolean).join(" · ") || "Belgilanmagan";
  const citizenMsg = clip(input.originalText || input.body || input.title, 950);
  const resPhotos = input.resolutionPhotoCount ?? 0;

  const lines: string[] = [
    `✉️ <b>Admin tasdig‘i · Yakuniy javob</b> · <code>${esc(input.publicNo)}</code>`,
    "",
    `📍 <b>Hudud:</b> ${esc(hudud)}`,
    `🏷 <b>Tashkilot:</b> ${esc(input.orgName || input.categoryName)}`,
    `🧑‍💼 <b>Ijrochi:</b> ${esc(fullNameOf(input.requester))}`,
  ];
  if (input.dueAt) {
    lines.push(`🕒 <b>Muddat:</b> ${esc(formatDateTimeUz(input.dueAt))}`);
  }
  lines.push(
    resPhotos > 0
      ? `📎 <b>Natija dalili:</b> ${resPhotos} ta fayl (foto/video/PDF) biriktirilgan`
      : "⚠️ <b>Natija dalili:</b> dalil fayli biriktirilmagan",
  );
  if (input.attachmentCount > 0) {
    lines.push(`📎 <b>Jami fayllar:</b> ${input.attachmentCount} ta`);
  }

  lines.push(
    "",
    "💬 <b>Fuqaro murojaati:</b>",
    `<blockquote>${esc(citizenMsg)}</blockquote>`,
    "",
    "📨 <b>Taklif qilingan javob:</b>",
    `<blockquote>${esc(clip(input.replyDraft, 1200))}</blockquote>`,
  );

  if (input.replyReviewReason?.trim()) {
    lines.push("", `🤖 <b>AI tekshiruv sababi:</b> ${esc(clip(input.replyReviewReason, 350))}`);
  }

  const buttons: TelegramInlineButton[][] = [
    [{ text: "✅ Tasdiqlash va yuborish", callback_data: `ap:ok:p:${input.id}` }],
    [{ text: "🌐 Tasdiqlash + Barcha MFY (24 soat)", callback_data: `ap:sa:${input.id}` }],
    [{ text: "↩️ Ijrochiga qaytarish", callback_data: `ap:rt:p:${input.id}` }],
  ];
  if (input.attachmentCount > 0) {
    buttons.push([{ text: `📎 Fayllarni ko‘rish (${input.attachmentCount})`, callback_data: `ap:md:${input.id}` }]);
  }
  buttons.push([{ text: "✏️ Panelda tahrirlash / ochish", url: panelUrl }]);

  return {
    kind: "reply",
    code: "p",
    id: input.id,
    html: lines.join("\n"),
    buttons,
    panelUrl,
    attachmentCount: input.attachmentCount,
  };
}

export function renderIssueRejectApprovalCard(input: {
  id: string;
  publicNo: string;
  title: string;
  body: string;
  originalText: string | null;
  categoryName: string;
  districtName: string | null;
  mahallaName: string | null;
  address: string | null;
  phone: string | null;
  dueAt: Date | null;
  rejectReason: string | null;
  requester: { firstName?: string | null; lastName?: string | null; username?: string | null; phone?: string | null } | null;
  attachmentCount: number;
}): RenderedApprovalCard {
  const panelUrl = `${ADMIN_PANEL_URL}/issues/${encodeURIComponent(input.id)}`;
  const hudud = [input.districtName, input.mahallaName].filter(Boolean).join(" · ") || "Belgilanmagan";
  const citizenMsg = clip(input.originalText || input.body || input.title, 1000);

  const lines: string[] = [
    `🚫 <b>Tasdiqlash · Murojaatni rad etish</b> · <code>${esc(input.publicNo)}</code>`,
    "",
    `📍 <b>Hudud:</b> ${esc(hudud)}`,
    `🏷 <b>Yo‘nalish:</b> ${esc(input.categoryName)}`,
  ];
  if (input.address?.trim()) {
    lines.push(`🏠 <b>Manzil:</b> ${esc(clip(input.address, 140))}`);
  }
  if (input.phone?.trim()) {
    lines.push(`📞 <b>Telefon:</b> ${esc(input.phone.trim())}`);
  }
  if (input.dueAt) {
    lines.push(`🕒 <b>Muddat:</b> ${esc(formatDateTimeUz(input.dueAt))}`);
  }
  if (input.attachmentCount > 0) {
    lines.push(`📎 <b>Biriktirilgan fayllar:</b> ${input.attachmentCount} ta`);
  }

  lines.push(
    "",
    `📌 <b>Mavzu:</b> ${esc(clip(input.title, 200))}`,
    "💬 <b>Fuqaro murojaati:</b>",
    `<blockquote>${esc(citizenMsg)}</blockquote>`,
    "",
    `🧑‍💼 <b>Rad etishni so‘ragan:</b> ${esc(fullNameOf(input.requester))}`,
    "⚠️ <b>Rad etish sababi:</b>",
    `<blockquote>${esc(clip(input.rejectReason, 900) || "Ko‘rsatilmagan")}</blockquote>`,
  );

  const buttons: TelegramInlineButton[][] = [
    [{ text: "✅ Rad etishni tasdiqlash", callback_data: `ap:ok:i:${input.id}` }],
    [{ text: "↩️ Ishga qaytarish", callback_data: `ap:rt:i:${input.id}` }],
  ];
  if (input.attachmentCount > 0) {
    buttons.push([{ text: `📎 Fayllarni ko‘rish (${input.attachmentCount})`, callback_data: `ap:md:${input.id}` }]);
  }
  buttons.push([{ text: "🌐 Panelda ochish", url: panelUrl }]);

  return {
    kind: "issue",
    code: "i",
    id: input.id,
    html: lines.join("\n"),
    buttons,
    panelUrl,
    attachmentCount: input.attachmentCount,
  };
}

export function renderTransferApprovalCard(input: {
  id: string;
  publicNo: string;
  title: string;
  body: string;
  originalText: string | null;
  fromCategoryName: string;
  toCategoryName: string;
  targetAssigneeName: string | null;
  districtName: string | null;
  mahallaName: string | null;
  reason: string | null;
  requester: { firstName?: string | null; lastName?: string | null; username?: string | null; phone?: string | null } | null;
  attachmentCount: number;
}): RenderedApprovalCard {
  const panelUrl = `${ADMIN_PANEL_URL}/issues/${encodeURIComponent(input.id)}`;
  const hudud = [input.districtName, input.mahallaName].filter(Boolean).join(" · ") || "Belgilanmagan";
  const citizenMsg = clip(input.originalText || input.body || input.title, 1100);

  const lines: string[] = [
    `🔀 <b>Tasdiqlash · Yo‘nalishni o‘zgartirish</b> · <code>${esc(input.publicNo)}</code>`,
    "",
    `📍 <b>Hudud:</b> ${esc(hudud)}`,
    `🏷 <b>Yo‘nalish:</b> ${esc(input.fromCategoryName)} → <b>${esc(input.toCategoryName)}</b>`,
  ];
  if (input.targetAssigneeName) {
    lines.push(`👤 <b>Yangi mas’ul:</b> ${esc(input.targetAssigneeName)}`);
  }
  lines.push(
    "",
    "💬 <b>Asl murojaat:</b>",
    `<blockquote>${esc(citizenMsg)}</blockquote>`,
    "",
    `🧑‍💼 <b>So‘rovchi:</b> ${esc(fullNameOf(input.requester))}`,
    "⚠️ <b>O‘tkazish sababi:</b>",
    `<blockquote>${esc(clip(input.reason, 850) || "Ko‘rsatilmagan")}</blockquote>`,
  );

  const buttons: TelegramInlineButton[][] = [
    [{ text: "✅ Tasdiqlash va o‘tkazish", callback_data: `ap:ok:t:${input.id}` }],
    [{ text: "↩️ Ijrochiga qaytarish", callback_data: `ap:rt:t:${input.id}` }],
  ];
  if (input.attachmentCount > 0) {
    buttons.push([{ text: `📎 Fayllarni ko‘rish (${input.attachmentCount})`, callback_data: `ap:md:${input.id}` }]);
  }
  buttons.push([{ text: "🌐 Panelda ochish", url: panelUrl }]);

  return {
    kind: "transfer",
    code: "t",
    id: input.id,
    html: lines.join("\n"),
    buttons,
    panelUrl,
    attachmentCount: input.attachmentCount,
  };
}

export function renderRecheckApprovalCard(input: {
  id: string;
  publicNo: string;
  categoryName: string;
  districtName: string | null;
  mahallaName: string | null;
  assigneeName: string | null;
  resolution: string | null;
  groupReplySentAt: Date | null;
  citizenComplaint: string | null;
  attachmentCount?: number;
  resolutionPhotoCount?: number;
}): RenderedApprovalCard {
  const panelUrl = `${ADMIN_PANEL_URL}/issues/${encodeURIComponent(input.id)}`;
  const hudud = [input.districtName, input.mahallaName].filter(Boolean).join(" · ") || "Belgilanmagan";
  const totalFiles = input.attachmentCount ?? 0;
  const resPhotos = input.resolutionPhotoCount ?? 0;

  const lines: string[] = [
    `🔄 <b>Admin tekshiruvi · Muammo hal bo‘lmagan (e’tiroz)</b> · <code>${esc(input.publicNo)}</code>`,
    "",
    `📍 <b>Hudud:</b> ${esc(hudud)}`,
    `🏷 <b>Yo‘nalish:</b> ${esc(input.categoryName)}`,
  ];
  if (input.assigneeName) {
    lines.push(`🧑‍💼 <b>Mas’ul:</b> ${esc(input.assigneeName)}`);
  }
  lines.push(
    resPhotos > 0
      ? `📷 <b>Ijrochi dalili:</b> ${resPhotos} ta`
      : "⚠️ <b>Ijrochi dalili:</b> biriktirilmagan",
  );

  lines.push(
    "",
    `✅ <b>Avvalgi javob${input.groupReplySentAt ? ` (${esc(formatDateTimeUz(input.groupReplySentAt))})` : ""}:</b>`,
    `<blockquote>${esc(clip(input.resolution, 1000) || "—")}</blockquote>`,
    "",
    "🚨 <b>Fuqaroning e’tirozi / yangi xabari:</b>",
    `<blockquote>${esc(clip(input.citizenComplaint, 1000) || "—")}</blockquote>`,
  );

  const buttons: TelegramInlineButton[][] = [
    [{ text: "✅ Yopiq qoldirish", callback_data: `ap:kc:${input.id}` }],
    [{ text: "🔄 Ijroga qaytarish (qayta ochish)", callback_data: `ap:ok:c:${input.id}` }],
  ];
  if (totalFiles > 0) {
    buttons.push([{ text: `📎 Rasmlarni ko‘rish (${totalFiles})`, callback_data: `ap:md:${input.id}` }]);
  }
  buttons.push([{ text: "🌐 Panelda ochish", url: panelUrl }]);

  return {
    kind: "recheck",
    code: "c",
    id: input.id,
    html: lines.join("\n"),
    buttons,
    panelUrl,
    attachmentCount: totalFiles,
  };
}

export function renderReminderApprovalCard(input: {
  id: string;
  title: string | null;
  text: string | null;
  districtName: string | null;
  groupCount: number;
  groupTitles: string[];
  createdAt: Date;
  author: { firstName?: string | null; lastName?: string | null; username?: string | null; phone?: string | null } | null;
}): RenderedApprovalCard {
  const panelUrl = `${ADMIN_PANEL_URL}/approvals?tab=reminders`;
  const shownGroups = input.groupTitles.slice(0, 8);
  const extraCount = Math.max(0, input.groupCount - shownGroups.length);
  const groupSummary =
    shownGroups.length > 0
      ? shownGroups.join(", ") + (extraCount > 0 ? ` va yana ${extraCount} ta` : "")
      : `${input.groupCount} ta guruh`;

  const lines: string[] = [
    "📢 <b>Tasdiqlash · Guruhlarga eslatma</b>",
    "",
    `📍 <b>Hudud:</b> ${esc(input.districtName ?? "—")}`,
    `🏷 <b>Tashkilot:</b> ${esc(input.title ?? "Eslatma")}`,
    `🧑‍💼 <b>So‘rovchi:</b> ${esc(fullNameOf(input.author))} · 🕒 ${esc(formatDateTimeUz(input.createdAt))}`,
    `👥 <b>Guruhlar (${input.groupCount} ta):</b> ${esc(clip(groupSummary, 450))}`,
    "",
    "📝 <b>Eslatma matni:</b>",
    `<blockquote>${esc(clip(input.text, 1600) || "—")}</blockquote>`,
  ];

  const buttons: TelegramInlineButton[][] = [
    [{ text: "✅ Tasdiqlash va yuborish", callback_data: `ap:ok:r:${input.id}` }],
    [{ text: "↩️ Tuzatishga qaytarish", callback_data: `ap:rt:r:${input.id}` }],
    [{ text: "🌐 Panelda ochish", url: panelUrl }],
  ];

  return {
    kind: "reminder",
    code: "r",
    id: input.id,
    html: lines.join("\n"),
    buttons,
    panelUrl,
  };
}
