const UZBEK_OPERATOR_PREFIXES = new Set([
  "20", "33", "50", "55",
  "61", "62", "65", "66", "67", "69",
  "70", "71", "72", "73", "74", "75", "76", "77", "78", "79",
  "88", "90", "91", "93", "94", "95", "97", "98", "99",
]);

export function extractUzbekPhone(text?: string | null): string | null {
  if (!text) return null;
  const re = /(?:\+?998[\s.\-()]*)?((?:20|33|50|55|6[125679]|7[0-9]|88|9[01345789]))[\s.\-()]*?(\d{3})[\s.\-()]*?(\d{2})[\s.\-()]*?(\d{2})(?!\d)/g;
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0;
    const before = idx > 0 ? text[idx - 1] : "";
    if (before && /\d/.test(before)) continue;
    const fullMatch = match[0];
    const afterChar = text[idx + fullMatch.length] ?? "";
    if (afterChar === "." && /\d/.test(text[idx + fullMatch.length + 1] ?? "")) continue;
    if (before === "." && /\d/.test(text[idx - 2] ?? "")) continue;
    const prefix = match[1];
    if (!UZBEK_OPERATOR_PREFIXES.has(prefix)) continue;
    const subscriber = match[2] + match[3] + match[4];
    if (/^(\d)\1{6}$/.test(subscriber)) continue;
    return "+998" + prefix + subscriber;
  }
  return null;
}

export function formatTashkentTime(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tashkent",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CONTINUATION_NOISE_RE =
  /^(?:assalomu\s*alaykum|salom|va\s*alaykum|rahmat|raxmat|katta\s+rahmat|ok|xo['‘’]?p|mayli|ha|yo['‘’]?q|\+\+?|[👍👌🙏❤️😂🤣]+)[!?.\s]*$/i;

const LOOKUP_OR_AD_RE =
  /(?:nomeri\s+kimda|номери\s+кимда|raqami\s+kimda|рақами\s+кимда|silkasini\s+tashla|силкасини\s+ташла|ssilkasini|ссылкасини|@FAQAT_KULGU|sotiladi|сотилади|ijaraga|ижарага)/i;

export function isUsefulContinuation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (extractUzbekPhone(trimmed)) return true;
  if (trimmed.length < 4) return false;
  if (CONTINUATION_NOISE_RE.test(trimmed)) return false;
  if (LOOKUP_OR_AD_RE.test(trimmed)) return false;
  return /[a-zA-Zа-яА-ЯўқғҳЎҚҒҲ0-9]/.test(trimmed);
}
