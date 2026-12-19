/**
 * SIGNALLAR — AI topgan muammolar bilan ishlash.
 *
 * Oqim:
 *
 *   bot guruhdan o'qiydi  →  group_messages (navbat)
 *   job har 30 daqiqada   →  AI tahlili  →  group_signals
 *   odam panelda ko'radi  →  kategoriya tanlaydi  →  issues
 *
 * ⚠️ SIGNAL — MUAMMO EMAS va bu butun modulning asosiy qarori.
 * Xulosani AI chiqargan, ya'ni u xato bo'lishi mumkin: hazilni
 * shikoyat deb, shikoyatni hazil deb topishi mumkin. Muammolar
 * ro'yxati esa ma'muriyat ishonadigan RASMIY navbat — unga
 * tekshirilmagan taxminni qo'yish o'sha ishonchni buzardi. Shuning
 * uchun signal ALOHIDA turadi va `issues` ga faqat ODAM qarori bilan
 * o'tadi (`attach`).
 */

import { unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";

import { PrismaService } from "../../prisma/prisma.service";
import { probeTelegramMessageExists } from "../../common/telegram";
import {
  canTouchDistrict,
  isProvinceWide,
  signalScopeWhere,
  type ScopeContext,
} from "../../common/scope.util";
import { paginate, type Paginated } from "../../common/dto/pagination.dto";
import { IssuePriority, IssueSource, Prisma, SignalSeverity, SignalStatus } from "@prisma/client";
import { IssueNotifyService } from "../issues/issue-notify.service";
import { IssuesService } from "../issues/issues.service";
import { env } from "../../config/env.config";
import { SettingsService } from "../settings/settings.service";
import { extractUzbekPhone, formatTashkentTime } from "./signal-enrichment.util";
import {affected,domainOf,fold,hazardous,powerContext,reconcile,utilityMatch} from "./ai/andijon";
import {recordUtility,reportSelect,tally} from "./incident";
import { SignalAiService } from "./ai/signal-ai.service";
import {
  DUPLICATE_WINDOW_HOURS,
  MAX_RECENT_IN_PROMPT,
  MAX_RECENT_SUMMARY,
} from "./ai/signal-ai.constants";
import {
  detectNoise,
  fingerprint,
  isBroadcastOrPromo,
  isNoiseSignal,
  serviceFailure,
  topicKey,
} from "./ai/signal-noise.filter";
import { UPLOADS_DIR } from "../uploads/uploads.constants";
import { truncate } from "../../common/text.util";
import type { AttachSignalDto, DuplicateSignalDto, ApproveRerouteSignalDto, DismissSignalDto, ListSignalsQuery } from "./dto/signals.dto";

const MS_PER_HOUR = 3_600_000;

export interface AnalysisSummary {
  /** HAQIQATAN tahlil qilingan xabarlar soni. */
  analyzed: number;
  /** Yozilgan signallar soni. */
  signals: number;
  /** Ko'rilgan guruhlar soni. */
  groups: number;
  /** Tahlil qilinmay qolgan guruhlar (AI yiqildi) — keyin qayta ko'riladi. */
  failedGroups: number;
  /** Navbatda qolgan xabarlar. */
  pending: number;
  /**
   * SHOVQIN FILTRI TO'SGAN SIGNALLAR (`signal-noise.filter.ts`).
   *
   * ⚠️ PANELDA KO'RSATILADI va bu ATAYLAB: filtr jim ishlasa, u juda
   * qattiq bo'lib ketganini HECH KIM sezmasdi. Raqam o'sib ketsa —
   * ro'yxatni ko'rib, filtrni yumshatish kerak degan belgi.
   */
  filtered: number;
  /**
   * TAKROR DEB AVVALGI SIGNALGA QO'SHILGANLAR.
   *
   * ⚠️ "YO'QOTILDI" DEGANI EMAS: o'sha signalning `messageCount`
   * qamrovi oshadi, ya'ni shtab bitta masalani necha kishi
   * yozganini ko'radi.
   */
  merged: number;
  /** AI o'chirilgan yoki kalit yo'q. */
  skipped: boolean;
}

@Injectable()
export class SignalsService {
  private readonly logger = new Logger(SignalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: SignalAiService,
    private readonly settings: SettingsService,
    private readonly issues: IssuesService,
    private readonly notify: IssueNotifyService,
  ) {}

  // ═══════════════════════════════════════════════════════════════
  //  TAHLIL (job va panel chaqiradi)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Navbatdagi xabarlarni AI'ga berib, signallarni yozadi.
   *
   * ⚠️ XABARLAR GURUH BO'YICHA AJRATILADI (`signal-ai.service.ts`
   * izohi): ikki guruhning yozishmasi bitta so'rovga tushsa, model
   * ularni bir suhbat deb o'qib, xulosani aralashtirib yuborardi.
   */
  async runAnalysis(): Promise<AnalysisSummary> {
    const config = await this.settings.get();

    if (!config.aiEnabled || !this.ai.isEnabled()) {
      return {
        analyzed: 0,
        signals: 0,
        groups: 0,
        failedGroups: 0,
        pending: 0,
        filtered: 0,
        merged: 0,
        skipped: true,
      };
    }

    const pending = await this.prisma.groupMessage.findMany({
      where: {
        analyzedAt: null,
        text: { not: "" },
        OR: [{ sttStatus: null }, { sttStatus: "done" }],
      },
      orderBy: { sentAt: "asc" },
      take: config.aiMaxMessagesPerRun,
    });

    if (pending.length === 0) {
      return {
        analyzed: 0,
        signals: 0,
        groups: 0,
        failedGroups: 0,
        pending: 0,
        filtered: 0,
        merged: 0,
        skipped: false,
      };
    }

    /**
     * YO'NALISHLAR — AI SHULARDAN BIRINI TANLAYDI.
     *
     * ⚠️ BIR MARTA, AYLANISH BOSHIDA o'qiladi — har guruh uchun
     * emas. Ro'yxat bitta aylanish ichida o'zgarmaydi va 24 guruh
     * uchun 24 marta so'rash bekor ish bo'lardi.
     *
     * ⚠️ FAQAT FAOLLARI: o'chirilgan yo'nalish botda ham
     * ko'rsatilmaydi va unga yangi signal bog'lash "o'chirilgan
     * yo'nalishda 12 signal" degan ma'nosiz kesim berardi.
     *
     * ⚠️ BO'SH BO'LSA TAHLIL TO'XTAMAYDI: signallar yo'nalishsiz
     * yoziladi (`signal-ai.service.ts#AnalyzedSignal.categoryId`).
     * Yo'nalish sozlanmagani — AI'ni o'chirish uchun sabab emas.
     */
    const categories = await this.prisma.issueCategory.findMany({
      where: { isActive: true },
      orderBy: { sortOrder: "asc" },
      select: {
        id: true,
        name: true,
        description: true,
        // ⚠️ OTA NOMI HAM: yakka "Ichimlik suvi" kontekstsiz qoladi
        // (mobil AI dagi ayni sabab).
        parent: { select: { name: true } },
      },
    });

    const analyzableCategories = categories.map((category) => ({
      id: category.id,
      name: category.name,
      description: category.description,
      parentName: category.parent?.name ?? null,
    }));

    const byChat = new Map<string, typeof pending>();
    for (const message of pending) {
      const bucket = byChat.get(message.chatId);
      if (bucket) bucket.push(message);
      else byChat.set(message.chatId, [message]);
    }

    /**
     * OYNA ICHIDAGI OCHIQ SIGNALLAR — TAKRORNI TO'SISH UCHUN.
     *
     * ⚠️ IKKI ISHNI BAJARADI va shuning uchun BIR MARTA o'qiladi:
     *   1) modelga "ALLAQACHON QAYD ETILGAN" ro'yxati bo'lib boradi;
     *   2) kodda barmoq izi va mavzu bo'yicha to'siq quriladi.
     *
     * ⚠️ FAQAT `new`: e'tiborsiz qoldirilgan (`dismissed`) signal
     * "bu masala ko'rilgan" degani EMAS — operator uni XATO deb
     * yopgan bo'lishi mumkin va o'sha masala qayta yozilishi KERAK.
     * Biriktirilgani (`attached`) esa allaqachon muammoga aylangan,
     * ya'ni rasmiy navbatda — uni signal sifatida takrorlash bekor.
     * Hozircha `new` yetarli: aynan u to'lib ketyapti.
     *
     * ⚠️ BITTA SO'ROV, HAR GURUH UCHUN ALOHIDA EMAS: 726 guruh bor
     * va har biriga so'rov yuborish aylanishni sekinlashtirardi
     * (yo'nalishlar bilan ayni mulohaza).
     */
    const since = new Date(Date.now() - DUPLICATE_WINDOW_HOURS * MS_PER_HOUR);

    const recentSignals = await this.prisma.groupSignal.findMany({
      where: {
        chatId: { in: [...byChat.keys()] },
        status: SignalStatus.new,
        createdAt: { gte: since },
      },
      select: { id: true, chatId: true, summary: true, severity: true },
      orderBy: { createdAt: "desc" },
    });

    /**
     * GURUH → TO'SIQ HOLATI.
     *
     * ⚠️ HOLAT AYLANISH ICHIDA O'SIB BORADI: shu aylanishda yozilgan
     * signal ham keyingilari uchun to'siq bo'ladi. Aks holda bitta
     * javobdagi "svet o'chdi" va "svetta nima gaplar" ikkisi ham
     * yozilardi.
     */
    const guards = new Map<
      string,
      { prints: Map<string, string>; topics: Map<string, string>; recent: string[] }
    >();

    for (const chatId of byChat.keys()) {
      guards.set(chatId, { prints: new Map(), topics: new Map(), recent: [] });
    }

    for (const signal of recentSignals) {
      const guard = guards.get(signal.chatId);
      if (!guard) continue;

      guard.prints.set(fingerprint(signal.summary), signal.id);

      /**
       * ⚠️ `high` MAVZU TO'SIG'IGA QO'SHILMAYDI. Xavfsizlik yoki
       * sog'liq masalasi "ayni mavzu" deb yopilsa, bolalar
       * maydonchasi haqidagi ikkinchi shikoyat jimgina yo'qolardi.
       * Barmoq izi to'sig'i esa unga HAM tegishli — u faqat AYNAN
       * bir xil matnni tutadi.
       */
      if (signal.severity === SignalSeverity.high) continue;

      const topic = topicKey(signal.summary);
      if (topic && !guard.topics.has(topic)) guard.topics.set(topic, signal.id);
    }

    // Modelga beriladigan ro'yxat — eng yangi `MAX_RECENT_IN_PROMPT` ta.
    for (const signal of recentSignals) {
      const guard = guards.get(signal.chatId);
      if (!guard || guard.recent.length >= MAX_RECENT_IN_PROMPT) continue;

      // ⚠️ `truncate` — emojini yarmidan kesmaslik uchun: buzuq
      // satr promptga tushib, shlyuzni yiqitardi
      // (`common/text.util.ts`).
      guard.recent.push(truncate(signal.summary, MAX_RECENT_SUMMARY));
    }

    let created = 0;
    // ⚠️ HAQIQATAN TAHLIL QILINGANI SANALADI, OLINGANI EMAS. AI
    // yiqilsa xabar navbatda qoladi va uni "ko'rildi" deb sanash
    // panelda "4 ta xabar ko'rildi — gap topilmadi" degan YOLG'ON
    // xabarga aylanardi: aslida hech narsa ko'rilmagan edi.
    let analyzed = 0;
    let failedGroups = 0;
    let filtered = 0;
    let merged = 0;

    for (const [chatId, messages] of byChat) {
      const guard = guards.get(chatId) ?? {
        prints: new Map<string, string>(),
        topics: new Map<string, string>(),
        recent: [],
      };

      /**
       * BITTA GURUH — BIR AYLANISHDA BIR NECHTA SO'ROV.
       *
       * ⚠️ NIMA UCHUN HALQA, BITTA CHAQIRUV EMAS.
       * `MAX_MESSAGES_PER_CALL` — SO'ROVNING og'irligi haqidagi
       * chegara (shlyuz 60 xabarni uzib tashlardi), guruhning bir
       * aylanishda qancha ko'rilishi haqida EMAS. Ikkisi
       * aralashtirilganda guruhning quvvati sutkada
       * 15 × (24 × 60 / 30) = 720 xabarga qotib qolardi.
       *
       * ⚠️ O'LCHANGAN VA BU YETMAYDI: 726 guruhdan IKKITASI sutkada
       * 720 dan ko'p yozadi (843 va 729). Ular navbatda bir joyda
       * depsinib, `take: aiMaxMessagesPerRun` eng ESKIsini olgani
       * uchun o'sha qotgan xabarlar har aylanishda qayta tanlanib,
       * BOSHQA guruhlarning xabarini ham chetga surib qo'yardi —
       * ya'ni bitta faol guruh butun quvurni bo'g'ib qo'yishi
       * mumkin edi. Navbat esa o'smaydi deb o'ylangan, chunki
       * `sweep()` faqat TAHLIL QILINGANini o'chiradi.
       *
       * ⚠️ AVVAL BU KO'RINMAGAN, CHUNKI MA'LUMOT YO'QOLARDI:
       * 15 dan ortig'i "ko'rildi" deb muhrlanib, o'chib ketardi
       * (821 xabar — izoh `AnalysisResult.consumed` da). Nosozlik
       * tuzatilgandan keyin cheklov OCHILDI, shuning uchun
       * quvvat ham shu yerda oshiriladi.
       *
       * ⚠️ UMUMIY BUDJET O'RNIDA QOLADI: aylanish boshida
       * `aiMaxMessagesPerRun` ta xabar olinadi va halqa faqat SHU
       * ro'yxat ichida ishlaydi. Ya'ni 300 xabar → eng ko'pi 20
       * so'rov, sutkada 14 400 xabar quvvati (kelayotgani ~8 300).
       *
       * ⚠️ YON FOYDA: guruhning ikkinchi to'plami BIRINCHI
       * to'plamda yozilgan signallarni ko'radi (`guard.recent`
       * yangilanadi), ya'ni takror aynan shu yerda ham kamayadi.
       */
      const candidateMessages = [];
      const preFilteredNoiseIds: string[] = [];
      for (const message of messages) {
        if (
          isBroadcastOrPromo(message.text) ||
          (isNoiseSignal(message.text) &&
            !affected(message.text, message.replyToText).length &&
            !/^(bizda|bizlarda|menda) (ham|xam|yam)$/.test(fold(message.text)) &&
            !hazardous(message.text) &&
            (!message.replyToText || detectNoise(message.text) !== "aniq-narsa-yo'q"))
        ) {
          preFilteredNoiseIds.push(message.id);
        } else {
          candidateMessages.push(message);
        }
      }
      if (preFilteredNoiseIds.length > 0) {
        await this.prisma.groupMessage.updateMany({
          where: { id: { in: preFilteredNoiseIds } },
          data: { analyzedAt: new Date() },
        });
        analyzed += preFilteredNoiseIds.length;
        filtered += preFilteredNoiseIds.length;
      }
      if (candidateMessages.length === 0) continue;

      let offset = 0;

      while (offset < candidateMessages.length) {
        const result = await this.ai.analyze(
          candidateMessages.slice(offset),
          analyzableCategories,
          guard.recent,
        );

        // ⚠️ NOSOZLIKDA `analyzedAt` QO'YILMAYDI: qo'yilsa xabarlar
        // tahlilsiz qolib, keyingi aylanishda ham olinmasdi — ya'ni
        // jimgina yo'qolardi.
        //
        // ⚠️ `break`, `continue` EMAS: shlyuz yiqilgan bo'lsa
        // guruhning qolgan to'plamlari ham yiqilardi va har biri
        // 60 soniya kutardi. Qolgani keyingi aylanishda ko'riladi.
        if (!result) {
          this.logger.warn(`${chatId} tahlil qilinmadi — keyingi aylanishda qayta uriniladi`);
          failedGroups += 1;
          break;
        }

        /**
         * ⚠️ HALQA TO'XTASHI KAFOLATLANADI. `analyze()` bo'sh
         * ro'yxatga `null` qaytaradi, ya'ni `consumed` kamida bitta
         * bo'lishi KERAK — lekin bu boshqa faylning xatti-harakatiga
         * ishonish bo'lardi. Nol qaytsa halqa cheksiz aylanib,
         * shlyuzni so'rovga ko'mib tashlardi.
         */
        if (result.consumed.length === 0) {
          this.logger.warn(`${chatId}: bo'sh to'plam qaytdi — aylanish to'xtatildi`);
          break;
        }

        offset += result.consumed.length;
        analyzed += result.consumed.length;

        const unsaved = new Set<string>();
        const sourceByMsgId = new Map(candidateMessages.map((m) => [m.messageId, m]));
        const categoryName=(id:string|null)=>categories.find(c=>c.id===id)?.name??"";
        // Adjacent messages may straddle two analysis batches.
        const powerMessages=result.consumed.filter(m=>m.senderTgId&&powerContext(m.text));
        const context=powerMessages.length?await this.prisma.groupMessage.findMany({
          where:{chatId,OR:powerMessages.map(m=>({senderTgId:m.senderTgId,
            sentAt:{gte:new Date(+m.sentAt-180000),lte:new Date(+m.sentAt+180000)}}))},
          select:{senderTgId:true,sentAt:true,text:true,chatId:true}
        }):result.consumed;
        for (const signal of reconcile(result.consumed,result.signals,analyzableCategories,context)) {
          /**
           * ── 1. SHOVQIN FILTRI ────────────────────────────────────
           *
           * ⚠️ MODEL JAVOBIDAN KEYIN, LEKIN BAZADAN OLDIN. Nega
           * umuman kerak — `signal-noise.filter.ts` izohiga qara:
           * promptdagi taqiqlar bir kun sinalib, ishlamagani
           * O'LCHANGAN.
           *
           * ⚠️ TO'SILGAN SIGNAL BAZAGA YOZILMAYDI — SOZLAMA QARORI
           * (2026-11-25). Qisqa vaqt `status: dismissed` bo'lib
           * yozilgan edi (`schema.prisma` dagi "AI xatosini ko'rish
           * kerak" doktrinasiga qarab), lekin bu kuniga ~1000
           * yozuv bergan va saqlanishi KERAK EMAS deb hal qilindi.
           *
           * ⚠️ NIMA YO'QOTILGANI OCHIQ AYTILADI: "filtr aynan NIMANI
           * qirqdi" degan savolga endi javob yo'q. Bu bo'sh gap
           * emas — audit izi qo'shilgan kuni u filtrning 4 ta
           * bo'shligini ko'rsatdi (telefon/javobsizlik shikoyatlari,
           * "су", "совет", "очередь") va 41 ta noto'g'ri yopilgan
           * signal topildi. Kelgusida chegarani sozlash kerak
           * bo'lsa, filtrni VAQTINCHA yana yozishga o'tkazib,
           * bir-ikki kunlik kesim olish to'g'ri yo'l bo'ladi.
           *
           * ⚠️ SANOQCHI O'RNIDA QOLADI: `filtered` aylanish logida
           * va panelda ko'rinadi ("40 shovqin to'sildi"). Ya'ni
           * filtr QANCHA qirqayotgani kuzatiladi, faqat NIMA
           * qirqayotgani ko'rinmaydi. Sanoqchi ham olib tashlansa,
           * filtr butunlay ko'rinmas bo'lib qolardi — va juda
           * qattiq bo'lib ketganini hech kim sezmasdi.
           *
           * ⚠️ `logger.debug` ATAYLAB ISHLATILMAYDI: production
           * log darajasida u UMUMAN chiqmaydi (tekshirilgan —
           * jurnalda 0 marta), ya'ni "logga yozdim" degan yolg'on
           * tasalli bo'lardi.
           */
          const noise = detectNoise(signal.summary);
          const source=sourceByMsgId.get(signal.messageId);
          const raw=source?.text??signal.summary;
          if (isBroadcastOrPromo(raw) || isBroadcastOrPromo(signal.summary)) {
            filtered += 1;
            continue;
          }
          const domainFor=(cat:string|null)=>utilityMatch(categoryName(cat),raw,signal.summary,source?.replyToText);
          if (noise && !domainFor(signal.categoryId) && !hazardous(raw) && !serviceFailure(raw)) {
            filtered += 1;
            continue;
          }

          /**
           * ── 2. AYNI MATN TAKRORI ─────────────────────────────────
           *
           * ⚠️ JIDDIYLIKDAN QAT'I NAZAR: aynan bir xil matn — bu
           * uzatilgan yoki qayta yuborilgan xabar, yangi xabar emas.
           */
          const print = fingerprint(signal.summary);
          const printOwner = guard.prints.get(print);

          /**
           * ── 3. AYNI MAVZU ────────────────────────────────────────
           *
           * ⚠️ `high` OZOD — `guards` qurilishidagi ayni sabab:
           * xavfsizlik masalasini "takror" deb yopib bo'lmaydi.
           */
          const topic = topicKey(signal.summary);
          const topicOwner =
            signal.severity === SignalSeverity.high || !topic ? undefined : guard.topics.get(topic);

          // A topic alone cannot identify two independent complaints in the same group.
          const owner = signal.categoryIds.length > 1 || unsaved.size > 0 || domainFor(signal.categoryId) ||
            hazardous(raw) || domainOf(categoryName(signal.categoryId)) && signal.severity==="high" ? undefined : printOwner;

          if (owner) {
            /**
             * ⚠️ TASHLANMAYDI, AVVALGISIGA QO'SHILADI. `messageCount`
             * — "AI nechta xabarni ko'rib shu xulosaga kelgan" degan
             * QAMROV ustuni va takror aynan shunga qo'shiladi: shtab
             * bitta masalani NECHA KISHI yozganini ko'radi. Ya'ni
             * raqam "ko'rilgan xabar" emas, "masalaning og'irligi"
             * bo'lib ishlaydi.
             *
             * ⚠️ XATO YUTILADI: signal o'chirilgan bo'lishi mumkin
             * (operator shu orada yopdi). Qamrov yangilanmasligi —
             * tahlilni to'xtatish uchun sabab emas.
             */
            merged += 1;
            await this.prisma.groupSignal
              .update({
                where: { id: owner },
                data: { messageCount: { increment: 1 } },
              })
              .catch(() => undefined);
            continue;
          }

          try {
            const sourceMsg = sourceByMsgId.get(signal.messageId);
            const enriched = await this.buildAuthorThreadAndProfile({
              chatId: signal.chatId,
              messageId: signal.messageId,
              senderTgId: sourceMsg?.senderTgId ?? signal.senderTgId,
              senderName: sourceMsg?.senderName ?? signal.senderName,
              senderUsername: sourceMsg?.senderUsername ?? null,
              text: sourceMsg?.text ?? signal.summary,
              replyToText: sourceMsg?.replyToText ?? null,
              sentAt: sourceMsg?.sentAt ?? signal.sentAt,
            });
            const groupKey = signal.chatId + ":" + signal.messageId;
            const targetCategoryIds: Array<string | null> =
              signal.categoryIds && signal.categoryIds.length > 0
                ? signal.categoryIds
                : [signal.categoryId ?? null];
            const existingRows = await this.prisma.groupSignal.findMany({
              where: { groupKey },
              select: { categoryId: true },
            });
            const existingCatSet = new Set(existingRows.map((r) => r.categoryId ?? "__null__"));
            let primaryRow: { id: string } | null = null;
            for (let catIdx = 0; catIdx < targetCategoryIds.length; catIdx++) {
              const catId = targetCategoryIds[catIdx];
              const catKey = catId ?? "__null__";
              if (existingCatSet.has(catKey)) continue;
              const data: Prisma.GroupSignalUncheckedCreateInput = {
                  chatId: signal.chatId,
                  messageId: signal.messageId,
                  groupKey,
                  isDuplicate: existingRows.length > 0 || !!primaryRow,
                  kind: signal.kind,
                  severity: signal.severity,
                  summary: signal.summary,
                  categoryId: catId,
                  senderTgId: signal.senderTgId,
                  senderName: signal.senderName,
                  senderUsername: enriched.senderUsername,
                  senderPhone: enriched.senderPhone,
                  originalText: enriched.originalText,
                  audioPath: sourceMsg?.mediaPath ?? null,
                  audioDuration: sourceMsg?.mediaDuration ?? null,
                  sentAt: signal.sentAt,
                  messageCount: 1,
                  model: result.model,
              };
              const domain=domainFor(catId);
              const createdRow=domain?await recordUtility(this.prisma,domain,categoryName(catId),data,raw):
                {...await this.prisma.groupSignal.create({data,select:{id:true}}),created:true,alert:null};
              if(!createdRow.created){
                merged++;
                if(createdRow.alert){
                  const item=createdRow.alert;
                  void this.notify.notifyAdminsApproval({kind:"recheck",districtId:item.mahalla?.districtId,
                    issueId:item.id,requesterUserId:"",directionName:categoryName(catId),itemLabel:item.publicNo,reason:raw}).catch(()=>undefined);
                }
                continue;
              }
              existingCatSet.add(catKey);
              if (!primaryRow) primaryRow = createdRow;
              created += 1;

              // Electricity outage signals (utilityKind === "power") become formal Issues immediately
              // so Elektr executors receive them right away without waiting for manual conversion.
              if (domain === "power") {
                await this.autoAttachPowerSignal(createdRow.id).catch((err) => {
                  this.logger.warn(
                    `Avto-biriktirish bajarilmadi (signal=${createdRow.id}): ${(err as Error).message}`,
                  );
                });
              }
            }
            const row = primaryRow;
            if (!row) continue;

            // ⚠️ YANGI SIGNAL O'ZI HAM TO'SIQQA AYLANADI — shu
            // aylanishning qolgan qismi uchun (izoh `guards` da).
            guard.prints.set(print, row.id);
            if (topic && signal.severity !== SignalSeverity.high) {
              if (!guard.topics.has(topic)) guard.topics.set(topic, row.id);
            }

            /**
             * ⚠️ MODELGA BERILADIGAN RO'YXAT HAM YANGILANADI:
             * guruhning KEYINGI to'plami shu signalni "allaqachon
             * qayd etilgan" deb ko'radi. Busiz 100 xabarlik guruh
             * bitta aylanishda 7 ta so'rovga bo'linib, har biri
             * o'zidan oldingisini ko'rmay, ayni masalani qayta-qayta
             * qaytarardi — ya'ni nosozlik tuzatishi shovqinni
             * ko'paytirib yuborardi.
             *
             * ⚠️ RO'YXAT BOSHIGA QO'YILADI va chegara saqlanadi:
             * eng yangi signal eng muhimi (izoh
             * `MAX_RECENT_IN_PROMPT` da).
             */
            guard.recent.unshift(truncate(signal.summary, MAX_RECENT_SUMMARY));
            if (guard.recent.length > MAX_RECENT_IN_PROMPT) guard.recent.pop();
          } catch (error) {
            // ⚠️ BITTA SIGNAL YOZILMASA QOLGANLARI YOZILADI: aks holda
            // bitta yaroqsiz yozuv butun guruhning tahlilini
            // yo'qotardi.
            unsaved.add(signal.messageId);
            this.logger.warn(`Signal yozilmadi: ${(error as Error).message}`);
          }
        }

        /**
         * MODELGA BERILGAN xabarlar ko'rib chiqildi.
         *
         * ⚠️ `result.consumed`, `messages` EMAS — VA BU NOSOZLIK
         * TUZATISHI. `analyze()` so'rovni yengil saqlash uchun
         * birinchi `MAX_MESSAGES_PER_CALL` tasini oladi, bu yer esa
         * guruhning BARCHA navbatdagi xabarini "ko'rildi" deb
         * belgilardi — ya'ni ortig'i modelga ko'rsatilmay, keyingi
         * aylanishda ham olinmay, `sweep()` da o'chib ketardi.
         * O'LCHANGAN: 821 xabar shunday yo'qolgan (izoh
         * `signal-ai.service.ts#AnalysisResult.consumed` da).
         */
        await this.prisma.groupMessage.updateMany({
          where: {
            id: {
              in: result.consumed
                .filter((message) => !unsaved.has(message.messageId))
                .map((message) => message.id),
            },
          },
          data: { analyzedAt: new Date() },
        });
      }
    }

    if (analyzed > 0) {
      // ⚠️ TO'SILGANLAR HAM AYTILADI: "12 signal" bilan "12 signal,
      // 40 shovqin to'sildi" — BOSHQA xabar. Ikkinchisi filtr
      // ishlayotganini va qancha ishlayotganini ko'rsatadi; raqam
      // g'ayritabiiy o'sib ketsa, filtrni ko'rib chiqish kerak.
      this.logger.log(
        `${byChat.size} guruh, ${analyzed} xabar tahlil qilindi — ` +
          `${created} signal (${filtered} shovqin to'sildi, ${merged} takror qo'shildi)`,
      );
    }

    return {
      analyzed,
      signals: created,
      groups: byChat.size,
      failedGroups,
      pending: pending.length - analyzed,
      filtered,
      merged,
      skipped: false,
    };
  }

  /**
   * Tahlil qilingan eski xabarlarni o'chiradi.
   *
   * ⚠️ FAQAT `analyzedAt` QO'YILGANLARI: tahlil qilinmagan xabar
   * navbatda turibdi va uni o'chirish signalni YO'QOTISH bo'lardi.
   *
   * ⚠️ NIMA UCHUN UMUMAN O'CHIRILADI: bu aholining yozishmasi va
   * `group_messages` — NAVBAT, arxiv emas. Signal esa qoladi, chunki
   * unga kerakli hamma narsa (matn, muallif, vaqt) KO'CHIRIB
   * OLINGAN.
   */
  async sweep(): Promise<{ deleted: number }> {
    const config = await this.settings.get();
    const cutoff = new Date(Date.now() - config.messageRetentionHours * MS_PER_HOUR);

    // Clean up temporary voice audio files that were NOT promoted to any GroupSignal or UnrestAlert
    const staleVoiceRows = await this.prisma.groupMessage.findMany({
      where: {
        analyzedAt: { not: null, lt: cutoff },
        mediaPath: { not: null },
      },
      select: { mediaPath: true },
      take: 500,
    });
    const candidateAudioPaths = Array.from(
      new Set(staleVoiceRows.map((r) => r.mediaPath).filter((p): p is string => Boolean(p))),
    );
    if (candidateAudioPaths.length > 0) {
      const referencedSignals = await this.prisma.groupSignal.findMany({
        where: { audioPath: { in: candidateAudioPaths } },
        select: { audioPath: true },
      });
      const keepSet = new Set(referencedSignals.map((r) => r.audioPath).filter(Boolean));
      for (const relPath of candidateAudioPaths) {
        if (keepSet.has(relPath)) continue;
        const name = basename(relPath);
        if (name.startsWith("voice-") && name.endsWith(".ogg")) {
          await unlink(join(UPLOADS_DIR, name)).catch(() => undefined);
        }
      }
    }

    const { count } = await this.prisma.groupMessage.deleteMany({
      where: { analyzedAt: { not: null, lt: cutoff } },
    });

    if (count > 0) this.logger.log(`${count} ta eski xabar o'chirildi`);

    return { deleted: count };
  }

  // ═══════════════════════════════════════════════════════════════
  //  PANEL
  // ═══════════════════════════════════════════════════════════════

  private buildFilterWhere(
    scope: ScopeContext,
    query: Partial<ListSignalsQuery> = {},
    options: { includeStatus: boolean },
  ): Prisma.GroupSignalWhereInput {
    const and: Prisma.GroupSignalWhereInput[] = [];
    if (scope.viewCategoryId) and.push({ categoryId: scope.viewCategoryId });
    const scopeClause = signalScopeWhere(scope, {
      includeUnassigned: isProvinceWide(scope),
    }) as Prisma.GroupSignalWhereInput;
    if (Object.keys(scopeClause).length > 0) {
      and.push(scopeClause);
    }

    if (options.includeStatus && query.status !== "all") {
      and.push({ status: (query.status as SignalStatus | undefined) ?? SignalStatus.new });
    }
    if (query.kind) and.push({ kind: query.kind });
    if (query.severity) and.push({ severity: query.severity });

    const chatId = query.chatId || query.groupId;
    if (chatId) and.push({ chatId });
    if (query.categoryId) and.push({ categoryId: query.categoryId });

    if (query.mahallaId) {
      and.push({ group: { mahallaId: query.mahallaId } });
    } else if (query.districtId) {
      and.push({ group: { mahalla: { districtId: query.districtId } } });
    }

    if (query.from) {
      const fromDate = new Date(query.from);
      if (!Number.isNaN(fromDate.getTime())) {
        and.push({ createdAt: { gte: fromDate } });
      }
    }
    if (query.to) {
      const rawTo = /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? `${query.to}T23:59:59.999Z` : query.to;
      const toDate = new Date(rawTo);
      if (!Number.isNaN(toDate.getTime())) {
        and.push({ createdAt: { lte: toDate } });
      }
    }

    const q = query.search?.trim();
    if (q) {
      and.push({
        OR: [
          { summary: { contains: q, mode: "insensitive" } },
          { originalText: { contains: q, mode: "insensitive" } },
          { reports: { some: { text: { contains: q, mode: "insensitive" } } } },
          { senderName: { contains: q, mode: "insensitive" } },
        ],
      });
    }

    return and.length > 0 ? { AND: and } : {};
  }

  private async getViewerAssignedCategoryIds(userId: string): Promise<Set<string>> {
    const rules = await this.prisma.districtAssignee.findMany({
      where: { userId },
      select: { categoryId: true },
    });
    return new Set(rules.map((r) => r.categoryId));
  }

  async reports(id:string,scope:ScopeContext) {
    const signal=await this.prisma.groupSignal.findFirst({where:{id,...this.buildFilterWhere(scope,{}, {includeStatus:false})},
      select:{reports:{select:{id:true,sentAt:true,text:true},orderBy:{sentAt:"asc"}}}});
    if(!signal)throw new NotFoundException("Signal topilmadi");
    return signal.reports;
  }

  async list(scope: ScopeContext, query: ListSignalsQuery): Promise<Paginated<unknown>> {
    const where = this.buildFilterWhere(scope, query, { includeStatus: true });

    const [signals, total] = await Promise.all([
      this.prisma.groupSignal.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: query.skip,
        take: query.limit,
        include: {
          group: {
            select: {
              chatId: true,
              title: true,
              username: true,
              mahalla: {
                select: { id: true, name: true, district: { select: { id: true, name: true } } },
              },
            },
          },
          category: {
            select: { id: true, name: true, color: true, parent: { select: { name: true } } },
          },
          reports:{select:reportSelect,orderBy:{sentAt:"asc"}},
          suggestedCategory: {
            select: { id: true, name: true, color: true, icon: true },
          },
          attachedUser: { select: { id: true, firstName: true, lastName: true } },
          dismissedUser: { select: { id: true, firstName: true, lastName: true } },
          dismissRequestedUser: { select: { id: true, firstName: true, lastName: true } },
          dismissReviewedUser: { select: { id: true, firstName: true, lastName: true } },
          issue: { select: { id: true, publicNo: true, status: true, categoryId: true } },
        },
      }),
      this.prisma.groupSignal.count({ where }),
    ]);

    const groupKeys = Array.from(
      new Set(signals.map((s) => s.groupKey).filter((k): k is string => Boolean(k))),
    );
    const siblingsByKey = new Map<
      string,
      Array<{
        id: string;
        status: SignalStatus;
        isDuplicate: boolean;
        categoryId: string | null;
        categoryName: string | null;
        issue: { id: string; publicNo: string; status: string; groupReplySentAt: Date | null } | null;
      }>
    >();
    if (!scope.viewCategoryId && groupKeys.length > 0) {
      const sibRows = await this.prisma.groupSignal.findMany({
        where: {
          groupKey: { in: groupKeys },
          OR: [{ status: { not: SignalStatus.dismissed } }, { issueId: { not: null } }],
        },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          groupKey: true,
          status: true,
          isDuplicate: true,
          categoryId: true,
          category: { select: { name: true } },
          issue: { select: { id: true, publicNo: true, status: true, groupReplySentAt: true } },
        },
      });
      for (const r of sibRows) {
        if (!r.groupKey) continue;
        const arr = siblingsByKey.get(r.groupKey) ?? [];
        arr.push({
          id: r.id,
          status: r.status,
          isDuplicate: r.isDuplicate,
          categoryId: r.categoryId,
          categoryName: r.category?.name ?? null,
          issue: r.issue,
        });
        siblingsByKey.set(r.groupKey, arr);
      }
    }

    const items = signals.map((signal) => {
      const rawSiblings = signal.groupKey
        ? (siblingsByKey.get(signal.groupKey) ?? []).filter((x) => x.id !== signal.id)
        : [];
      // Hide redundant same-category rows without an issue from Birgalikda chips.
      const seenSiblingCats = new Set<string>();
      const siblings = rawSiblings.filter((x) => {
        if (x.categoryId && x.categoryId === signal.categoryId && !x.issue) return false;
        const dedupKey = x.issue ? `issue:${x.issue.id}` : `cat:${x.categoryId ?? x.id}`;
        if (seenSiblingCats.has(dedupKey)) return false;
        seenSiblingCats.add(dedupKey);
        return true;
      });
      return {
      groupKey: signal.groupKey ?? null,
      isDuplicate: signal.isDuplicate,
      siblings,
      id: signal.id,
      kind: signal.kind,
      severity: signal.severity,
      summary: signal.summary,
      status: signal.status,
      category: signal.category
        ? {
            id: signal.category.id,
            name: signal.category.name,
            parentName: signal.category.parent?.name ?? null,
            color: signal.category.color,
          }
        : null,
      senderTgId: signal.senderTgId,
      senderName: signal.senderName,
      senderUsername: signal.senderUsername,
      senderPhone: signal.senderPhone,
      originalText: signal.originalText,
      audioPath: signal.audioPath ?? null,
      audioDuration: signal.audioDuration ?? null,
      sentAt: signal.sentAt,
      messageCount: signal.messageCount,
      mass:tally(signal.reports),
      model: signal.model,
      createdAt: signal.createdAt,
      group: {
        chatId: signal.group.chatId,
        title: signal.group.title,
        username: signal.group.username,
        isPrivate: !signal.group.username,
        mahalla: signal.group.mahalla,
      },
      messageLink: this.buildMessageLink(signal.group, signal.messageId),
      issue: scope.viewCategoryId && signal.issue?.categoryId !== scope.viewCategoryId ? null : signal.issue,
      attachedBy: signal.attachedUser,
      attachedAt: signal.attachedAt,
      dismissedBy: signal.dismissedUser,
      dismissedAt: signal.dismissedAt,
      dismissedReason: signal.dismissedReason ?? signal.dismissReason,
      dismissReason: signal.dismissReason ?? signal.dismissedReason,
      dismissRequestedBy: signal.dismissRequestedUser,
      dismissRequestedAt: signal.dismissRequestedAt,
      dismissReviewedBy: signal.dismissReviewedUser,
      dismissReviewedAt: signal.dismissReviewedAt,
      dismissReviewNote: signal.dismissReviewNote,
      suggestedCategoryId: signal.suggestedCategoryId,
      suggestedCategory: signal.suggestedCategory
        ? {
            id: signal.suggestedCategory.id,
            name: signal.suggestedCategory.name,
            nameUz: signal.suggestedCategory.name,
            color: signal.suggestedCategory.color,
            icon: signal.suggestedCategory.icon,
          }
        : null,
      };
    });

    return paginate(items, total, query);
  }

  async getStats(scope: ScopeContext, query: Partial<ListSignalsQuery> = {}) {
    const baseWhere = this.buildFilterWhere(scope, query, { includeStatus: false });

    const [rows, highSeverity] = await Promise.all([
      this.prisma.groupSignal.groupBy({
        by: ["status"],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.groupSignal.count({
        where: {
          AND: [baseWhere, { status: SignalStatus.new, severity: SignalSeverity.high }],
        },
      }),
    ]);

    const counts: Record<string, number> = {
      new: 0,
      attached: 0,
      dismissed: 0,
      dismiss_pending: 0,
    };
    for (const row of rows) counts[row.status] = row._count._all;

    return {
      newCount: counts.new,
      highSeverity,
      attached: counts.attached,
      dismissPending: counts.dismiss_pending,
      dismissed: counts.dismissed,
      new: counts.new,
      dismiss_pending: counts.dismiss_pending,
      highNew: highSeverity,
    };
  }

  async getCounts(scope: ScopeContext, query: Partial<ListSignalsQuery> = {}) {
    return this.getStats(scope, query);
  }

  async attach(id: string, dto: AttachSignalDto, scope: ScopeContext) {
    const signal = await this.prisma.groupSignal.findUnique({
      where: { id },
      include: {
        group: {
          select: {
            chatId: true,
            title: true,
            username: true,
            mahallaId: true,
            mahalla: { select: { districtId: true } },
          },
        },
      },
    });
    if (!signal) throw new NotFoundException("Signal topilmadi");

    if (!canTouchDistrict(scope, signal.group.mahalla?.districtId ?? null)) {
      throw new ForbiddenException("Bu signal sizning qamrovingizda emas");
    }

    const requested = dto.categoryIds ?? [dto.categoryId ?? signal.categoryId];
    let effectiveCategoryId = requested[0];
    if (dto.categoryIds && dto.categoryId) throw new BadRequestException("Faqat bitta ro‘yxat yuboring");
    if (requested.length > 1 && !["operator", "admin", "owner"].includes(scope.role)) {
      throw new ForbiddenException("Bir nechta yo‘nalishni faqat operator tanlaydi");
    }
    if (scope.role === "viewer") {
      const allowed = await this.getViewerAssignedCategoryIds(scope.userId);
      if (!signal.categoryId || !allowed.has(signal.categoryId)) {
        throw new ForbiddenException(
          "Siz faqat o'z yo'nalishingizdagi signallarni murojaatga aylantira olasiz",
        );
      }
      if (effectiveCategoryId !== signal.categoryId) {
        throw new ForbiddenException("Yo'nalishni faqat tuman operatori o'zgartira oladi");
      }
      effectiveCategoryId = signal.categoryId;
    }

    if (!effectiveCategoryId) {
      throw new BadRequestException("Yo'nalish tanlanishi shart");
    }

    if (signal.status === SignalStatus.attached) {
      throw new ConflictException("Bu signal allaqachon muammoga biriktirilgan");
    }

    if (signal.messageId && !(signal.utilityKind && signal.messageCount>1)) {
      const existence = await probeTelegramMessageExists(signal.chatId, signal.messageId);
      if (existence.status === "deleted") {
        await Promise.all([
          this.prisma.groupSignal.deleteMany({
            where: { id: signal.id, issueId: null,updatedAt:signal.updatedAt },
          }),
          this.prisma.groupMessage.deleteMany({
            where: { chatId: signal.chatId, messageId: signal.messageId },
          }),
        ]);
        this.logger.log(
          `Biriktirishdan oldin o'chirilgan signal olib tashlandi: ${signal.id} (${signal.chatId}/${signal.messageId})`,
        );
        throw new BadRequestException(
          "Bu xabar Telegram guruhidan o'chirilgan — signal avtomatik olib tashlandi",
        );
      }
    }

    const link = this.buildMessageLink(signal.group, signal.messageId);

    let matchedCitizenId: string | null = null;
    if (signal.senderTgId) {
      const citizen = await this.prisma.citizen.findUnique({
        where: { telegramId: signal.senderTgId },
        select: { id: true },
      });
      matchedCitizenId = citizen?.id ?? null;
    }

    const ids = Array.from(new Set(requested as string[]));
    const groupKey = signal.groupKey || signal.chatId + ":" + (signal.messageId ?? signal.id);
    const issues = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM group_signals WHERE group_key = ${groupKey} OR id = ${signal.id} ORDER BY id FOR UPDATE`;
      const related = await tx.groupSignal.findMany({
        where: { OR: [{ groupKey }, { id }] },
        select: { id: true, categoryId: true, status: true, issueId: true, chatId: true },
      });
      const source = related.find((r) => r.id === id);
      if (!source || source.status !== "new" || source.categoryId !== signal.categoryId || source.issueId) {
        throw new ConflictException("Signal o‘zgargan. Sahifani yangilang");
      }
      // Dismissed siblings without a linked issue are closed and must not block attaching an active signal.
      const others = related.filter(
        (r) => r.id !== id && !(r.status === SignalStatus.dismissed && !r.issueId),
      );
      const primary =
        signal.categoryId && ids.includes(signal.categoryId)
          ? signal.categoryId
          : ids.find((c) => !others.some((r) => r.categoryId === c));
      if (!primary)
        throw new ConflictException("Bu yo‘nalishlar uchun alohida signal bor. O‘sha signalni oching");
      const districtId = signal.group.mahalla?.districtId;
      const rules =
        ids.length > 1 && districtId
          ? await tx.districtAssignee.findMany({
              where: {
                districtId,
                categoryId: { in: ids },
                isActive: true,
                user: { districtId, isActive: true, isArchived: false, scopeKind: "district" },
              },
              select: { categoryId: true, userId: true },
            })
          : [];
      if (ids.length > 1 && ids.some((c) => !rules.some((r) => r.categoryId === c))) {
        throw new BadRequestException("Tanlangan yo‘nalishlardan birida ushbu hudud uchun faol mas’ul yo‘q");
      }
      const result = [];
      const duplicateIdsToAbsorb: string[] = [];
      for (const categoryId of [primary, ...ids.filter((c) => c !== primary)]) {
        const sameCatSiblings = others.filter((r) => r.categoryId === categoryId);
        const blockingSibling = sameCatSiblings.find(
          (r) => r.status !== SignalStatus.new || r.issueId || r.chatId !== signal.chatId,
        );
        if (blockingSibling) {
          throw new ConflictException("Yo‘nalish allaqachon ko‘rib chiqilgan. Ro‘yxatni yangilang");
        }
        let targetId = id;
        if (categoryId === primary) {
          for (const dup of sameCatSiblings) {
            duplicateIdsToAbsorb.push(dup.id);
          }
        } else if (sameCatSiblings.length > 0) {
          targetId = sameCatSiblings[0].id;
          for (const dup of sameCatSiblings.slice(1)) {
            duplicateIdsToAbsorb.push(dup.id);
          }
        } else {
          const copy = await tx.groupSignal.create({
            data: {
              chatId: signal.chatId,
              messageId: signal.messageId,
              groupKey,
              isDuplicate: true,
              kind: signal.kind,
              severity: signal.severity,
              summary: signal.summary,
              originalText: signal.originalText,
              audioPath: signal.audioPath,
              audioDuration: signal.audioDuration,
              categoryId,
              status: SignalStatus.new,
              senderTgId: signal.senderTgId,
              senderName: signal.senderName,
              senderUsername: signal.senderUsername,
              senderPhone: signal.senderPhone,
              sentAt: signal.sentAt,
              messageCount: signal.messageCount,
              model: signal.model,
            },
            select: { id: true, status: true, groupKey: true, categoryId: true },
          });
          targetId = copy.id;
        }
        const created = await this.issues.createFromSignal(tx, {
          categoryId,
          mahallaId: signal.group.mahallaId,
          citizenId: matchedCitizenId,
          title: dto.title?.trim() || this.deriveTitle(signal.summary),
          body: signal.summary,
          priority: dto.priority,
          authorId: scope.userId,
          occurredAt: signal.sentAt ?? signal.createdAt,
          signalGroupKey: groupKey,
          sourceMeta: {
            signalId: targetId,
            kind: signal.kind,
            severity: signal.severity,
            groupTitle: signal.group.title,
            groupChatId: signal.group.chatId,
            groupUsername: signal.group.username,
            isPrivateGroup: !signal.group.username,
            messageId: signal.messageId,
            senderTgId: signal.senderTgId,
            senderName: signal.senderName,
            senderUsername: signal.senderUsername,
            senderPhone: signal.senderPhone,
            originalText: signal.originalText ?? signal.summary,
            ...(signal.audioPath
              ? { audioPath: signal.audioPath, audioDuration: signal.audioDuration ?? null }
              : {}),
            sentAt: signal.sentAt?.toISOString() ?? null,
            messageLink: link,
            model: signal.model,
          },
        });

        const { count } = await tx.groupSignal.updateMany({
          where: { id: targetId, status: SignalStatus.new, issueId: null },
          data: {
            status: SignalStatus.attached,
            ...(targetId===signal.id && categoryId!==signal.categoryId ? {utilityKind:null}:{}),
            categoryId,
            groupKey: groupKey,
            issueId: created.id,
            attachedBy: scope.userId,
            attachedAt: new Date(),
            dismissedBy: null,
            dismissedAt: null,
            dismissedReason: null,
            dismissReason: null,
            dismissRequestedBy: null,
            dismissRequestedAt: null,
          },
        });

        if (count !== 1) {
          throw new ConflictException("Bu signal allaqachon muammoga biriktirilgan");
        }

        if (
          ids.length > 1 &&
          !rules.some((r) => r.categoryId === categoryId && r.userId === created.assigneeId)
        )
          throw new BadRequestException("Ijrochi hududga mos kelmadi");
        result.push({ ...created, signalId: targetId });
      }
      if (duplicateIdsToAbsorb.length > 0) {
        const now = new Date();
        const mergeNote = "Takroriy signal asosiy murojaat bilan birlashtirildi";
        await tx.groupSignal.updateMany({
          where: {
            id: { in: duplicateIdsToAbsorb },
            status: SignalStatus.new,
            issueId: null,
          },
          data: {
            status: SignalStatus.dismissed,
            dismissedBy: scope.userId,
            dismissedAt: now,
            dismissedReason: mergeNote,
            dismissReason: mergeNote,
            dismissReviewedBy: scope.userId,
            dismissReviewedAt: now,
            dismissReviewNote: null,
            suggestedCategoryId: null,
          },
        });
      }
      return result;
    });
    for (const issue of issues) {
      this.logger.log(
        "[AUDIT] signal.attached " + issue.signalId + " issue=" + issue.id + " actor=" + scope.userId,
      );
      void this.notify.clearApprovalBotMessages("signal", issue.signalId).catch(() => undefined);
      if (issue.assigneeId && issue.assigneeId !== scope.userId) {
        void this.notify.notifyStaffAssigned(issue.id, scope.userId).catch(() => undefined);
      }
    }
    void this.notify.clearApprovalBotMessages("signal", id).catch(() => undefined);
    return {
      signalId: id,
      issueId: issues[0].id,
      publicNo: issues[0].publicNo,
      issues: issues.map(({ id, publicNo }) => ({ issueId: id, publicNo })),
    };
  }

  /**
   * Automatically converts a newly detected electricity outage signal (`utilityKind === "power"`)
   * into a formal `Issue` and assigns it via the district Elektr rule.
   * Deduplication is already guaranteed upstream by `recordUtility` (1h window + active open issue lock).
   */
  async autoAttachPowerSignal(
    signalId: string,
  ): Promise<{ issueId: string; publicNo: string; assigneeId: string | null } | null> {
    const signal = await this.prisma.groupSignal.findUnique({
      where: { id: signalId },
      include: {
        group: {
          select: {
            chatId: true,
            title: true,
            username: true,
            mahallaId: true,
            mahalla: { select: { districtId: true } },
          },
        },
      },
    });
    if (
      !signal ||
      signal.status !== SignalStatus.new ||
      signal.issueId ||
      signal.utilityKind !== "power" ||
      !signal.categoryId ||
      !signal.group.mahallaId
    ) {
      return null;
    }

    const link = this.buildMessageLink(signal.group, signal.messageId);
    let matchedCitizenId: string | null = null;
    if (signal.senderTgId) {
      const citizen = await this.prisma.citizen.findUnique({
        where: { telegramId: signal.senderTgId },
        select: { id: true },
      });
      matchedCitizenId = citizen?.id ?? null;
    }

    const groupKey = signal.groupKey || signal.chatId + ":" + (signal.messageId ?? signal.id);
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM group_signals WHERE id = ${signalId} FOR UPDATE`;
      const fresh = await tx.groupSignal.findUnique({
        where: { id: signalId },
        select: { id: true, status: true, issueId: true, categoryId: true, utilityKind: true },
      });
      if (
        !fresh ||
        fresh.status !== SignalStatus.new ||
        fresh.issueId ||
        fresh.utilityKind !== "power" ||
        !fresh.categoryId
      ) {
        return null;
      }

      const iss = await this.issues.createFromSignal(tx, {
        categoryId: fresh.categoryId,
        mahallaId: signal.group.mahallaId,
        citizenId: matchedCitizenId,
        title: this.deriveTitle(signal.summary),
        body: signal.summary,
        priority: signal.severity === SignalSeverity.high ? IssuePriority.high : IssuePriority.normal,
        authorId: null,
        occurredAt: signal.sentAt ?? signal.createdAt,
        signalGroupKey: groupKey,
        sourceMeta: {
          signalId: signal.id,
          kind: signal.kind,
          severity: signal.severity,
          groupTitle: signal.group.title,
          groupChatId: signal.group.chatId,
          groupUsername: signal.group.username,
          isPrivateGroup: !signal.group.username,
          messageId: signal.messageId,
          senderTgId: signal.senderTgId,
          senderName: signal.senderName,
          senderUsername: signal.senderUsername,
          senderPhone: signal.senderPhone,
          originalText: signal.originalText ?? signal.summary,
          ...(signal.audioPath
            ? { audioPath: signal.audioPath, audioDuration: signal.audioDuration ?? null }
            : {}),
          sentAt: signal.sentAt?.toISOString() ?? null,
          messageLink: link,
          model: signal.model,
          autoAttached: true,
          autoAttachReason: "power_outage",
        },
      });

      const { count } = await tx.groupSignal.updateMany({
        where: { id: signal.id, status: SignalStatus.new, issueId: null },
        data: {
          status: SignalStatus.attached,
          groupKey,
          issueId: iss.id,
          attachedBy: null,
          attachedAt: new Date(),
          dismissedBy: null,
          dismissedAt: null,
          dismissedReason: null,
          dismissReason: null,
          dismissRequestedBy: null,
          dismissRequestedAt: null,
        },
      });
      if (count !== 1) return null;
      return iss;
    });

    if (!created) return null;

    this.logger.log(
      `[AUTO_ATTACH] power_outage signal=${signal.id} -> issue=${created.publicNo} assignee=${created.assigneeId ?? "none"}`,
    );
    if (created.assigneeId) {
      void this.notify.notifyStaffAssigned(created.id).catch(() => undefined);
    }
    return { issueId: created.id, publicNo: created.publicNo, assigneeId: created.assigneeId };
  }

  /** Converts all currently pending (`status = new`) electricity outage signals into formal Issues. */
  async convertPendingPowerSignals(): Promise<{ converted: number; skipped: number; publicNos: string[] }> {
    const pending = await this.prisma.groupSignal.findMany({
      where: {
        status: SignalStatus.new,
        issueId: null,
        utilityKind: "power",
        categoryId: { not: null },
        group: { mahallaId: { not: null } },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });

    let converted = 0;
    let skipped = 0;
    const publicNos: string[] = [];
    for (const row of pending) {
      try {
        const res = await this.autoAttachPowerSignal(row.id);
        if (res) {
          converted += 1;
          publicNos.push(res.publicNo);
        } else {
          skipped += 1;
        }
      } catch (err) {
        skipped += 1;
        this.logger.warn(`convertPendingPowerSignals xato (${row.id}): ${(err as Error).message}`);
      }
    }
    return { converted, skipped, publicNos };
  }

  async dismiss(id: string, dto: DismissSignalDto, scope: ScopeContext) {
    const reason = dto.reason?.trim() ?? "";
    const rawSuggestedId = dto.suggestedCategoryId?.trim() || null;
    const minReasonLen = rawSuggestedId ? 10 : 15;
    if (reason.length < minReasonLen) {
      throw new BadRequestException(`Sabab kamida ${minReasonLen} ta belgidan iborat bo'lishi kerak`);
    }

    const signal = await this.prisma.groupSignal.findUnique({
      where: { id },
      include: {
        group: { select: { mahalla: { select: { districtId: true } } } },
        category: { select: { name: true } },
      },
    });
    if (!signal) throw new NotFoundException("Signal topilmadi");

    if (!canTouchDistrict(scope, signal.group.mahalla?.districtId ?? null)) {
      throw new ForbiddenException("Bu signal sizning qamrovingizda emas");
    }

    if (signal.status === SignalStatus.attached) {
      throw new ConflictException(
        "Muammoga biriktirilgan signalni e'tiborsiz qoldirib bo'lmaydi — muammoni rad eting",
      );
    }

    if(signal.status!==SignalStatus.new)throw new ConflictException("Signal bo‘yicha qaror kutilmoqda yoki u yopilgan");
    let validSuggestedCategoryId: string | null = null;
    if (rawSuggestedId) {
      if (rawSuggestedId === signal.categoryId) {
        throw new BadRequestException("Tavsiya etilgan yo'nalish joriy yo'nalishdan farq qilishi kerak");
      }
      const suggestedCat = await this.prisma.issueCategory.findUnique({
        where: { id: rawSuggestedId },
        select: { id: true, name: true, isActive: true },
      });
      if (!suggestedCat || !suggestedCat.isActive) {
        throw new BadRequestException("Tavsiya etilgan yo'nalish topilmadi yoki faol emas");
      }
      const gKey = signal.groupKey || (signal.messageId ? `${signal.chatId}:${signal.messageId}` : null);
      if (gKey) {
        const existingSibling = await this.prisma.groupSignal.findFirst({
          where: {
            groupKey: gKey,
            categoryId: suggestedCat.id,
            id: { not: signal.id },
            status: { not: SignalStatus.dismissed },
          },
          select: { id: true },
        });
        if (existingSibling) {
          throw new ConflictException(
            `Ushbu xabar bo‘yicha «${suggestedCat.name}» yo‘nalishida allaqachon signal mavjud. «Muammo emas» orqali yoping yoki boshqa yo‘nalish tanlang`,
          );
        }
      }
      validSuggestedCategoryId = suggestedCat.id;
    }

    if (scope.role === "viewer") {
      const allowed = await this.getViewerAssignedCategoryIds(scope.userId);
      if (!signal.categoryId || !allowed.has(signal.categoryId)) {
        throw new ForbiddenException(
          "Siz faqat o'z yo'nalishingizdagi signallar bo'yicha so'rov yubora olasiz",
        );
      }

      await this.prisma.groupSignal.update({
        where: { id,status:signal.status,categoryId:signal.categoryId,dismissRequestedAt:signal.dismissRequestedAt },
        data: {
          status: SignalStatus.dismiss_pending,
          dismissReason: reason,
          dismissedReason: reason,
          dismissRequestedBy: scope.userId,
          dismissRequestedAt: new Date(),
          dismissReviewedBy: null,
          dismissReviewedAt: null,
          dismissReviewNote: null,
          suggestedCategoryId: validSuggestedCategoryId,
        },
      });

      this.logger.log(
        `[AUDIT] signal.dismiss_requested signalId=${id} actor=${scope.userId} role=${scope.role}`,
      );

      void this.notify
        .notifyDistrictOperatorsApproval({
          districtId: signal.group.mahalla?.districtId ?? scope.districtId,
          kind: "signal",
          signalId: id,
          requesterUserId: scope.userId,
          directionName: signal.category?.name ?? null,
          reason,
          itemLabel: signal.summary,
        })
        .catch(() => undefined);

      return { id, status: SignalStatus.dismiss_pending };
    }

    const now = new Date();
    await this.prisma.groupSignal.update({
      where: { id,status:signal.status,categoryId:signal.categoryId,dismissRequestedAt:signal.dismissRequestedAt },
      data: {
        status: SignalStatus.dismissed,
        dismissedBy: scope.userId,
        dismissedAt: now,
        dismissedReason: reason,
        dismissReason: reason,
        dismissReviewedBy: scope.userId,
        dismissReviewedAt: now,
        dismissReviewNote: null,
        suggestedCategoryId: null,
      },
    });

    this.logger.log(`[AUDIT] signal.dismissed signalId=${id} actor=${scope.userId} role=${scope.role}`);
    void this.notify.clearApprovalBotMessages("signal", id).catch(() => undefined);
    const gKey = signal.groupKey || signal.chatId + ":" + signal.messageId;
    void this.issues.maybeSendCombinedGroupReply(gKey).catch(() => undefined);
    return { id, status: SignalStatus.dismissed };
  }

  /**
   * SIGNALNI DARHOL O'CHIRISH — FAQAT `owner` VA `admin` UCHUN.
   *
   * Operator va kuzatuvchi (viewer) uchun `dismiss` (sabab + tasdiqlash)
   * tartibi o'zgarishsiz qoladi. Biriktirilgan (`attached`) signalni
   * o'chirishga ruxsat berilmaydi.
   */
  async remove(id: string, scope: ScopeContext) {
    if (scope.role !== "owner" && scope.role !== "admin") {
      throw new ForbiddenException("Faqat ma'mur (admin/owner) signalni darhol o'chira oladi");
    }

    const signal = await this.prisma.groupSignal.findUnique({
      where: { id },
      include: {
        group: { select: { mahalla: { select: { districtId: true } } } },
      },
    });
    if (!signal) throw new NotFoundException("Signal topilmadi");

    if (!canTouchDistrict(scope, signal.group.mahalla?.districtId ?? null)) {
      throw new ForbiddenException("Bu signal sizning qamrovingizda emas");
    }

    if (signal.status === SignalStatus.attached || signal.issueId) {
      throw new ConflictException(
        "Muammoga biriktirilgan signalni o'chirib bo'lmaydi — avval muammoni ko'rib chiqing",
      );
    }

    await this.prisma.groupSignal.delete({ where: { id } });

    this.logger.log(
      `[AUDIT] signal.deleted signalId=${id} status=${signal.status} actor=${scope.userId} role=${scope.role}`,
    );
    void this.notify.clearApprovalBotMessages("signal", id).catch(() => undefined);

    if (signal.groupKey || signal.messageId) {
      const gKey = signal.groupKey || signal.chatId + ":" + signal.messageId;
      void this.issues.maybeSendCombinedGroupReply(gKey).catch(() => undefined);
    }

    return { id, deleted: true };
  }

  async duplicate(id: string, dto: DuplicateSignalDto, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Faqat tuman operatori yoki ma'mur dublikat yarata oladi");
    }
    const source = await this.prisma.groupSignal.findUnique({
      where: { id },
      include: {
        group: { select: { chatId: true, mahalla: { select: { districtId: true } } } },
      },
    });
    if (!source) throw new NotFoundException("Signal topilmadi");
    if (!canTouchDistrict(scope, source.group.mahalla?.districtId ?? null)) {
      throw new ForbiddenException("Bu signal sizning qamrovingizda emas");
    }
    const districtId = source.group.mahalla?.districtId;
    if (
      !districtId ||
      source.status === SignalStatus.dismissed ||
      (scope.role === "operator" && districtId !== scope.districtId)
    ) {
      throw new ForbiddenException("Faqat o‘z tumani yoki shahridagi faol signalni yuborish mumkin");
    }
    const category = await this.prisma.issueCategory.findUnique({
      where: { id: dto.categoryId },
      select: { id: true, name: true, isActive: true },
    });
    if (!category) throw new NotFoundException("Yo'nalish topilmadi");
    if (!category.isActive) throw new BadRequestException("Yo'nalish faol emas");

    const groupKey = source.groupKey || source.chatId + ":" + (source.messageId ?? source.id);
    if (source.categoryId === category.id) {
      throw new ConflictException("Signal allaqachon shu yo'nalishga tegishli");
    }
    const existing = await this.prisma.groupSignal.findFirst({
      where: { groupKey, categoryId: category.id, status: { not: SignalStatus.dismissed } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException("Bu yo'nalish bo'yicha signal allaqachon yaratilgan");
    }

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM group_signals WHERE group_key = ${groupKey} OR id = ${source.id} ORDER BY id FOR UPDATE`;
      if (
        !(await tx.districtAssignee.findFirst({
          where: {
            districtId,
            categoryId: category.id,
            isActive: true,
            user: { districtId, isActive: true, isArchived: false, scopeKind: "district" },
          },
          select: { id: true },
        }))
      ) {
        throw new BadRequestException("Bu yo‘nalishga tumanda faol mas’ul biriktirilmagan");
      }
      if (
        await tx.groupSignal.findFirst({
          where: { groupKey, categoryId: category.id, status: { not: SignalStatus.dismissed } },
        })
      ) {
        throw new ConflictException("Bu yo‘nalishga avval yuborilgan");
      }
      if (!source.groupKey) {
        await tx.groupSignal.update({ where: { id: source.id }, data: { groupKey } });
      }
      if (source.issueId) {
        await tx.issue.updateMany({
          where: { id: source.issueId, signalGroupKey: null },
          data: { signalGroupKey: groupKey },
        });
      }
      return tx.groupSignal.create({
        data: {
          chatId: source.chatId,
          messageId: source.messageId,
          groupKey,
          isDuplicate: true,
          kind: source.kind,
          severity: source.severity,
          summary: source.summary,
          originalText: source.originalText,
          categoryId: category.id,
          status: SignalStatus.new,
          senderTgId: source.senderTgId,
          senderName: source.senderName,
          senderUsername: source.senderUsername,
          senderPhone: source.senderPhone,
          sentAt: source.sentAt,
          messageCount: source.messageCount,
          model: source.model,
        },
        select: { id: true, status: true, groupKey: true, categoryId: true },
      });
    });

    this.logger.log(
      `[AUDIT] signal.duplicated sourceId=${id} newId=${created.id} categoryId=${category.id} actor=${scope.userId}`,
    );
    return { ...created, categoryName: category.name };
  }

  async approveReroute(id: string, dto: ApproveRerouteSignalDto, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Faqat tuman operatori yoki ma'mur yo'nalishni o'zgartira oladi");
    }

    const signal = await this.prisma.groupSignal.findUnique({
      where: { id },
      include: { group: { select: { mahalla: { select: { districtId: true } } } } },
    });
    if (!signal) throw new NotFoundException("Signal topilmadi");

    if (!canTouchDistrict(scope, signal.group.mahalla?.districtId ?? null)) {
      throw new ForbiddenException("Bu signal sizning qamrovingizda emas");
    }

    if (signal.status !== SignalStatus.dismiss_pending && signal.status !== SignalStatus.new) {
      throw new BadRequestException(
        "Faqat yangi yoki tasdiqlash kutilayotgan signal yo'nalishini o'zgartirish mumkin",
      );
    }

    if(signal.suggestedCategoryId && (scope.role!=="operator" || scope.scopeKind!=="district" ||
      scope.districtId!==signal.group.mahalla?.districtId)) throw new ForbiddenException("Tegishli hudud operatori tasdiqlashi kerak");
    const targetCategoryId = dto.categoryId?.trim() || signal.suggestedCategoryId || "";
    if (!targetCategoryId) {
      throw new BadRequestException("Yangi yo'nalish tanlanishi shart");
    }

    const targetCategory = await this.prisma.issueCategory.findUnique({
      where: { id: targetCategoryId },
      select: { id: true, name: true, isActive: true },
    });
    if (!targetCategory || !targetCategory.isActive) {
      throw new BadRequestException("Tanlangan yo'nalish topilmadi yoki faol emas");
    }

    const groupKey = signal.groupKey || (signal.messageId ? `${signal.chatId}:${signal.messageId}` : null);
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      if (groupKey) {
        await tx.$queryRaw`SELECT id FROM group_signals WHERE group_key = ${groupKey} OR id = ${signal.id} ORDER BY id FOR UPDATE`;
      }

      const existingSibling = groupKey
        ? await tx.groupSignal.findFirst({
            where: {
              OR: [
                { groupKey },
                ...(signal.messageId ? [{ chatId: signal.chatId, messageId: signal.messageId }] : []),
              ],
              categoryId: targetCategory.id,
              id: { not: id },
              status: { not: SignalStatus.dismissed },
            },
            select: { id: true, status: true },
          })
        : null;

      if (existingSibling) {
        const dupNote = `«${targetCategory.name}» yo‘nalishida ushbu xabar bo‘yicha signal allaqachon mavjud`;
        const updated = await tx.groupSignal.updateMany({
          where: {
            id,
            status: signal.status,
            categoryId: signal.categoryId,
            dismissRequestedAt: signal.dismissRequestedAt,
          },
          data: {
            status: SignalStatus.dismissed,
            dismissedBy: scope.userId,
            dismissedAt: now,
            dismissedReason: signal.dismissReason ?? signal.dismissedReason ?? dupNote,
            dismissReason: signal.dismissReason ?? signal.dismissedReason ?? dupNote,
            dismissReviewedBy: scope.userId,
            dismissReviewedAt: now,
            dismissReviewNote: dupNote,
            suggestedCategoryId: null,
          },
        });
        if (updated.count !== 1) {
          throw new ConflictException("Signal holati o‘zgargan. Ro‘yxatni yangilang");
        }
        return { mergedDuplicate: true as const, existingId: existingSibling.id };
      }

      const updated = await tx.groupSignal.updateMany({
        where: {
          id,
          status: signal.status,
          categoryId: signal.categoryId,
          dismissRequestedAt: signal.dismissRequestedAt,
        },
        data: {
          status: SignalStatus.new,
          categoryId: targetCategory.id,
          utilityKind: null,
          suggestedCategoryId: null,
          dismissReason: null,
          dismissedReason: null,
          dismissRequestedBy: null,
          dismissRequestedAt: null,
          dismissReviewedBy: scope.userId,
          dismissReviewedAt: now,
          dismissReviewNote: null,
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException("Signal holati o‘zgargan. Ro‘yxatni yangilang");
      }
      return { mergedDuplicate: false as const, existingId: null };
    });

    if (outcome.mergedDuplicate) {
      this.logger.log(
        `[AUDIT] signal.reroute_deduplicated signalId=${id} existingId=${outcome.existingId} actor=${scope.userId} from=${signal.categoryId ?? "none"} target=${targetCategory.id}`,
      );
      void this.notify.clearApprovalBotMessages("signal", id).catch(() => undefined);
      if (groupKey) {
        void this.issues.maybeSendCombinedGroupReply(groupKey).catch(() => undefined);
      }
      return {
        id,
        status: SignalStatus.dismissed,
        categoryId: targetCategory.id,
        categoryName: targetCategory.name,
        mergedDuplicate: true,
      };
    }

    this.logger.log(
      `[AUDIT] signal.reroute_approved signalId=${id} actor=${scope.userId} from=${signal.categoryId ?? "none"} to=${targetCategory.id}`,
    );
    void this.notify.clearApprovalBotMessages("signal", id).catch(() => undefined);

    return {
      id,
      status: SignalStatus.new,
      categoryId: targetCategory.id,
      categoryName: targetCategory.name,
      mergedDuplicate: false,
    };
  }

  async approveDismiss(id: string, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Faqat tuman operatori yoki ma'mur tasdiqlay oladi");
    }

    const signal = await this.prisma.groupSignal.findUnique({
      where: { id },
      include: { group: { select: { mahalla: { select: { districtId: true } } } } },
    });
    if (!signal) throw new NotFoundException("Signal topilmadi");

    if (!canTouchDistrict(scope, signal.group.mahalla?.districtId ?? null)) {
      throw new ForbiddenException("Bu signal sizning qamrovingizda emas");
    }

    if(signal.suggestedCategoryId && (scope.role!=="operator" || scope.scopeKind!=="district" ||
      scope.districtId!==signal.group.mahalla?.districtId)) throw new ForbiddenException("Tegishli hudud operatori tasdiqlashi kerak");
    if (signal.status !== SignalStatus.dismiss_pending) {
      throw new BadRequestException("Bu signal tasdiqlash kutilayotgan holatda emas");
    }

    const now = new Date();
    const reason = signal.dismissReason ?? signal.dismissedReason ?? null;
    await this.prisma.groupSignal.update({
      where: { id,status:signal.status,categoryId:signal.categoryId,dismissRequestedAt:signal.dismissRequestedAt },
      data: {
        status: SignalStatus.dismissed,
        dismissedBy: scope.userId,
        dismissedAt: now,
        dismissedReason: reason,
        dismissReason: reason,
        dismissReviewedBy: scope.userId,
        dismissReviewedAt: now,
        dismissReviewNote: null,
        suggestedCategoryId: null,
      },
    });

    this.logger.log(
      `[AUDIT] signal.dismiss_approved signalId=${id} actor=${scope.userId} requestedBy=${signal.dismissRequestedBy ?? "none"}`,
    );
    void this.notify.clearApprovalBotMessages("signal", id).catch(() => undefined);
    const gKey = signal.groupKey || signal.chatId + ":" + signal.messageId;
    void this.issues.maybeSendCombinedGroupReply(gKey).catch(() => undefined);
    return { id, status: SignalStatus.dismissed };
  }

  async returnDismiss(id: string, note: string, scope: ScopeContext) {
    if (scope.role === "viewer") {
      throw new ForbiddenException("Faqat tuman operatori yoki ma'mur qaytara oladi");
    }

    const cleanNote = note.trim();
    if (cleanNote.length < 5) {
      throw new BadRequestException("Izoh kamida 5 ta belgidan iborat bo'lishi kerak");
    }

    const signal = await this.prisma.groupSignal.findUnique({
      where: { id },
      include: { group: { select: { mahalla: { select: { districtId: true } } } } },
    });
    if (!signal) throw new NotFoundException("Signal topilmadi");

    if (!canTouchDistrict(scope, signal.group.mahalla?.districtId ?? null)) {
      throw new ForbiddenException("Bu signal sizning qamrovingizda emas");
    }

    if(signal.suggestedCategoryId && (scope.role!=="operator" || scope.scopeKind!=="district" ||
      scope.districtId!==signal.group.mahalla?.districtId)) throw new ForbiddenException("Tegishli hudud operatori tasdiqlashi kerak");
    if (signal.status !== SignalStatus.dismiss_pending) {
      throw new BadRequestException("Bu signal tasdiqlash kutilayotgan holatda emas");
    }

    await this.prisma.groupSignal.update({
      where: { id,status:signal.status,categoryId:signal.categoryId,dismissRequestedAt:signal.dismissRequestedAt },
      data: {
        status: SignalStatus.new,
        dismissReviewedBy: scope.userId,
        dismissReviewedAt: new Date(),
        dismissReviewNote: cleanNote,
        suggestedCategoryId: null,
      },
    });

    this.logger.log(
      `[AUDIT] signal.dismiss_returned signalId=${id} actor=${scope.userId} requestedBy=${signal.dismissRequestedBy ?? "none"}`,
    );
    void this.notify.clearApprovalBotMessages("signal", id).catch(() => undefined);

    void this.notify
      .notifyStaffReturned({
        requesterUserId: signal.dismissRequestedBy,
        kind: "signal",
        label: signal.summary,
        note: cleanNote,
        linkPath: "/signals?status=new",
      })
      .catch(() => undefined);

    return { id, status: SignalStatus.new };
  }

  // ───────────────────────────────────────────────────────────────

  /**
   * TELEGRAM XABARIGA HAVOLA.
   *
   * ⚠️ IKKI XIL SHAKL BOR va ikkalasi ham kerak:
   *
   *   ommaviy guruh (username bor) → https://t.me/<username>/<id>
   *   yopiq guruh (username yo'q)  → https://t.me/c/<chatId -100>/<id>
   *
   * `-100` prefiksi supergruppa `chat_id` sining ICHKI qismi va
   * havolada ishlatilmaydi — olib tashlanmasa havola ochilmaydi.
   *
   * ⚠️ `t.me/c/...` havolasi faqat O'SHA GURUH A'ZOSIGA ochiladi. Bu
   * kamchilik emas: guruhda bo'lmagan odam xabarni ko'rmasligi
   * to'g'ri.
   */
  private async fetchTelegramAuthorProfile(telegramId: string): Promise<{
    username: string | null;
    bioPhone: string | null;
  }> {
    if (!env.botToken) return { username: null, bioPhone: null };
    try {
      const url = `https://api.telegram.org/bot${env.botToken}/getChat?chat_id=${encodeURIComponent(telegramId)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) return { username: null, bioPhone: null };
      const json = (await res.json()) as {
        ok?: boolean;
        result?: { username?: string; bio?: string };
      };
      if (!json.ok || !json.result) return { username: null, bioPhone: null };
      return {
        username: json.result.username?.trim() || null,
        bioPhone: json.result.bio ? extractUzbekPhone(json.result.bio) : null,
      };
    } catch {
      return { username: null, bioPhone: null };
    }
  }

  private async buildAuthorThreadAndProfile(source: {
    chatId: string;
    messageId: string;
    senderTgId: string | null;
    senderName: string | null;
    senderUsername: string | null;
    text: string;
    replyToText: string | null;
    sentAt: Date;
  }): Promise<{
    senderTgId: string | null;
    senderUsername: string | null;
    senderPhone: string | null;
    originalText: string;
  }> {
    const windowMs = 15 * 60_000;
    const threadRows = source.senderTgId
      ? await this.prisma.groupMessage.findMany({
          where: {
            chatId: source.chatId,
            senderTgId: source.senderTgId,
            sentAt: {
              gte: new Date(source.sentAt.getTime() - windowMs),
              lte: new Date(source.sentAt.getTime() + windowMs),
            },
          },
          orderBy: [{ sentAt: "asc" }, { messageId: "asc" }],
          select: {
            messageId: true,
            text: true,
            senderUsername: true,
            sentAt: true,
          },
        })
      : [];

    const body =
      threadRows.length > 1
        ? threadRows.map((m) => `[${formatTashkentTime(m.sentAt)}] ${m.text.trim()}`).join("\n")
        : source.text.trim();

    const replyTrim = source.replyToText?.trim();
    const replyAlreadyInThread = Boolean(replyTrim) && threadRows.some((m) => m.text.trim() === replyTrim);

    const originalText =
      replyTrim && !replyAlreadyInThread
        ? `\u21A9\uFE0F Javob berilgan xabar: ${replyTrim}\n\n${body}`
        : body;

    let senderUsername =
      source.senderUsername ?? threadRows.find((m) => m.senderUsername)?.senderUsername ?? null;

    let senderPhone = extractUzbekPhone(originalText);

    if (source.senderTgId && (!senderPhone || !senderUsername)) {
      const citizen = await this.prisma.citizen.findUnique({
        where: { telegramId: source.senderTgId },
        select: { phone: true, username: true },
      });
      if (citizen?.username && !senderUsername) senderUsername = citizen.username;
      if (citizen?.phone && !senderPhone) senderPhone = citizen.phone;
    }

    if (source.senderTgId && (!senderPhone || !senderUsername)) {
      const tg = await this.fetchTelegramAuthorProfile(source.senderTgId);
      if (tg.username && !senderUsername) senderUsername = tg.username;
      if (tg.bioPhone && !senderPhone) senderPhone = tg.bioPhone;
    }

    return {
      senderTgId: source.senderTgId,
      senderUsername,
      senderPhone,
      originalText,
    };
  }

  private buildMessageLink(
    group: { chatId: string; username: string | null },
    messageId: string | null,
  ): string | null {
    if (!messageId) return null;

    if (group.username) return `https://t.me/${group.username}/${messageId}`;

    if (!group.chatId.startsWith("-100")) return null;

    return `https://t.me/c/${group.chatId.slice(4)}/${messageId}`;
  }

  /**
   * Signal matnidan muammo SARLAVHASINI yasaydi.
   *
   * ⚠️ AI'DAN SO'RALMAYDI: sarlavha uchun alohida so'rov pul
   * sarflaydi va natija "Suv ta'minoti bo'yicha murojaat" kabi
   * rasmiy o'ramga aylanadi. Birinchi gap aholi so'zi bilan
   * yetarlicha aniq, odam esa biriktirishda uni tahrirlashi mumkin.
   */
  private deriveTitle(summary: string): string {
    const firstSentence = summary.split(/[.!?\n]/)[0]?.trim() || summary.trim();
    return firstSentence.length > 90
      ? `${firstSentence.slice(0, 90)}…`
      : firstSentence || "Guruhdan kelgan murojaat";
  }

  async syncDeletedMessages(limit = 150): Promise<{
    checked: number;
    deleted: number;
    markedAttached: number;
    rateLimited: boolean;
  }> {
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

    const openSignals = await this.prisma.groupSignal.findMany({
      where: {
        issueId: null,
        status: { in: [SignalStatus.new, SignalStatus.dismiss_pending] },
        messageId: { not: null },
        OR:[{utilityKind:null},{messageCount:{lte:1}}],
      },
      select: { id: true, chatId: true, messageId: true },
      orderBy: { createdAt: "desc" },
      take: limit,
    });

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const attachedSignals = await this.prisma.groupSignal.findMany({
      where: {
        issueId: { not: null },
        status: SignalStatus.attached,
        messageId: { not: null },
        OR:[{utilityKind:null},{messageCount:{lte:1}}],
        createdAt: { gte: sevenDaysAgo },
        issue: { status: { in: ["new", "in_progress"] } },
      },
      select: {
        id: true,
        chatId: true,
        messageId: true,
        issueId: true,
        issue: { select: { sourceMeta: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 25,
    });

    let checked = 0;
    let deleted = 0;
    let markedAttached = 0;
    let rateLimited = false;
    let consecutive429 = 0;

    for (const sig of openSignals) {
      if (!sig.messageId) continue;
      checked++;
      const res = await probeTelegramMessageExists(sig.chatId, sig.messageId);
      if (res.retryAfter) {
        rateLimited = true;
        consecutive429++;
        if (consecutive429 >= 3) break;
        await sleep(Math.min((res.retryAfter + 1) * 1000, 15_000));
        continue;
      }
      consecutive429 = 0;

      if (res.status === "deleted") {
        const removed = await this.prisma.groupSignal.deleteMany({
          where: {
            id: sig.id,
            OR:[{utilityKind:null},{messageCount:{lte:1}}],
            issueId: null,
            status: { in: [SignalStatus.new, SignalStatus.dismiss_pending] },
          },
        });
        await this.prisma.groupMessage.deleteMany({
          where: { chatId: sig.chatId, messageId: sig.messageId },
        });
        deleted += removed.count;
      }

      await sleep(80);
    }

    if (consecutive429 < 3) {
      for (const sig of attachedSignals) {
        if (!sig.messageId || !sig.issueId) continue;
        const prev =
          sig.issue?.sourceMeta &&
          typeof sig.issue.sourceMeta === "object" &&
          !Array.isArray(sig.issue.sourceMeta)
            ? (sig.issue.sourceMeta as Record<string, unknown>)
            : {};
        if (prev.deletedInGroup) continue;

        checked++;
        const res = await probeTelegramMessageExists(sig.chatId, sig.messageId);
        if (res.retryAfter) {
          rateLimited = true;
          consecutive429++;
          if (consecutive429 >= 3) break;
          await sleep(Math.min((res.retryAfter + 1) * 1000, 15_000));
          continue;
        }
        consecutive429 = 0;

        if (res.status === "deleted") {
          await this.prisma.issue.update({
            where: { id: sig.issueId },
            data: {
              sourceMeta: {
                ...prev,
                deletedInGroup: true,
                deletedDetectedAt: new Date().toISOString(),
              } as Prisma.InputJsonValue,
            },
          });
          await this.prisma.groupMessage.deleteMany({
            where: { chatId: sig.chatId, messageId: sig.messageId },
          });
          markedAttached++;
        }

        await sleep(80);
      }
    }

    if (deleted > 0 || markedAttached > 0) {
      this.logger.log(
        `O'chirilgan xabarlar sinxronizatsiyasi: tekshirildi=${checked}, o'chirilgan signal=${deleted}, murojaat belgilandi=${markedAttached}`,
      );
    }

    return { checked, deleted, markedAttached, rateLimited };
  }

  async expireStaleOutageSignals(maxAgeHours = 48): Promise<number> {
    const cutoff = new Date(Date.now() - maxAgeHours * 3_600_000);
    const cats = await this.prisma.issueCategory.findMany({
      where: {
        OR: [
          {
            id: {
              in: ["cmwdi6xln0009nqofidckpiuy", "cmwdi6xlp000bnqofqw4ysp7l", "cmwdi6xlq000dnqof3ggmccpg"],
            },
          },
          { icon: { in: ["power", "gas", "water"] } },
        ],
      },
      select: { id: true },
    });
    const catIds = cats.map((c) => c.id);
    if (catIds.length === 0) return 0;

    const deleted = await this.prisma.groupSignal.deleteMany({
      where: {
        status: SignalStatus.new,
        issueId: null,
        utilityKind:null,
        categoryId: { in: catIds },
        OR: [{ sentAt: { lt: cutoff } }, { sentAt: null, createdAt: { lt: cutoff } }],
      },
    });
    if (deleted.count > 0) {
      this.logger.log(
        `Eski kommunal uzilish signallari (> ${maxAgeHours} soat) avtomatik o'chirildi: ${deleted.count}`,
      );
    }
    return deleted.count;
  }
}
