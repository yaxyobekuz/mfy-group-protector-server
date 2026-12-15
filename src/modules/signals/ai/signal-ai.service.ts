/**
 * GURUH XABARLARI — AI TAHLILI.
 *
 * Rasmiy MFY guruhlaridan to'plangan xabarlarni o'qib, ularning
 * orasidan SHTAB KO'RISHI KERAK bo'lganlarini ajratadi: shikoyat,
 * taklif va javobsiz qolgan savol.
 *
 * ⚠️ `null` QAYTARADI, XATO OTMAYDI. Bu FON ishi: kalit yo'q bo'lsa,
 * model yiqilsa yoki javob shaklga to'g'ri kelmasa — xabarlar tahlil
 * qilinmagan holida QOLADI va keyingi aylanishda qayta uriniladi.
 * Hech kim bo'sh ekran ko'rmaydi, chunki bu ekranni hech kim kutib
 * turmaydi. Xato otilsa, u job'ni yiqitib, qolgan guruhlarni ham
 * tahlilsiz qoldirardi.
 *
 * ⚠️ MATNNI MODEL YOZMAYDI — `_normalizeSignal` izohiga qara.
 */

import { Injectable, Logger } from "@nestjs/common";
import OpenAI from "openai";

import { env } from "../../../config/env.config";
import { stripLoneSurrogates, truncate } from "../../../common/text.util";
import {LOCAL_GUIDE} from "./andijon";
import { isNoiseSignal, splitQuotedReply, serviceFailure } from "./signal-noise.filter";

type UtilityDomain = "power" | "gas" | "water" | "waste" | "road" | "telecom";

const GENERIC_CATEGORY_IDS = new Set([
  "cmxgpw32z0001nqfrde9kr5ke", // Mahalla uyushmasi
  "cmxgpw3300005nqfra2abtyec", // Xalq qabulxonasi
]);

function stripGenericCategories(ids: string[]): string[] {
  const specialized = ids.filter((id) => !GENERIC_CATEGORY_IDS.has(id));
  return specialized.length > 0 ? specialized : ids;
}

const POWER_TEXT_RE = /(?:свет|сивет|электр|трансформатор|симёғоч|симёгоч|(?:^|[^a-z\u0400-\u04ff])(?:ток|svet|sivet|sivot|svetka|tok|elektr|transformator|tp)(?:$|[^a-z\u0400-\u04ff]))/iu;
const POWER_OK_RE = /(?:свет|сивет|ток|электр|svet|tok|elektr).{0,18}(?:бор-?у|бору|бор\b|ёнди|енди|келди|ишлаяпти|bor-?u|boru|yondi|keldi|ishlayapti)/iu;
const METAN_ONLY_RE = /(?:метан|metan|заправка|zapravka|метанчи|учирит|очрид|очеред|стрелка\s*оч|газда\s*ким\s*бор)/iu;
const HOUSEHOLD_GAS_CTX_RE = /(?:домда|уйда|хонадон|к[ўу]чада|газ\s*бал?лон|газбалон|uyimizda|domda|xonadon|ko'?chada|gaz\s*balon|gazbalon)/iu;
const GAS_TEXT_RE = /(?:газ\s*бал?лон|суюлтирилган|табиий\s*газ|(?<!метан\s)(?<!заправка\s)(?:^|[^a-z\u0400-\u04ff])(?:газ|gaz)(?:$|[^a-z\u0400-\u04ff])|gaz\s*balon|suyultirilgan|tabiiy\s*gaz|газбалон|gazbalon)/iu;
const GAS_OK_RE = /(?:газ|gaz).{0,18}(?:бор-?у|бору|келди|яхши|ишлаяпти|bor-?u|boru|keldi|yaxshi|ishlayapti)/iu;
const WATER_TEXT_RE = /(?:ичимлик\s*сув|сув\s*й[ўу][қк]|канализация|водопровод|ichimlik\s*suv|suv\s*yo['\u02bb\u02bc\u2018\u2019]?q|kanalizatsiya|quvur|[қк]увур|(?:^|[^a-z\u0400-\u04ff])(?:сув|suv|suw)(?:$|[^a-z\u0400-\u04ff]))/iu;
const WATER_OK_RE = /(?:сув|suv).{0,18}(?:бор-?у|бору|чи[қк]ди|келди|бериляпти|берилябди|яхши|bor-?u|boru|chiqdi|keldi|berilyapti|yaxshi)/iu;
const WASTE_TEXT_RE = /(?:мусор|мусир|чиқинди|ахлат|тоза\s*ҳудуд|тоза\s*худуд|musor|musir|chiqindi|axlat|toza\s*hudud)/iu;
const ROAD_TEXT_RE = /(?:асфальт|йўлларимиз|шағал|кўприк|чуқур|asfalt|shag['\u02bb\u02bc\u2018\u2019]?al|ko['\u02bb\u02bc\u2018\u2019]?prik|chuqur)/iu;
const TELECOM_TEXT_RE = /(?:интернет|вайфай|wi-?fi|uztelecom|оптика|internet|optika)/iu;

function detectUtilityDomains(newBody: string): UtilityDomain[] {
  const found: UtilityDomain[] = [];
  if (POWER_TEXT_RE.test(newBody) && !POWER_OK_RE.test(newBody)) found.push("power");
  if (
    GAS_TEXT_RE.test(newBody) &&
    !GAS_OK_RE.test(newBody) &&
    (!METAN_ONLY_RE.test(newBody) || HOUSEHOLD_GAS_CTX_RE.test(newBody))
  ) {
    found.push("gas");
  }
  if (WATER_TEXT_RE.test(newBody) && !WATER_OK_RE.test(newBody)) found.push("water");
  if (WASTE_TEXT_RE.test(newBody)) found.push("waste");
  if (ROAD_TEXT_RE.test(newBody)) found.push("road");
  if (TELECOM_TEXT_RE.test(newBody)) found.push("telecom");
  return found;
}

function classifyCategoryDomain(cat: AnalyzableCategory): UtilityDomain | null {
  const hay = (cat.name + " " + (cat.parentName ?? "") + " " + (cat.description ?? "")).toLowerCase();
  if (/elektr|электр/.test(hay)) return "power";
  if (/gaz|газ/.test(hay)) return "gas";
  if (/ichimlik suv|kanalizatsiya|сув/.test(hay)) return "water";
  if (/toza hudud/i.test(cat.name)) return "waste";
  if (/avtomobil yo|yo.{0,3}l xo/.test(hay)) return "road";
  if (/internet|aloqa|telekom/.test(hay)) return "telecom";
  return null;
}

interface CategoryDomainMeta {
  byId: Map<string, UtilityDomain>;
  domainToId: Partial<Record<UtilityDomain, string>>;
}

import { SignalKind, SignalSeverity } from "@prisma/client";
import {
  AI_MAX_RETRIES,
  AI_TEMPERATURE,
  AI_TIMEOUT_MS,
  MIN_CONFIDENCE,
  MAX_MESSAGES_PER_CALL,
  MAX_OUTPUT_TOKENS,
  MAX_SIGNALS,
  MAX_SUMMARY,
  MODEL,
  PRODUCIBLE_KINDS,
  SIGNALS_SCHEMA,
  SUGGESTION_MIN_SEVERITY,
  SYSTEM_PROMPT,
  VERIFIER_SCHEMA,
  VERIFIER_SYSTEM_PROMPT,
} from "./signal-ai.constants";

/** Tahlilga beriladigan xabar (navbatdan o'qilgan qator). */
export interface AnalyzableMessage {
  /**
   * NAVBAT QATORINING ID'SI — `group_messages.id`.
   *
   * ⚠️ MODELGA BERILMAYDI (`buildUserText` da yo'q): u xabarni
   * Telegram'dagi `messageId` orqali ko'rsatadi. Bu ustun esa
   * CHAQIRUVCHIGA kerak — `AnalysisResult.consumed` dagi xabarlarni
   * aynan shu id bo'yicha "ko'rildi" deb belgilaydi. Avval servis
   * o'zining ro'yxatini belgilardi va modelga berilmagan xabarlar
   * ham muhrlanib ketardi (izoh `consumed` da).
   */
  id: string;
  chatId: string;
  messageId: string;
  senderTgId: string | null;
  senderName: string | null;
  text: string;
  replyToText: string | null;
  sentAt: Date;
}

/**
 * MODELGA BERILADIGAN YO'NALISH — `issue_categories` dan.
 *
 * ⚠️ `mobile-ai.service.ts#AnalyzableCategory` BILAN AYNI SHAKL va
 * bu ATAYLAB: ikkisi ham AYNI jadvaldan o'qiydi ("yo'nalishlar
 * ilovaga alohida ochilmaydi" doktrinasi, `schema.prisma`). Umumiy
 * tipga chiqarilmadi, chunki ikki modul bir-biriga bog'lanib
 * qolardi — shakl bir xil bo'lsa ham MAQSAD boshqa: biri fuqaroga
 * taklif qiladi, bu esa hisobot kesimini to'ldiradi.
 */
export interface AnalyzableCategory {
  id: string;
  name: string;
  description: string | null;
  /**
   * ⚠️ ASOSIY YO'NALISH NOMI — KICHIK YO'NALISH UCHUN. Yakka
   * "Ichimlik suvi" degan yozuv kontekstsiz qoladi va model uni
   * "Tozalik va ekologiya" bilan adashtirishi mumkin (mobil AI
   * dagi ayni sabab).
   */
  parentName?: string | null;
}

/** Tahlil natijasidagi bitta signal — bazaga shu shaklda yoziladi. */
export interface AnalyzedSignal {
  chatId: string;
  messageId: string;
  kind: SignalKind;
  severity: SignalSeverity;
  summary: string;
  confidence?: number;
  reason?: string;
  /**
   * AI TAXMIN QILGAN YO'NALISH — `null` bo'lishi MUMKIN.
   *
   * ⚠️ `null` — NOSOZLIK EMAS: model ro'yxatda yo'q id qaytargan
   * bo'lsa (yoki yo'nalishlar umuman sozlanmagan bo'lsa) signal
   * BARIBIR yoziladi, faqat yo'nalishsiz. Shikoyatni yo'nalish
   * taxmini uchun tashlab yuborish eng yomon natija bo'lardi.
   */
  categoryId: string | null;
  categoryIds: string[];
  senderTgId: string | null;
  senderName: string | null;
  sentAt: Date;
}

export interface AnalysisResult {
  signals: AnalyzedSignal[];
  model: string;
  /**
   * MODELGA HAQIQATAN BERILGAN xabarlar.
   *
   * ⚠️ BU MAYDON NOSOZLIKNI TUZATISH UCHUN QO'SHILDI. Avval
   * `analyze()` ichida `messages.slice(0, MAX_MESSAGES_PER_CALL)`
   * qilinardi, lekin `signals.service.ts` guruhning BARCHA navbatdagi
   * xabarini `analyzedAt` bilan belgilardi — ya'ni 15 dan ortig'i
   * modelga KO'RSATILMAY, lekin "ko'rildi" deb muhrlanardi va
   * `sweep()` ularni o'chirib yuborardi.
   *
   * O'LCHANGAN (2026-11-25): 54 holatda 15 dan ortiq xabar
   * belgilangan, JAMI 821 xabar modelga berilmasdan yo'qolgan (eng
   * kattasi — 93 xabarlik guruh, 78 tasi ko'rilmagan). Bu
   * `signal-ai.constants.ts#MAX_MESSAGES_PER_CALL` dagi "navbat
   * yo'qolmaydi, faqat sekinlashadi" izohiga TO'G'RIDAN-TO'G'RI
   * qarshi edi.
   *
   * ⚠️ CHEGARA SHU YERDA QOLADI (servisda emas): `MAX_MESSAGES_PER_CALL`
   * — so'rovning og'irligi haqidagi qaror va u so'rovni YUBORADIGAN
   * joyga tegishli. Servis esa nimani belgilashni SHU MAYDONDAN
   * biladi — taxmin qilmaydi.
   */
  consumed: AnalyzableMessage[];
}

/** Modeldan kelgan xom yozuv. */
export interface VerificationCandidate {
  idx: number;
  newBody: string;
  quotedContext?: string | null;
  proposedSummary: string;
  proposedCategoryIds: string[];
}

export interface VerifiedVerdict {
  idx: number;
  approve: boolean;
  categoryIds: string[];
  summary: string;
  reason: string;
}

interface RawSignal {
  messageId?: unknown;
  kind?: unknown;
  severity?: unknown;
  categoryId?: unknown;
  categoryIds?: unknown;
  summary?: unknown;
  confidence?: unknown;
  reason?: unknown;
}

/**
 * ⚠️ `PRODUCIBLE_KINDS`, `Object.values(SignalKind)` EMAS. Model
 * `question` qaytarsa u RAD ETILADI: toifa Prisma enum'ida hali
 * bor, lekin AI uni ishlab chiqarmaydi (izoh — konstantalar
 * faylida). Sxema ham shu ro'yxatni beradi, lekin sxema QIYMATNI
 * majburlamaydi (cheat sheet, §6) — ishonchli tekshiruv SHU YERDA.
 */
const VALID_KINDS = new Set<string>(PRODUCIBLE_KINDS);
const VALID_SEVERITIES = new Set<string>(Object.values(SignalSeverity));

@Injectable()
export class SignalAiService {
  private readonly logger = new Logger(SignalAiService.name);
  private client: OpenAI | null = null;

  /**
   * AI yoqilganmi — job shuni tekshirib, bo'sh aylanmaydi.
   *
   * ⚠️ KALIT YO'QLIGI XATO EMAS: AI'siz tizim o'z ishini davom
   * ettiraveradi (guruh kuzatuvi to'planadi, qo'lda muammo yuborish
   * ishlaydi) — faqat avtomatik tahlil bo'lmaydi.
   */
  isEnabled(): boolean {
    return Boolean(env.aiApiKey);
  }

  /** Model nomi — panelda "qaysi model ishlayapti" deb ko'rsatiladi. */
  get model(): string {
    return MODEL;
  }

  /**
   * BITTA GURUHNING xabarlarini tahlil qiladi.
   *
   * ⚠️ BITTA GURUH — BITTA SO'ROV. Ikki guruhning yozishmasi bitta
   * so'rovga tushsa, model ularni BIR SUHBAT deb o'qib, xulosani
   * aralashtirib yuborardi ("A mahallada suv yo'q" + "B mahallada
   * yo'l buzilgan" → bitta signal).
   *
   * @param categories Panelda sozlangan FAOL yo'nalishlar. Bo'sh
   *   bo'lsa tahlil TO'XTAMAYDI — signallar yo'nalishsiz yoziladi
   *   (izoh `AnalyzedSignal.categoryId` da).
   *
   * @returns Nosozlikda `null` — xabarlar navbatda QOLADI.
   */
  async analyze(
    messages: AnalyzableMessage[],
    categories: AnalyzableCategory[] = [],
    recentSummaries: string[] = [],
  ): Promise<AnalysisResult | null> {
    const client = this.getClient();
    if (!client || messages.length === 0) return null;

    const batch = messages.slice(0, MAX_MESSAGES_PER_CALL);
    const byMessageId = new Map(batch.map((message) => [message.messageId, message]));
    const validCategories = new Set(categories.map((category) => category.id));
    const categoryMeta: CategoryDomainMeta = { byId: new Map(), domainToId: {} };
    for (const category of categories) {
      const domain = classifyCategoryDomain(category);
      if (domain) {
        categoryMeta.byId.set(category.id, domain);
        if (!categoryMeta.domainToId[domain]) categoryMeta.domainToId[domain] = category.id;
      }
    }

    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await client.chat.completions.create(
        {
          model: MODEL,
          temperature: AI_TEMPERATURE,
          messages: [
            { role: "system", content: SYSTEM_PROMPT + "\n" + LOCAL_GUIDE },
            {
              role: "user",
              /**
               * ⚠️ OXIRGI HIMOYA: yolg'iz surrogat BIZNING
               * kesishimizdan emas, MANBADAN ham kelishi mumkin
               * (Telegram buzuq matn uzatsa). O'sha holatda butun
               * guruh yana jimgina to'xtab qolardi — sabab esa
               * "no low surrogate" degan xatodan topilmasdi.
               * Izoh: `common/text.util.ts`.
               */
              content: stripLoneSurrogates(
                this.buildUserText(batch, categories, recentSummaries),
              ),
            },
          ],
          // ⚠️ JSON SXEMASI, `json_object` EMAS. Shlyuzda
          // TEKSHIRILGANI — `json_schema` (cheat sheet, §6);
          // `json_object` rejimi esa tekshirilmagan va shlyuz uni
          // rad etsa tahlil BUTUNLAY ishlamay qolardi. Sxema
          // berilganda javob shakli kafolatlanadi va `JSON.parse`
          // ```json``` bloki ustida yiqilmaydi.
          //
          // ⚠️ SXEMA QIYMATNI MAJBURLAMAYDI, FAQAT SHAKLNI (cheat
          // sheet, §6): `kind` ga `enum` berilgan bo'lsa ham model
          // begona qiymat qaytarishi mumkin — shuning uchun
          // `normalizeSignal` tekshiruvi O'RNIDA QOLADI.
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "signals",
              schema: SIGNALS_SCHEMA,
            },
          },
          // ⚠️ `max_tokens` — ISHLAYDI, lekin "yangi nomni shlyuz
          // e'tiborsiz qoldiradi" degan avvalgi sabab ENDI TO'G'RI
          // EMAS: 2026-11-18 da tekshirilganda `max_completion_tokens`
          // ham HURMAT QILINDI (20 berilganda javob aynan 20 tokenda
          // `finish_reason: "length"` bilan kesildi). Ya'ni ikkisi
          // ham yaroqli; `max_tokens` shunchaki O'RNIDA QOLDIRILDI,
          // chunki u tekshirilgan va almashtirish hech narsa
          // bermaydi.
          //
          // ⚠️ `temperature` YUBORILMAYDI — izoh konstantalar
          // faylida.
          max_tokens: MAX_OUTPUT_TOKENS,
        },
        { timeout: AI_TIMEOUT_MS, maxRetries: AI_MAX_RETRIES },
      );
    } catch (error) {
      this.logger.warn(`AI chaqiruvi muvaffaqiyatsiz: ${(error as Error).message}`);
      return null;
    }

    const choice = completion.choices[0];

    // ⚠️ KESILGAN JAVOB PARSE QILINMAYDI: yarim JSON ba'zan yaroqli
    // ko'rinadi (massiv yopilib qolgan) va yarim ro'yxat TO'LIQ javob
    // bo'lib chiqardi — qolgan signallar esa jimgina yo'qolardi.
    if (choice?.finish_reason === "length") {
      this.logger.warn("AI javobi token chegarasida kesildi — to'plam qaytadan ko'riladi");
      return null;
    }

    const content = choice?.message?.content;
    if (!content) return null;

    let parsed: { signals?: unknown };
    try {
      parsed = JSON.parse(content) as { signals?: unknown };
    } catch {
      this.logger.warn("AI javobi JSON emas");
      return null;
    }

    const raw = Array.isArray(parsed.signals) ? (parsed.signals as RawSignal[]) : [];

    /**
     * ⚠️ AYNI `messageId` IKKI MARTA KELSA — BITTASI OLINADI.
     * Model bir javobda o'sha xabarni qayta-qayta ko'rsatishi mumkin
     * va har biri ALOHIDA qator bo'lib yozilardi: bazada 5 holat
     * topilgan (ayni `chat_id` + `message_id`, ayni soniyada ikki
     * signal). `group_signals` da `@@unique([chatId, messageId])` yo'q
     * va u ATAYLAB yo'q — bir xabar haqida HAR XIL mavzudagi ikki
     * signal bo'lishi mumkin — shuning uchun to'siq shu yerda.
     */
    const seen = new Set<string>();
    const signals = raw
      .map((item) => this.normalizeSignal(item, byMessageId, validCategories, categoryMeta))
      .filter((item): item is AnalyzedSignal => item !== null)
      .filter((item) => {
        if (seen.has(item.messageId)) return false;
        seen.add(item.messageId);
        return true;
      })
      .slice(0, MAX_SIGNALS);

    const recovery: Record<string,string> = {
      waste: "Maishiy chiqindilarni o‘z vaqtida olib ketish so‘ralmoqda.",
      gas: "Gaz ta’minotida uzilish borligi aytilmoqda.",
      power: "Elektr ta’minotida uzilish borligi aytilmoqda.",
      water: "Suv ta’minotida uzilish borligi aytilmoqda.",
    };
    const preserve = (sig: AnalyzedSignal): AnalyzedSignal => {
      const body = splitQuotedReply(byMessageId.get(sig.messageId)?.text ?? "").newBody;
      const domain = serviceFailure(body);
      const id = domain && categoryMeta.domainToId[domain];
      if (!domain || !id) return sig;
      const dogs = /(?:итлар|дайди|itlar|собак)/i.test(body) && /тит|соч|tit|soch|рвут|разрыва|растаск/i.test(body);
      const independent = /тутинг|тутиб|tutib|tuting|ловит|отлов|тишла|tishla|укус|ҳужум|хужум|hujum|напал/i.test(body);
      const one = domain !== "waste" || (dogs && !independent && !detectUtilityDomains(body).some(d => d !== "waste") && !/maktab|мактаб|банк|касалхона|шифохона|боғча|bog‘cha|qurilish|қурилиш/i.test(body));
      const ids = one ? [id] : [...new Set([id,...sig.categoryIds.filter(x => x !== ecologyId)])].slice(0,3);
      return {...sig,categoryId:id,categoryIds:ids,summary:one && dogs ? recovery.waste : sig.summary};
    };
    const ecologyId = categories.find(c => /^ekologiya/i.test(c.name))?.id;
    for (const src of batch) {
      const body = splitQuotedReply(src.text).newBody;
      const domain = serviceFailure(body);
      const id = domain && categoryMeta.domainToId[domain];
      if (!id || !domain || seen.has(src.messageId) || isNoiseSignal(body)) continue;
      signals.push({chatId:src.chatId,messageId:src.messageId,kind:SignalKind.complaint,severity:SignalSeverity.normal,
        summary:recovery[domain],categoryId:id,categoryIds:[id],confidence:0.9,
        senderTgId:src.senderTgId,senderName:src.senderName,sentAt:src.sentAt});
    }
    if (signals.length === 0) {
      return { signals, model: MODEL, consumed: batch };
    }

    const candidates: VerificationCandidate[] = signals.map((sig, idx) => {
      const src = byMessageId.get(sig.messageId);
      const split = splitQuotedReply(src?.text ?? sig.summary);
      const previous = src?.senderTgId ? batch.filter(m => m.senderTgId === src.senderTgId &&
        m.sentAt < src.sentAt && src.sentAt.getTime() - m.sentAt.getTime() <= 300000).slice(-2).map(m => m.text).join(" ") : "";
      const quoted = src?.replyToText?.trim() || split.quotedContext || previous || null;
      return {
        idx,
        newBody: split.newBody || src?.text || sig.summary,
        quotedContext: quoted,
        proposedSummary: sig.summary,
        proposedCategoryIds: sig.categoryIds,
      };
    });

    const verdicts = await this.verifyCandidateSignals(candidates, categories);
    if (!verdicts) {
      return { signals: signals.filter(s => (s.confidence ?? 0) >= MIN_CONFIDENCE).map(preserve), model: MODEL, consumed: batch };
    }

    const byIdx = new Map(verdicts.map((v) => [v.idx, v]));
    const verified: AnalyzedSignal[] = [];
    let rejectedCount = 0;

    for (let i = 0; i < signals.length; i++) {
      const sig = signals[i];
      const v = byIdx.get(i);
      if (!v && (sig.confidence ?? 0) < MIN_CONFIDENCE) continue;
      if (!v || (!v.approve && serviceFailure(candidates[i].newBody))) {
        verified.push(preserve(sig));
        continue;
      }
      if (!v.approve) {
        rejectedCount++;
        continue;
      }
      const nextCats =
        v.categoryIds.length > 0 ? v.categoryIds : stripGenericCategories(sig.categoryIds);
      const finalCats = nextCats.slice(0, 3);
      const nextSummary = v.summary
        ? truncate(v.summary.replace(/@[a-zA-Z0-9_]+/g, "").trim(), MAX_SUMMARY)
        : sig.summary;
      verified.push({
        ...sig,
        categoryIds: finalCats,
        categoryId: finalCats[0] ?? null,
        summary: nextSummary || sig.summary,
      });
    }

    if (rejectedCount > 0) {
      this.logger.log(
        `Stage-2 skeptic rejected ${rejectedCount}/${signals.length} candidate signal(s)`,
      );
    }

    return { signals: verified.map(preserve), model: MODEL, consumed: batch };
  }

  /**
   * 2-BOSQICH SKEPTIK HAKAM: nomzod signallarni qat'iy tekshirib,
   * shovqin/e'lon/halusinatsiyalarni rad etadi va yo'nalishlarni aniqlashtiradi.
   * Tarmoq nosozligida `null` qaytaradi (1-bosqichga xavfsiz qaytish).
   */
  async verifyCandidateSignals(
    candidates: VerificationCandidate[],
    categories: AnalyzableCategory[],
  ): Promise<VerifiedVerdict[] | null> {
    if (candidates.length === 0) return [];
    const client = this.getClient();
    if (!client) return null;

    const validCategories = new Set(categories.map((c) => c.id));
    const catLines = categories.map((c) =>
      c.parentName
        ? `- ${c.id} | ${c.parentName} / ${c.name}`
        : `- ${c.id} | ${c.name}`,
    );

    const itemLines = candidates.map((c) => {
      const ctxPart = c.quotedContext
        ? `\n[ESKI JAVOB BERILGAN XABAR — FAQAT KONTEKST]: ${truncate(c.quotedContext, 180, "")}`
        : "";
      return [
        `### NOMZOD idx=${c.idx}`,
        `[YANGI XABAR]: ${truncate(c.newBody, 500, "")}${ctxPart}`,
        `[1-BOSQICH SUMMARY]: ${c.proposedSummary}`,
        `[1-BOSQICH CATEGORIES]: ${JSON.stringify(c.proposedCategoryIds)}`,
      ].join("\n");
    });

    const userContent = stripLoneSurrogates(
      [
        "FAOL YO'NALISHLAR (ID | NOM):",
        ...catLines,
        "",
        "TEKSHIRILADIGAN NOMZODLAR:",
        ...itemLines,
      ].join("\n"),
    );

    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await client.chat.completions.create(
        {
          model: MODEL,
          temperature: 0.0,
          messages: [
            { role: "system", content: VERIFIER_SYSTEM_PROMPT + "\n" + LOCAL_GUIDE },
            { role: "user", content: userContent },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "signal_verdicts",
              schema: VERIFIER_SCHEMA,
            },
          },
          max_tokens: 2048,
        },
        { timeout: AI_TIMEOUT_MS, maxRetries: 1 },
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Stage-2 verifier xatosi (1-bosqichga qaytiladi): ${msg}`);
      return null;
    }

    const content = completion.choices[0]?.message?.content;
    if (!content) return null;

    let parsed: { verdicts?: unknown };
    try {
      parsed = JSON.parse(content) as { verdicts?: unknown };
    } catch {
      this.logger.warn("Stage-2 verifier javobi JSON emas");
      return null;
    }

    if (!Array.isArray(parsed.verdicts)) return null;

    const candByIdx = new Map(candidates.map((c) => [c.idx, c]));
    const out: VerifiedVerdict[] = [];

    for (const raw of parsed.verdicts as Array<Record<string, unknown>>) {
      if (!raw || typeof raw !== "object") continue;
      const idx = Number(raw.idx);
      if (!Number.isInteger(idx) || !candByIdx.has(idx)) continue;
      const cand = candByIdx.get(idx)!;
      const approve = raw.approve === true;

      const rawCats = Array.isArray(raw.categoryIds) ? raw.categoryIds : [];
      const cleanCats: string[] = [];
      for (const item of rawCats) {
        if (typeof item !== "string") continue;
        const id = item.trim();
        if (id && validCategories.has(id) && !cleanCats.includes(id)) {
          cleanCats.push(id);
        }
      }
      const stripped = stripGenericCategories(
        cleanCats.length > 0 ? cleanCats : cand.proposedCategoryIds.filter((id) => validCategories.has(id)),
      ).slice(0, 3);

      const summary =
        typeof raw.summary === "string" && raw.summary.trim()
          ? truncate(raw.summary.replace(/@[a-zA-Z0-9_]+/g, "").trim(), MAX_SUMMARY)
          : cand.proposedSummary;
      const reason =
        typeof raw.reason === "string" ? truncate(raw.reason.trim(), 200) : "";

      out.push({
        idx,
        approve,
        categoryIds: stripped,
        summary,
        reason,
      });
    }

    return out;
  }

  // ───────────────────────────────────────────────────────────────

  /**
   * ⚠️ `baseURL` MAJBURIY: SDK standart holda `api.openai.com` ga
   * boradi. Berilmasa bizning kalit begona serverga yuborilardi va
   * xato 401 bo'lib ko'rinardi — ya'ni "kalit noto'g'ri" deb izlab,
   * sababini (manzil) topish qiyin bo'lardi.
   *
   * ⚠️ SDK O'ZGARMAYDI: shlyuz OpenAI bilan MOS (cheat sheet, §3),
   * ya'ni `openai` paketi o'z joyida qoladi va faqat manzil
   * almashadi. Qo'lda `fetch` yozish SSE'ni, qayta urinishni va
   * timeout'ni qaytadan yozishni talab qilardi.
   */
  private getClient(): OpenAI | null {
    if (!env.aiApiKey) return null;
    this.client ??= new OpenAI({
      apiKey: env.aiApiKey,
      baseURL: env.aiBaseUrl,
    });
    return this.client;
  }

  /**
   * Xabarlarni modelga beriladigan matnga aylantiradi.
   *
   * Har qator `#<id> [vaqt] Ism: matn` — model `messageId` ni shundan
   * oladi va biz signalni HAQIQIY xabarga bog'lay olamiz.
   *
   * ⚠️ YO'NALISHLAR RO'YXATI SHU YERDA, PROMPTDA EMAS: u panelda
   * o'zgaradigan JONLI ma'lumot (`issue_categories`). Promptga
   * yozilsa, yangi yo'nalish qo'shilganda ikkisi jimgina ajralib
   * ketardi — model esa endi yo'q bo'lgan id'ni qaytarib turardi.
   *
   * ⚠️ RO'YXAT XABARLARDAN KEYIN, OLDIN EMAS: uzun ro'yxat boshda
   * turganda model asosiy ishni (xabarlarni o'qish) ro'yxatdan
   * KEYIN ko'rardi. Oxirdagi ko'rsatma esa qaror payti yaqinroq
   * turadi.
   */
  private buildUserText(
    messages: AnalyzableMessage[],
    categories: AnalyzableCategory[],
    recentSummaries: string[] = [],
  ): string {
    const lines = messages
      .map((message) => {
        const who = message.senderName || "Noma'lum";

        // Soat:daqiqa yetarli — sana bitta to'plam ichida bir xil.
        // ⚠️ Bu MODEL uchun, ekran uchun emas: shuning uchun
        // `date.util.ts` dan o'tmaydi (u o'zbekcha matn beradi va
        // model uchun "14:30" yetarli).
        const time = `${String(message.sentAt.getUTCHours()).padStart(2, "0")}:${String(
          message.sentAt.getUTCMinutes(),
        ).padStart(2, "0")}`;

        // Javob bo'lsa — nimaga javob ekani. "Ha, menda ham shunday"
        // degan xabar o'zicha ma'nosiz, javob bo'lgani bilan ma'noli.
        //
        // ⚠️ `truncate`, `slice` EMAS — VA BU TIRIK NOSOZLIK
        // TUZATISHI. `slice(0, 120)` emojini surrogat juftligining
        // o'rtasidan kesib, shlyuzga yaroqsiz JSON yuborardi
        // ("no low surrogate"). Bitta guruh shu sababli
        // 24-noyabrdan beri umuman tahlil qilinmagan. Batafsil:
        // `common/text.util.ts`.
        const split = splitQuotedReply(message.text);
        const quoted = message.replyToText?.trim() || split.quotedContext;
        const body = split.newBody || message.text.trim();
        if (quoted) {
          return `#${message.messageId} [${time}] ${who}:\n[YANGI XABAR]: ${body}\n[ESKI JAVOB BERILGAN XABAR — FAQAT KONTEKST]: ${truncate(quoted, 160, "")}`;
        }
        return `#${message.messageId} [${time}] ${who}:\n[YANGI XABAR]: ${body}`;
      })
      .join("\n");

    /**
     * ALLAQACHON QAYD ETILGAN — SHU GURUHNING OCHIQ SIGNALLARI.
     *
     * ⚠️ NIMA UCHUN MODELGA BERILADI: u bir aylanishda guruhdan
     * faqat 15 xabar ko'radi va O'ZINING avvalgi xulosasini
     * KO'RMAYDI. Shuning uchun bitta svet uzilishi ketma-ket
     * to'plamlarda qayta-qayta signal bo'lardi — promptdagi "bitta
     * signalga birlashtir" qoidasi faqat BITTA so'rov ichida
     * ishlaydi.
     *
     * ⚠️ BU KODDAGI TO'SIQNING O'RNINI BOSMAYDI
     * (`signals.service.ts` → `topicKey`), chunki model ro'yxatni
     * e'tiborsiz qoldirishi mumkin. Lekin filtr FAQAT tanigan
     * mavzularni birlashtiradi — ro'yxatga tushmagan takrorni
     * (masalan "it talayapti") faqat MODEL tutib qoladi. Ikkisi bir
     * joyni emas, BOSHQA-BOSHQA joyni yopadi.
     *
     * ⚠️ BO'SH BO'LSA BO'LIM QO'SHILMAYDI — yo'nalishlar bilan ayni
     * sabab: bo'sh sarlavha modelni chalg'itadi.
     */
    const recent =
      recentSummaries.length > 0
        ? [
            "",
            "AVVALGI MASALALAR (boshqa mavzuni takrorlama, lekin elektr, gaz, suv va chiqindi takrorlarini alohida qaytar):",
            ...recentSummaries.map((summary) => `- ${summary}`),
          ]
        : [];

    // ⚠️ YO'NALISH YO'Q BO'LSA BO'LIM UMUMAN QO'SHILMAYDI: bo'sh
    // "YO'NALISHLAR:" sarlavhasi modelni chalg'itib, o'zidan id
    // o'ylab topishga undardi.
    if (categories.length === 0) {
      return recent.length > 0 ? [lines, ...recent].join("\n") : lines;
    }

    const list = categories
      .map((category) => {
        // ⚠️ "ASOSIY → Kichik" (mobil AI bilan ayni sabab): yakka
        // "Ichimlik suvi" kontekstsiz qoladi.
        const label = category.parentName
          ? `${category.parentName} → ${category.name}`
          : category.name;

        return category.description
          ? `- ${category.id} — ${label} (${category.description})`
          : `- ${category.id} — ${label}`;
      })
      .join("\n");

    return [
      "XABARLAR:",
      lines,
      ...recent,
      "",
      "YO'NALISHLAR (categoryId faqat shu ro'yxatdan):",
      list,
    ].join("\n");
  }

  /**
   * Model javobidagi bitta yozuvni tozalaydi.
   *
   * ⚠️ MATN MODELDAN OLINMAYDI. `summary` — XABARNING O'Z MATNI,
   * model yozgan xulosa emas. Avval model qisqa sarlavha yozardi va u
   * har safar "...aytilgan", "...haqida shikoyat bor" degan o'ramga
   * aylanib, odamning o'z gapini uzoqlashtirardi. Odam shikoyatni o'z
   * so'zi bilan o'qiganda tezroq tushunadi — model esa faqat TANLAYDI
   * va TOIFALAYDI.
   *
   * @returns Yaroqsiz bo'lsa `null` — o'sha yozuv TASHLANADI (butun
   *   to'plam emas: bitta yaroqsiz yozuv qolganlarini yo'qotmasligi
   *   kerak).
   */
  private normalizeSignal(
    raw: RawSignal,
    byMessageId: Map<string, AnalyzableMessage>,
    validCategories: ReadonlySet<string>,
    categoryMeta?: CategoryDomainMeta,
  ): AnalyzedSignal | null {
    if (!raw || typeof raw !== "object") return null;

    // ⚠️ BU TEKSHIRUV ENDI `question` NI HAM TUTADI: `VALID_KINDS`
    // `PRODUCIBLE_KINDS` dan yasalgan, ya'ni model eski toifani
    // qaytarsa signal TASHLANADI. Prisma enum'ida `question` hali
    // bor — demak bazaga yozilib ketishi MUMKIN edi va faqat shu
    // qator buni to'sib turadi.
    const kind = String(raw.kind ?? "").trim();
    if (!VALID_KINDS.has(kind)) return null;

    // ⚠️ XABARGA BOG'LANMAGAN SIGNAL TASHLANADI: matn ham, havola
    // ham, muallif ham, vaqt ham O'SHA xabardan keladi. Ularsiz
    // signal "kimdir nimadir dedi" bo'lib qolardi va tekshirib
    // bo'lmasdi. Model o'ylab topgan `messageId` ham shu yerda
    // ushlanadi.
    //
    // ⚠️ BOSHIDAGI `#` OLIB TASHLANADI. `qwen3.5` raqamni ro'yxatda
    // ko'rgan shaklida — `"#102"` deb qaytaradi (shlyuzda 3/3
    // takrorlangan), navbat kaliti esa YALANG'OCH `"102"`. Tozalanmasa
    // `byMessageId.get()` HAR DOIM bo'sh qaytarib, HAMMA signal
    // tashlanardi va buni topish deyarli imkonsiz bo'lardi:
    //   - AI chaqiruvi MUVAFFAQIYATLI (xato yo'q, log jim),
    //   - xabarlar `analyzedAt` bilan belgilanadi (navbat o'smaydi),
    //   - panelda esa "0 signal" — ya'ni "guruhda muammo yo'q" degan
    //     XULOSAGA o'xshab ko'rinardi.
    // Promptda ham aytilgan, lekin prompt KAFOLAT EMAS — tekshiruv
    // shu yerda.
    const messageId = String(raw.messageId ?? "")
      .trim()
      .replace(/^#/, "");
    const source =
      byMessageId.get(messageId) ??
      (/^m(\d+)$/i.test(messageId) ? byMessageId.get(messageId.slice(1)) : undefined);
    if (!source) return null;

    const text = source.text.trim();
    if (!text) return null;
    if (isNoiseSignal(text)) return null;

    const severity = String(raw.severity ?? "").trim();

    const resolvedSeverity = VALID_SEVERITIES.has(severity)
      ? (severity as SignalSeverity)
      : SignalSeverity.normal;

    /**
     * ⚠️ PAST VA O'RTA DARAJADAGI TAKLIF OLINMAYDI — sozlama
     * qarori, izoh `SUGGESTION_MIN_SEVERITY` da. Promptda ham
     * aytilgan, lekin prompt KAFOLAT EMAS (`qwen3.5` ko'rsatmani
     * taxminan bajaradi) — ishonchli tekshiruv SHU YERDA, `kind`
     * tekshiruvidagi ayni mantiq bilan.
     *
     * ⚠️ SHIKOYATGA TEGISHLI EMAS: `complaint` har qanday
     * jiddiylikda yoziladi. Chegara FAQAT taklifga qo'yilgan,
     * chunki past darajali taklif — fikr, hal qilinishi kerak
     * bo'lgan muammo emas.
     *
     * ⚠️ SANOQCHI YO'Q, ATAYLAB: bu `question` toifasini tashlash
     * bilan ayni narsa — model ishlab chiqarmasligi KERAK bo'lgan
     * yozuv, shovqin emas. Shuning uchun `filtered` ga
     * qo'shilmaydi (u "shovqin" degan BOSHQA o'lchov) va jim
     * tashlanadi.
     */
    if (
      kind === SignalKind.suggestion &&
      resolvedSeverity !== SUGGESTION_MIN_SEVERITY
    ) {
      return null;
    }

    /**
     * ⚠️ BEGONA YO'NALISH SIGNALNI O'LDIRMAYDI, `null` ga tushadi.
     * Bu `messageId` dan FARQLI muomala va farq ataylab:
     *
     *   messageId yo'q  → signalni TEKSHIRIB BO'LMAYDI (matn ham,
     *                     havola ham, muallif ham o'sha xabardan) →
     *                     tashlanadi;
     *   categoryId yo'q → signal TO'LIQ, faqat hisobot kesimi
     *                     to'lmaydi → saqlanadi.
     *
     * Ikkisini bir xil qattiq tekshirish model yo'nalishni chalkash
     * tanlagani uchun HAQIQIY shikoyatni yo'qotardi.
     *
     * ⚠️ `mobile-ai` da bu teskari (`null` qaytaradi) — chunki u
     * yerda taklifning O'ZI yuk, bu yerda esa signal.
     */
    const mergedCategoryIds: string[] = [];
    const pushCat = (id: string | null | undefined) => {
      if (!id) return;
      const clean = id.trim();
      if (!clean || !validCategories.has(clean)) return;
      if (!mergedCategoryIds.includes(clean) && mergedCategoryIds.length < 3) {
        mergedCategoryIds.push(clean);
      }
    };
    if (Array.isArray(raw.categoryIds)) {
      for (const item of raw.categoryIds) {
        if (typeof item === "string") pushCat(item);
      }
    }
    pushCat(typeof raw.categoryId === "string" ? raw.categoryId : null);

    const confidence = typeof raw.confidence === "number" ? raw.confidence : Number(raw.confidence ?? 0);
    if (!Number.isFinite(confidence) || confidence < 0.7) return null;

    const rawSummary = typeof raw.summary === "string" ? raw.summary.replace(/@[a-zA-Z0-9_]+/g, "").trim() : "";
    let cleanSummary = truncate(rawSummary || text, MAX_SUMMARY);
    if (!cleanSummary) return null;

    const { newBody } = splitQuotedReply(text);
    const bodyForCheck = newBody || text;
    if (isNoiseSignal(bodyForCheck)) return null;

    const sourceDomains = detectUtilityDomains(bodyForCheck);
    const coreUtilities = sourceDomains.filter((d) => d === "power" || d === "gas" || d === "water");
    if (coreUtilities.length === 1 && mergedCategoryIds.length === 1 && categoryMeta) {
      const srcDomain = coreUtilities[0];
      const aiDomain = categoryMeta.byId.get(mergedCategoryIds[0]);
      if (aiDomain && (aiDomain === "power" || aiDomain === "gas" || aiDomain === "water") && aiDomain !== srcDomain) {
        const matchedCatId = categoryMeta.domainToId[srcDomain];
        if (matchedCatId && validCategories.has(matchedCatId)) {
          mergedCategoryIds[0] = matchedCatId;
        }
      }
      const summaryDomains = detectUtilityDomains(cleanSummary).filter((d) => d === "power" || d === "gas" || d === "water");
      if (summaryDomains.some((d) => d !== srcDomain)) {
        cleanSummary = truncate(bodyForCheck.replace(/@[a-zA-Z0-9_]+/g, "").replace(/\s+/g, " ").trim(), MAX_SUMMARY);
      }
    }

    // Faqat LLM categoryIds bo'sh qaytargan oxirgi holatda newBody domenlaridan foydalanamiz
    if (categoryMeta && mergedCategoryIds.length === 0 && sourceDomains.length > 0) {
      for (const dom of sourceDomains) {
        pushCat(categoryMeta.domainToId[dom]);
      }
    }

    const finalCategoryIds = stripGenericCategories(mergedCategoryIds).slice(0, 3);
    const categoryId = finalCategoryIds[0] ?? null;

    return {
      chatId: source.chatId,
      messageId: source.messageId,
      kind: kind as SignalKind,
      severity: resolvedSeverity,
      summary: cleanSummary,
      confidence,
      reason: typeof raw.reason === "string" ? truncate(raw.reason.trim(), 200) : undefined,
      categoryId,
      categoryIds: finalCategoryIds,
      senderTgId: source.senderTgId,
      senderName: source.senderName,
      sentAt: source.sentAt,
    };
  }
}
