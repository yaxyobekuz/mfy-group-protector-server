import { Injectable, Logger } from "@nestjs/common";

export interface TranscribeResult {
  ok: boolean;
  text: string;
  lang: string | null;
  speechSeconds: number;
  elapsedMs: number;
  error?: string;
}

const DEFAULT_STT_URL = "http://127.0.0.1:4150/transcribe";
const ANDIJON_CONTEXT_GLOSSARY =
  "Andijon, MFY, mahalla, elektr, svet, transformator, podstansiya, tabiiy gaz, gaz balon, ichimlik suvi, kanalizatsiya, Toza hudud, chiqindi, musor, asfalt, hokimiyat, hokimlik, maktab, bog‘cha, shifoxona";

// Known non-speech / hallucination patterns to reject cleanly
const HALLUCINATION_RE =
  /^(?:субтитры|продолжение следует|подписывайтесь|спасибо за просмотр|amara\.org|редактор субтитров|♪+|\.+|,+|\s*)$/iu;

/**
 * TinyASR `uz-Latin-Russian` outputs reformed Uzbek Latin diacritics (`ç`, `ş`, `ö`, `ğ`, `ñ`).
 * Convert them to standard Uzbekistan Latin (`ch`, `sh`, `o‘`, `g‘`, `ng`) so both readers and
 * downstream Uzbek keyword/AI pipelines match 100% cleanly.
 */
function normalizeUzbekOrtho(text: string): string {
  return text
    .replace(/Ç/g, "Ch")
    .replace(/ç/g, "ch")
    .replace(/Ş/g, "Sh")
    .replace(/ş/g, "sh")
    .replace(/Ö/g, "O‘")
    .replace(/ö/g, "o‘")
    .replace(/Ğ/g, "G‘")
    .replace(/ğ/g, "g‘")
    .replace(/Ñ/g, "Ng")
    .replace(/ñ/g, "ng")
    .replace(/ʼ/g, "‘");
}

@Injectable()
export class SttService {
  private readonly logger = new Logger(SttService.name);
  private readonly sttUrl = (process.env.STT_URL || DEFAULT_STT_URL).trim();

  async isAvailable(): Promise<boolean> {
    try {
      const healthUrl = this.sttUrl.replace(/\/transcribe\/?$/, "/health");
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(2_500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async transcribeFile(
    absFilePath: string,
    context?: { title?: string | null; description?: string | null },
  ): Promise<TranscribeResult> {
    const started = Date.now();
    try {
      const title = (context?.title ?? "").trim().slice(0, 160);
      const description = [context?.description?.trim(), ANDIJON_CONTEXT_GLOSSARY]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 500);

      const res = await fetch(this.sttUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: absFilePath,
          title,
          description,
        }),
        signal: AbortSignal.timeout(35_000),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        return {
          ok: false,
          text: "",
          lang: null,
          speechSeconds: 0,
          elapsedMs: Date.now() - started,
          error: `STT HTTP ${res.status}: ${errBody.slice(0, 200)}`,
        };
      }

      const data = (await res.json()) as {
        ok?: boolean;
        text?: string;
        lang?: string | null;
        speechSeconds?: number;
        error?: string;
      };
      const rawText = normalizeUzbekOrtho(String(data.text ?? ""))
        .replace(/\s+/g, " ")
        .trim();

      if (!rawText || rawText.length < 3 || HALLUCINATION_RE.test(rawText)) {
        return {
          ok: true,
          text: "",
          lang: data.lang ?? null,
          speechSeconds: Number(data.speechSeconds) || 0,
          elapsedMs: Date.now() - started,
        };
      }

      return {
        ok: true,
        text: rawText.slice(0, 1900),
        lang: data.lang ?? null,
        speechSeconds: Number(data.speechSeconds) || 0,
        elapsedMs: Date.now() - started,
      };
    } catch (error) {
      const msg = (error as Error).message;
      this.logger.warn(`STT xatosi: ${msg}`);
      return {
        ok: false,
        text: "",
        lang: null,
        speechSeconds: 0,
        elapsedMs: Date.now() - started,
        error: msg,
      };
    }
  }
}
