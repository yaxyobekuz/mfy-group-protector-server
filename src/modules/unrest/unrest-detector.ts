import OpenAI from "openai";
import { Logger } from "@nestjs/common";
import { env } from "../../config/env.config";
import { MODEL } from "../signals/ai/signal-ai.constants";
import { fold } from "../signals/ai/andijon";
import { isBroadcastOrPromo } from "../signals/ai/signal-noise.filter";

const log = new Logger("UnrestDetector");

export type UnrestRiskLevel = "watch" | "high" | "critical";

export interface ThreadMessageInput {
  id: string;
  messageId: string;
  senderTgId: string | null;
  senderName: string | null;
  text: string;
  sentAt: Date;
  mediaType?: string | null;
  mediaPath?: string | null;
  mediaDuration?: number | null;
}

export interface Stage1ScoreResult {
  shouldAnalyze: boolean;
  triggerMessageIds: string[];
  reason: string;
}

export interface UnrestAiVerdict {
  isRisk: boolean;
  riskLevel: UnrestRiskLevel;
  confidence: number;
  title: string;
  summary: string;
  rootCause: string | null;
  plannedWhen: string | null;
  plannedWhere: string | null;
  involvedAuthorsCount: number;
  keyMessageIds: string[];
  reasoning: string;
}

// Exclusions that frequently contain words like "janjal" (street/mahalla name), "yig'ilish" (official), or "ovoz" (OpenBudget)
const FUNERAL_RE = /\b(?:taziya|janoza|vafot|omonatini|marhum|marxum|qabriston|dori\s+fano|joyi\s+jannat)\b/i;
const JANJAL_PLACE_RE = /\bjanjal(?:ni|da|ga|dan|dagi)\s+(?:tortkocha|kocha|mahalla|mfy|qishloq|masjid|guzar|bozor)/i;
const OPEN_BUDGET_RE = /\b(?:open\s*budget|tashabbusli\s+byudjet|ovoz\s+ber(?:aylik|ing|dim|ishsin|amiz)|maktabga\s+(?:ham\s+)?ovoz|bogchaga\s+ovoz)\b/i;
const OFFICIAL_MEETING_RE = /\b(?:domkomlar\s+diqqatiga|yigilish\s+otkazildi|majlis\s+otkazildi|hokim\s+orinbosari|nuroniy\w*.*yigilish|tanloviga\s+taklif)\b/i;

// Direct collective confrontation / gathering / protest / blocking markers (folded Latin Uzbek + Russian)
const DIRECT_MOBILIZATION_RE = new RegExp(
  [
    // Explicit road/highway blocking or protest/riot terms
    String.raw`\b(?:yo[‘' ]?lni\s+to[‘' ]?s\w*|yolni\s+tos\w*|trassa\w*\s+(?:to[‘' ]?s|yop)\w*|kocha\w*\s+yop\w*|perekry\w*\s+dorog\w*|dorog\w*\s+perekry\w*)`,
    String.raw`\b(?:miting\w*|namoyish\w*|piket\w*|zabastovk\w*|protest\w*|topolon\w*|gala[y]?on\w*|norozilik\s+(?:aksiya|yigilish|namoyish|chiqish)\w*)`,
    String.raw`\b(?:bunt\s+(?:qil|kotar|boshla|uyushtir)\w*|buntovat|podnyat\s+bunt|ustroit\s+bunt)`,
    // Collective march / confrontation at hokimiyat / government office
    String.raw`\b(?:hokim(?:iyat|lik|ni|ning)?\w*\s+(?:oldiga|ga|da)\s+(?:boraylik|chiqaylik|yigilaylik|toplanaylik|borib\s+janjal|janjal\s+qil|bostirib))`,
    String.raw`\b(?:xokim(?:iyat|lik|ni|ning)?\w*\s+(?:oldiga|ga|da)\s+(?:boraylik|chiqaylik|yigilaylik|toplanaylik|borib\s+janjal|janjal\s+qil|bostirib))`,
    String.raw`\b(?:borib\s+janjal\s+qil\w*|janjal\s+kotar\w*|janjal\s+qilsak|kochaga\s+chiqaylik|kochaga\s+chiq\w*\s+hamma|vyidem\s+na\s+ulits\w*)`,
    // Group calls to assemble / rally in anger
    String.raw`\b(?:boradig[oa]nlar\s+(?:yigil|toplan|chiq)\w*|hamma(?:miz)?\s+(?:yigilaylik|toplanaylik|chiqaylik|boraylik|kotarilaylik))`,
    String.raw`\b(?:xamma(?:miz)?\s+(?:yigilaylik|toplanaylik|chiqaylik|boraylik|kotarilaylik))`,
    String.raw`\b(?:qachon\s+(?:yigilamiz|chiqamiz|boramiz)|qayerda\s+(?:yigilamiz|toplanamiz)|soat\s+\d+\s*da\s+(?:yigilaylik|toplanaylik|chiqaylik|hokim))`,
    String.raw`\b(?:yoppasiga\s+(?:chiq|bor|yigil)\w*|xalq\s+kotaril\w*|aholi\s+(?:kotaril|kochaga|yigil)\w*|k\s+xokimiyatu|sobiraemsya\s+u\s+xokim)`,
  ].join("|"),
  "i",
);

// Secondary anger / escalation cues (counted across distinct participants for burst detection)
const ANGER_OR_SUPPORT_RE =
  /\b(?:janjal|norozilik|toydi[km]|charchadi[km]|sabr\s+tugadi|qachongacha|hech\s+kim\s+qaramay|xokimiyat|hokimiyat|hokimlik|prezident\s+portal|men\s+ham\s+boraman|biz\s+ham\s+boramiz|boramiz|chiqamiz|yigilaylik|toplanaylik|togri\s+aytasiz|qoshilaman|bosh\s+kotar|bezpredel|bespredel|skandal)\w*/i;

function isCleanExclude(raw: string): boolean {
  if (!raw || raw.trim().length < 4) return true;
  if (isBroadcastOrPromo(raw)) return true;
  const f = fold(raw);
  if (FUNERAL_RE.test(f) || JANJAL_PLACE_RE.test(f) || OPEN_BUDGET_RE.test(f) || OFFICIAL_MEETING_RE.test(f)) {
    return true;
  }
  return false;
}

/**
 * Fast local Stage-1 scorer (0 ms, runs on every active official group).
 * Returns `shouldAnalyze = true` ONLY when real unrest/gathering cues or a multi-person
 * anger burst appear in the thread, keeping AI load < 1% of total messages.
 */
export function scoreGroupThreadForUnrest(
  messages: ThreadMessageInput[],
  sinceNewAt?: Date,
): Stage1ScoreResult {
  if (messages.length === 0) {
    return { shouldAnalyze: false, triggerMessageIds: [], reason: "empty" };
  }

  const directHitIds: string[] = [];
  let hasFreshDirectHit = false;

  // Burst detection within the last 90 minutes relative to the latest message
  const latestMs = messages[messages.length - 1]!.sentAt.getTime();
  const burstCutoffMs = latestMs - 90 * 60 * 1000;
  const angryAuthors = new Set<string>();
  const angryMsgIds: string[] = [];
  let hasFreshAngry = false;

  for (const m of messages) {
    if (isCleanExclude(m.text)) continue;
    const f = fold(m.text);
    const isFresh = !sinceNewAt || m.sentAt.getTime() > sinceNewAt.getTime();

    if (DIRECT_MOBILIZATION_RE.test(f)) {
      directHitIds.push(m.messageId);
      if (isFresh) hasFreshDirectHit = true;
    }

    if (m.sentAt.getTime() >= burstCutoffMs && ANGER_OR_SUPPORT_RE.test(f)) {
      const authorKey = m.senderTgId || m.senderName || m.messageId;
      angryAuthors.add(authorKey);
      angryMsgIds.push(m.messageId);
      if (isFresh) hasFreshAngry = true;
    }
  }

  if (directHitIds.length > 0 && hasFreshDirectHit) {
    return {
      shouldAnalyze: true,
      triggerMessageIds: directHitIds.slice(-10),
      reason: `direct_mobilization(${directHitIds.length})`,
    };
  }

  if (angryAuthors.size >= 5 && hasFreshAngry) {
    return {
      shouldAnalyze: true,
      triggerMessageIds: angryMsgIds.slice(-10),
      reason: `collective_anger_burst(${angryAuthors.size}_authors)`,
    };
  }

  return { shouldAnalyze: false, triggerMessageIds: [], reason: "quiet" };
}

const UNREST_SYSTEM_PROMPT = [
  "Sen O‘zbekiston (Andijon viloyati) mahalla (MFY) Telegram guruhlarida IJTIMOIY KESKINLIK va OMMANI TO‘PLASH / NOROZILIK AKSIYASI / YO‘L TO‘SISH / HOKIMIYATGA BORAFIQ JANJAL QILISH xavfini erta aniqlovchi yuqori aniqlikdagi tahlilchisan. Faqat JSON qaytar.",
  "Senga bitta MFY guruhining oxirgi soatlardagi to‘liq suhbati (60 tagacha xabar, vaqt va [U1], [U2]... muallif raqamlari bilan) beriladi. Xabarlar o‘zbek (lotin/kirill) va rus tillarida hamda [Ovozli xabar] bo‘lishi mumkin.",
  "",
  "QAT’IY QOIDA — YOLG‘ON SIGNALLARNI 100% RAD ET (isRisk = false):",
  "1. Oddiy kommunal shikoyatlar («svet yo‘q», «gaz past», «suv qachon keladi», «chiqindi olib ketilmadi») — agar ularda YIG‘ILISH, KO‘CHAGA CHIQISH, YO‘L TO‘SISH, BUNT/MITING yoki HOKIMIYATGA BORIB JANJAL QILISH chaqirig‘i BO‘LMASA -> isRisk = false!",
  "2. Ta’ziya/janoza xabarlari (masalan «Janjal» nomli ko‘cha/mahalladagi vafot xabari) -> isRisk = false!",
  "3. Rasmiy e’lon va majlislar («Domkomlar diqqatiga 16:00 da maktabda yig‘ilish bo‘ladi», «Hokim o‘rinbosari keladi», «xodimlar to‘plansin») -> isRisk = false!",
  "4. OpenBudget / tashabbusli byudjet ovoz yig‘ish kampaniyalari («Mahalladoshlar tezlashaylik, ovoz beraylik, maktab/bog‘chaga yutamiz») -> isRisk = false!",
  "5. Imlo xatolari (masalan «буни билиш учун» o‘rniga «бунт билиш учун» yozilgani), hazillar, reklama, sport/tanlov e’lonlari -> isRisk = false!",
  "",
  "QACHON isRisk = true VA XAVF DARAJASI (riskLevel):",
  "- watch (Kuzatuv): 1 nafar fuqaro hissiyot bilan «hokimiyatga borib janjal qilsakmikan» / «ko‘chaga chiqish kerak» kabi gap aytgan YOKI 4+ kishi keskin norozilik bildirib, ommaviy harakatga ishora qilgan, lekin hali aniq reja (kun/soat/joy) yoki jamoaviy qo‘llab-quvvatlash shakllanmagan.",
  "- high (Yuqori xavf): Aniq to‘planish / hokimiyat, idora yoki mas’ullar oldiga jamoaviy borish / norozilik bildirish chaqirig‘i bor (aniq kun/vaqt/joy aytilgan — masalan «dushanba kuni hokim oldiga boraylik, boradiganlar yig‘ilaylik» — YOKI 2+ turli ishtirokchi [U1], [U2]... bu chaqiriqni qo‘llab-quvvatlagan).",
  "- critical (Favqulodda): Yo‘l/trassa to‘sish, ommaviy tartibsizlik/bunt/to‘polon/kuch ishlatish chaqirig‘i YOKI yaqin soatlarda ommaviy chiqishga faol safarbarlik (3+ ishtirokchi kelishib vaqt/joy belgilagan).",
  "",
  "JAVOB TALABLARI (o‘zbek lotin yozuvida, aniq va faktga sodiq — HECH NARSA TO‘QIMA):",
  "- title: qisqa aniq sarlavha (<=100 belgi), masalan «Gaz ballonlari bo‘yicha hokimiyat oldiga yig‘ilish chaqirig‘i».",
  "- summary: 2–3 jumlada vaziyatning qisqa xulosasi (kim nimaga norozi, nima taklif qilinmoqda, nechta odam qo‘shilgan).",
  "- rootCause: norozilikning tub kommunal/ijtimoiy sababi (masalan «20 ta gaz balloni yetkazib berilmaganligi»), yo‘q bo‘lsa bo‘sh satr.",
  "- plannedWhen: tilga olingan kun/vaqt (masalan «Dushanba kuni»), aytilmagan bo‘lsa bo‘sh satr.",
  "- plannedWhere: tilga olingan joy (masalan «Tuman hokimligi oldi»), aytilmagan bo‘lsa bo‘sh satr.",
  "- involvedAuthorsCount: keskinlik/chaqiriqqa haqiqatan aloqador turli [U...] ishtirokchilar soni.",
  "- keyMessageIds: faqat haqiqatan shu xavfni tasdiqlovchi aniq #messageId raqamlari (# belgisisiz, 1..10 ta).",
  "- confidence: 0..1 (faqat haqiqiy xavf bo‘lsa >= 0.72).",
].join("\n");

const UNREST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "isRisk",
    "riskLevel",
    "confidence",
    "title",
    "summary",
    "rootCause",
    "plannedWhen",
    "plannedWhere",
    "involvedAuthorsCount",
    "keyMessageIds",
    "reasoning",
  ],
  properties: {
    isRisk: { type: "boolean" },
    riskLevel: { type: "string", enum: ["watch", "high", "critical"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    title: { type: "string" },
    summary: { type: "string" },
    rootCause: { type: "string" },
    plannedWhen: { type: "string" },
    plannedWhere: { type: "string" },
    involvedAuthorsCount: { type: "integer", minimum: 0, maximum: 500 },
    keyMessageIds: { type: "array", items: { type: "string" }, maxItems: 10 },
    reasoning: { type: "string" },
  },
} as const;

function fmtHm(d: Date): string {
  const shifted = new Date(d.getTime() + 5 * 3600 * 1000);
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export async function analyzeUnrestThreadWithAi(input: {
  groupTitle: string;
  districtName: string | null;
  mahallaName: string | null;
  messages: ThreadMessageInput[];
}): Promise<UnrestAiVerdict | null> {
  if (!env.aiApiKey) return null;

  // Keep up to 60 latest chronological messages so full multi-hour context fits comfortably in 1 fast call
  const slice = input.messages.slice(-60);
  const authorMap = new Map<string, string>();
  let authorIdx = 0;
  const validMsgIds = new Set<string>();

  const transcriptLines: string[] = [];
  for (const m of slice) {
    if (!m.text.trim()) continue;
    validMsgIds.add(m.messageId);
    const key = m.senderTgId || m.senderName || m.messageId;
    let tag = authorMap.get(key);
    if (!tag) {
      authorIdx += 1;
      tag = `U${authorIdx}`;
      authorMap.set(key, tag);
    }
    const cleanText = m.text.replace(/\s+/g, " ").trim().slice(0, 420);
    const voiceBadge = m.mediaType === "voice" ? " [🎤 Ovozli]" : "";
    transcriptLines.push(
      `[${fmtHm(m.sentAt)}] [#${m.messageId}] [${tag} ${m.senderName || "Fuqaro"}]${voiceBadge}: ${cleanText}`,
    );
  }

  if (transcriptLines.length === 0) return null;

  const ai = new OpenAI({
    apiKey: env.aiApiKey,
    baseURL: env.aiBaseUrl,
    timeout: 45_000,
    maxRetries: 1,
  });

  try {
    const completion = await ai.chat.completions.create({
      model: MODEL,
      max_tokens: 2400,
      messages: [
        { role: "system", content: UNREST_SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            `Guruh: ${input.groupTitle}`,
            `Hudud: ${[input.districtName, input.mahallaName].filter(Boolean).join(" · ") || "Noma’lum"}`,
            `Jami xabarlar: ${transcriptLines.length}, turli ishtirokchilar: ${authorIdx}`,
            "",
            "SUHBAT TARIXI:",
            ...transcriptLines,
          ].join("\n"),
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "unrest_assessment", schema: UNREST_SCHEMA },
      },
    });

    const content = completion.choices[0]?.message?.content;
    if (!content) return null;
    const parsed = JSON.parse(content) as Partial<UnrestAiVerdict>;
    const isRisk = parsed.isRisk === true;
    const confidence = typeof parsed.confidence === "number" ? parsed.confidence : 0;
    const riskLevel: UnrestRiskLevel =
      parsed.riskLevel === "critical" || parsed.riskLevel === "high" || parsed.riskLevel === "watch"
        ? parsed.riskLevel
        : "watch";

    const keyMessageIds = Array.isArray(parsed.keyMessageIds)
      ? Array.from(
          new Set(
            parsed.keyMessageIds
              .map((x) => String(x).replace(/^#/, "").trim())
              .filter((id) => validMsgIds.has(id)),
          ),
        ).slice(0, 10)
      : [];

    if (!isRisk || confidence < 0.7 || keyMessageIds.length === 0) {
      return {
        isRisk: false,
        riskLevel: "watch",
        confidence,
        title: "",
        summary: "",
        rootCause: null,
        plannedWhen: null,
        plannedWhere: null,
        involvedAuthorsCount: 0,
        keyMessageIds: [],
        reasoning: String(parsed.reasoning ?? "").slice(0, 300),
      };
    }

    return {
      isRisk: true,
      riskLevel,
      confidence,
      title: String(parsed.title ?? "Ijtimoiy keskinlik signali").trim().slice(0, 140),
      summary: String(parsed.summary ?? "").trim().slice(0, 700),
      rootCause: parsed.rootCause?.trim() ? parsed.rootCause.trim().slice(0, 300) : null,
      plannedWhen: parsed.plannedWhen?.trim() ? parsed.plannedWhen.trim().slice(0, 160) : null,
      plannedWhere: parsed.plannedWhere?.trim() ? parsed.plannedWhere.trim().slice(0, 160) : null,
      involvedAuthorsCount: Math.max(1, Number(parsed.involvedAuthorsCount) || 1),
      keyMessageIds,
      reasoning: String(parsed.reasoning ?? "").trim().slice(0, 400),
    };
  } catch (error) {
    log.warn(`Unrest AI tahlili xatosi (${input.groupTitle}): ${(error as Error).message}`);
    return null;
  }
}
