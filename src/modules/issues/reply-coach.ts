import OpenAI from "openai";
import { Logger } from "@nestjs/common";
import { env } from "../../config/env.config";
import { MODEL } from "../signals/ai/signal-ai.constants";
import { heuristicProofNeeded } from "./group-reply";
import {
  detectReplyScript,
  normalizeSpacingAndScriptTokens,
  scriptInstruction,
  type ReplyScript,
} from "./reply-polish";

const log = new Logger("ReplyCoach");

export interface CoachMessage {
  role: "executor" | "assistant";
  text: string;
}

export interface CoachReplyInput {
  category: string;
  orgName: string | null;
  title: string;
  body: string;
  originalText: string;
  messages: CoachMessage[];
  staticProofRequired: boolean;
  staticProofReasons: string[];
  allowAiProof?: boolean;
  uploadedProofCount: number;
  uploadedKinds: string[];
  lessonsBlock?: string;
}

export interface CoachReplyResult {
  status: "need_info" | "need_proof" | "ready";
  assistantMessage: string;
  missingItems: string[];
  quickPrompts: string[];
  proofNeeded: boolean;
  proofReason: string | null;
  generatedReply: string | null;
  script: ReplyScript;
}

const COACH_SYSTEM_PROMPT = [
  "Sen O‘zbekistondagi E-Murojaat tizimida mas’ul xodim (ijrochi) bilan suhbatlashib, fuqaroga yuboriladigan mukammal, aniq va xatosiz rasmiy javob tayyorlab beruvchi AI yordamchisan. Faqat JSON qaytar.",
  "Sening maqsading: ijrochidan murojaatga yetishmayotgan aniq faktlarni (aniq kun/sana/soat, qaysi TP/ko‘cha/obyektda qanday ish qilingani yoki rasmiy sabab) qisqa, do‘stona savollar bilan olish, so‘ng FAQAT ijrochi aytgan faktlar asosida mukammal, adabiy, xushmuomala rasmiy javob matnini tuzib berish.",
  "QAT’IY QOIDALAR:",
  "1) HECH QACHON ijrochi aytmagan sana, soat, raqam, tashkilot, manzil yoki «hal qilindi» faktini o‘zingdan TO‘QIMA! Faqat ijrochining xabarlaridagi haqiqiy ma’lumotlarni birlashtir.",
  "2) Rasmiy/dispetcher telefon raqamlari (+998...) va havolalari RUXSAT ETILGAN — ularni hech qachon bloklama.",
  "3) ASOSSIZ CHIQIT QILMA: Agar ijrochi barcha kerakli ma’lumotni bergan bo‘lsa (bajarilgan aniq ish, YOKI aniq kun/sana/soat/interval, YOKI aniq texnik holat tushuntirishi masalan cheklov yo‘qligi, YOKI manzil aniqlashtirish + dispetcher aloqasi, YOKI rasmiy grafik/jadval/hujjat fayli yuklangan bo‘lib javob shu ilovaga tayansa), darhol status = 'ready' qil va generatedReply ga chiroyli, toza, xatosiz rasmiy javob yoz!",
  "4) Agar hali aniq sana/soat/ish tafsiloti yetishmasa (masalan «tez orada», «hal qilindi», «grafik bo‘yicha» deb aniq kun/soat aytilmagan bo‘lsa):",
  "   - status = 'need_info'",
  "   - assistantMessage: ijrochiga 1–2 qisqa, do‘stona, tushunarli savol yoz (masalan: «Tushundim! Murojaatchiga aniq javob yuborish uchun iltimos yozing: maxsus texnika aynan qaysi kun va soatda kiradi?»)",
  "   - missingItems: 1–3 ta qisqa teg (masalan: [\"Aniq sana va soat\", \"Bajarilgan ish tafsiloti\"])",
  "   - quickPrompts: 2–3 ta qisqa namuna-tugma matni, ijrochi qanday formatda javob berishni darhol tushunishi uchun.",
  "   - generatedReply: bo‘sh satr.",
  "5) PROOF_NEEDED (tasdiqlovchi fayl: foto, video yoki PDF hujjat):",
  "   - Joyida bajarilgan jismoniy ta’mirlash, tozalash, chiqindi olib chiqish, kabel/quvur/transformator/yo‘l/chiroq ishi yoki rasmiy dalolatnoma/xat bo‘lsa proofNeeded = true va proofReason ga 1 qisqa sabab yoz.",
  "   - Umumiy cheklov tushuntirishi, joriy holat ma’lumoti yoki manzil aniqlashtirish uchun proofNeeded = false.",
].join("\n");

const COACH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "status",
    "assistantMessage",
    "missingItems",
    "quickPrompts",
    "proofNeeded",
    "proofReason",
    "generatedReply",
  ],
  properties: {
    status: { type: "string", enum: ["need_info", "ready"] },
    assistantMessage: { type: "string" },
    missingItems: { type: "array", items: { type: "string" } },
    quickPrompts: { type: "array", items: { type: "string" } },
    proofNeeded: { type: "boolean" },
    proofReason: { type: "string" },
    generatedReply: { type: "string" },
  },
};

export async function coachExecutorReply(input: CoachReplyInput): Promise<CoachReplyResult> {
  const executorTexts = input.messages
    .filter((m) => m.role === "executor")
    .map((m) => m.text.trim())
    .filter(Boolean);
  const combinedExecutor = executorTexts.join("\n");
  const script = detectReplyScript(combinedExecutor || input.title);
  const hint = heuristicProofNeeded(combinedExecutor);

  const allowAiProof = input.allowAiProof !== false;
  if (!env.aiApiKey) {
    const proofNeeded = input.staticProofRequired || (allowAiProof && hint.needed);
    const proofMissing = proofNeeded && input.uploadedProofCount === 0;
    return {
      status: proofMissing ? "need_proof" : "ready",
      assistantMessage: proofMissing
        ? "Javob qabul qilindi, lekin tasdiqlovchi fayl (foto, video yoki PDF) yuklash majburiy."
        : "Javob tayyor — tasdiqlab yuborishingiz mumkin.",
      missingItems: proofMissing ? ["Foto, video yoki PDF dalil"] : [],
      quickPrompts: [],
      proofNeeded,
      proofReason: input.staticProofReasons[0] ?? hint.reason,
      generatedReply: normalizeSpacingAndScriptTokens(combinedExecutor, script),
      script,
    };
  }

  const systemPrompt = [
    COACH_SYSTEM_PROMPT,
    input.lessonsBlock ? "\n" + input.lessonsBlock : "",
    "\nGENERATED_REPLY UCHUN " + scriptInstruction(script),
  ]
    .filter(Boolean)
    .join("\n");

  const ai = new OpenAI({
    apiKey: env.aiApiKey,
    baseURL: env.aiBaseUrl,
    timeout: 24_000,
    maxRetries: 1,
  });

  try {
    const completion = await ai.chat.completions.create({
      model: MODEL,
      temperature: 0,
      max_tokens: 2400,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: JSON.stringify({
            yonalish: input.category,
            tashkilot: input.orgName ?? input.category,
            murojaat_sarlavha: input.title.slice(0, 240),
            murojaat_mazmun: input.body.slice(0, 1200),
            guruhdagi_asl_xabar: input.originalText.slice(0, 2200),
            yuklangan_dalillar_soni: input.uploadedProofCount,
            yuklangan_dalil_turlari: input.uploadedKinds,
            suhbat: input.messages.slice(-10),
          }),
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "reply_coach", schema: COACH_SCHEMA },
      },
    });

    const content = completion.choices[0]?.message?.content;
    if (!content) throw new Error("Empty coach response");
    const parsed = JSON.parse(content) as {
      status?: string;
      assistantMessage?: string;
      missingItems?: string[];
      quickPrompts?: string[];
      proofNeeded?: boolean;
      proofReason?: string;
      generatedReply?: string;
    };

    const aiProofNeeded = allowAiProof && (parsed.proofNeeded === true || hint.needed);
    const proofNeeded = input.staticProofRequired || aiProofNeeded;
    const proofReason = proofNeeded
      ? input.staticProofReasons[0] ||
        (parsed.proofReason?.trim() ? parsed.proofReason.trim().slice(0, 240) : null) ||
        hint.reason ||
        "Tasdiqlovchi dalil (foto, video yoki PDF) yuklash majburiy"
      : null;

    const cleanGenerated =
      typeof parsed.generatedReply === "string" && parsed.generatedReply.trim().length >= 10
        ? normalizeSpacingAndScriptTokens(parsed.generatedReply.trim(), script)
        : null;

    const missingItems = Array.isArray(parsed.missingItems)
      ? parsed.missingItems.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
      : [];
    const quickPrompts = Array.isArray(parsed.quickPrompts)
      ? parsed.quickPrompts.map((s) => String(s).trim()).filter(Boolean).slice(0, 3)
      : [];

    if (parsed.status === "ready" && cleanGenerated) {
      if (proofNeeded && input.uploadedProofCount === 0) {
        return {
          status: "need_proof",
          assistantMessage:
            parsed.assistantMessage?.trim() ||
            `Matn tayyor! Endi tasdiqlovchi dalil (foto, video yoki PDF) yuklang — ${proofReason}`,
          missingItems: Array.from(new Set([...missingItems, "Tasdiqlovchi fayl (foto/video/PDF)"])),
          quickPrompts: [],
          proofNeeded: true,
          proofReason,
          generatedReply: cleanGenerated,
          script,
        };
      }
      return {
        status: "ready",
        assistantMessage:
          parsed.assistantMessage?.trim() ||
          "Barcha ma’lumotlar to‘liq! Quyidagi tayyor rasmiy javobni tekshirib, «Tasdiqlab yuborish» tugmasini bosing.",
        missingItems: [],
        quickPrompts: [],
        proofNeeded,
        proofReason,
        generatedReply: cleanGenerated,
        script,
      };
    }

    return {
      status: "need_info",
      assistantMessage:
        parsed.assistantMessage?.trim() ||
        "Murojaatchiga aniq javob yuborish uchun bajarilgan ish tafsiloti yoki aniq sana va soatni yozing.",
      missingItems:
        missingItems.length > 0
          ? missingItems
          : ["Aniq sana / soat yoki bajarilgan ish tafsiloti"],
      quickPrompts,
      proofNeeded,
      proofReason,
      generatedReply: null,
      script,
    };
  } catch (err) {
    log.warn(`Reply coach xatosi: ${(err as Error).message}`);
    return {
      status: "need_info",
      assistantMessage:
        "Iltimos, qaysi aniq ish bajarilgani yoki muammo qaysi sana va soatda hal etilishini qisqacha yozing.",
      missingItems: ["Aniq sana, soat yoki bajarilgan ish"],
      quickPrompts: [],
      proofNeeded: input.staticProofRequired || (allowAiProof && hint.needed),
      proofReason: input.staticProofReasons[0] ?? hint.reason,
      generatedReply: null,
      script,
    };
  }
}
