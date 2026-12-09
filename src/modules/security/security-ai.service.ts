import { Injectable, Logger } from "@nestjs/common";
import OpenAI from "openai";
import { env } from "../../config/env.config";
import { VerifySecurityMessageDto } from "./dto/security.dto";

export type SecurityAiCategory =
  | "phishing"
  | "scam"
  | "malware"
  | "spam_promo"
  | "safe";

export interface SecurityAiVerdict {
  delete: boolean;
  category: SecurityAiCategory;
  confidence: number;
  reason: string;
}

const SECURITY_AI_MODEL = "qwen3.5:122b";
const SECURITY_AI_TIMEOUT_MS = 6000;
const SECURITY_MIN_CONFIDENCE = 0.75;

const SECURITY_VERDICT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    isScam: { type: "boolean" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    category: {
      type: "string",
      enum: ["phishing", "scam", "malware", "spam_promo", "safe"],
    },
    reason: { type: "string" },
  },
  required: ["isScam", "confidence", "category", "reason"],
} as const;

const SECURITY_SYSTEM_PROMPT = [
  "You are a Telegram group anti-scam and anti-phishing classifier for Uzbekistan neighborhood (MFY) public chats.",
  "Determine whether a borderline message containing a link is a REAL threat (phishing, scam, malware, deceptive promo) or SAFE legitimate content.",
  "",
  "THREAT (isScam=true) examples:",
  "- Fake government subsidy, payout, loan, or relief portals asking users to enter bank card details, SMS codes, passwords, or click suspicious external domains.",
  "- Fake Telegram Premium gift links, account takeover/session phishing, fake crypto/investment/betting doubling schemes.",
  "- Malicious APK/executable distribution disguised as documents, photos, or official apps.",
  "- Deceptive URL shorteners hiding financial/credential lures or spam promos.",
  "",
  "SAFE (isScam=false, category='safe') examples:",
  "- Official or legitimate news/community Telegram channel posts (e.g. t.me/...) discussing real government subsidies, laws, scholarships, or public programs.",
  "- Educational YouTube videos, neighborhood announcements, contact phone numbers, morning greetings, or ordinary discussion.",
  "",
  "Be conservative against false positives: only mark isScam=true when there is clear deceptive, phishing, or malicious intent.",
  "Respond strictly in JSON matching the schema with a short 1-sentence reason.",
].join("\n");

@Injectable()
export class SecurityAiService {
  private readonly logger = new Logger(SecurityAiService.name);
  private readonly client: OpenAI | null;

  constructor() {
    this.client = env.aiApiKey
      ? new OpenAI({
          apiKey: env.aiApiKey,
          baseURL: env.aiBaseUrl,
        })
      : null;
  }

  get isEnabled(): boolean {
    return this.client !== null;
  }

  async verifyMessage(dto: VerifySecurityMessageDto): Promise<SecurityAiVerdict> {
    if (!this.client) {
      return {
        delete: false,
        category: "safe",
        confidence: 0,
        reason: "ai_disabled",
      };
    }

    const urlsText = (dto.urls ?? []).slice(0, 10).join(", ") || "(none)";
    const userPrompt = [
      `Matched heuristic: ${dto.matchedReason ?? "unknown"}`,
      `Primary URL host: ${dto.urlHost ?? "none"}`,
      `URLs in message: ${urlsText}`,
      "Message text:",
      (dto.text || "").slice(0, 2000),
    ].join("\n");

    try {
      const response = await this.client.chat.completions.create(
        {
          model: SECURITY_AI_MODEL,
          temperature: 0,
          max_tokens: 300,
          messages: [
            { role: "system", content: SECURITY_SYSTEM_PROMPT },
            { role: "user", content: userPrompt },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "security_verdict",
              strict: true,
              schema: SECURITY_VERDICT_SCHEMA as unknown as Record<string, unknown>,
            },
          },
        },
        { timeout: SECURITY_AI_TIMEOUT_MS },
      );

      const content = response.choices[0]?.message?.content ?? "";
      const parsed = JSON.parse(content) as {
        isScam?: boolean;
        confidence?: number;
        category?: SecurityAiCategory;
        reason?: string;
      };

      const confidence =
        typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
          ? Math.max(0, Math.min(1, parsed.confidence))
          : 0;
      const category: SecurityAiCategory =
        parsed.category && ["phishing", "scam", "malware", "spam_promo", "safe"].includes(parsed.category)
          ? parsed.category
          : "safe";
      const reason = typeof parsed.reason === "string" ? parsed.reason.trim().slice(0, 240) : "";
      const shouldDelete =
        parsed.isScam === true &&
        confidence >= SECURITY_MIN_CONFIDENCE &&
        category !== "safe";

      return {
        delete: shouldDelete,
        category,
        confidence,
        reason,
      };
    } catch (error) {
      this.logger.warn(
        `Security AI verification failed open (chatId=${dto.chatId ?? "?"}): ${error instanceof Error ? error.message : String(error)}`,
      );
      return {
        delete: false,
        category: "safe",
        confidence: 0,
        reason: "ai_unavailable",
      };
    }
  }
}
