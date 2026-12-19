import { randomUUID } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { env } from "../../config/env.config";
import { PrismaService } from "../../prisma/prisma.service";
import { UPLOADS_DIR } from "../uploads/uploads.constants";
import { SttService } from "./stt.service";

const TELEGRAM_API = "https://api.telegram.org";
const MAX_VOICE_BYTES = 5 * 1024 * 1024; // 5 MB (~3 min of Telegram Opus voice)
const MAX_VOICES_PER_SENDER_PER_HOUR = 8;
const MAX_BATCH_PER_TICK = 6;
const STALE_PENDING_MINUTES = 25;

@Injectable()
export class VoiceQueueService {
  private readonly logger = new Logger(VoiceQueueService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stt: SttService,
  ) {}

  @Cron("*/10 * * * * *", { timeZone: "Asia/Tashkent" })
  async tick(): Promise<void> {
    if (this.running || !env.botToken) return;
    this.running = true;
    try {
      await this.processPendingVoices();
    } catch (error) {
      this.logger.warn(`Voice queue xatosi: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  async processPendingVoices(): Promise<{ processed: number; transcribed: number; skipped: number }> {
    const pending = await this.prisma.groupMessage.findMany({
      where: {
        sttStatus: "pending",
        mediaType: "voice",
        mediaFileId: { not: null },
      },
      orderBy: { sentAt: "asc" },
      take: MAX_BATCH_PER_TICK,
      select: {
        id: true,
        chatId: true,
        messageId: true,
        senderTgId: true,
        mediaFileId: true,
        mediaDuration: true,
        sentAt: true,
        createdAt: true,
        group: {
          select: {
            title: true,
            mahalla: {
              select: { name: true, district: { select: { name: true } } },
            },
          },
        },
      },
    });

    if (pending.length === 0) return { processed: 0, transcribed: 0, skipped: 0 };

    const sttReady = await this.stt.isAvailable();
    if (!sttReady) {
      // Mark very old pending voices as failed so they don't stay pending forever if STT is down
      const staleCutoff = new Date(Date.now() - STALE_PENDING_MINUTES * 60_000);
      await this.prisma.groupMessage.updateMany({
        where: { sttStatus: "pending", createdAt: { lt: staleCutoff } },
        data: { sttStatus: "failed", analyzedAt: new Date() },
      });
      return { processed: 0, transcribed: 0, skipped: 0 };
    }

    await mkdir(UPLOADS_DIR, { recursive: true });
    let transcribed = 0;
    let skipped = 0;

    for (const msg of pending) {
      if (!msg.mediaFileId) {
        await this.markSkipped(msg.id);
        skipped += 1;
        continue;
      }

      // Per-sender rate limit to prevent voice flooding
      if (msg.senderTgId) {
        const hourAgo = new Date(Date.now() - 3_600_000);
        const recentFromSender = await this.prisma.groupMessage.count({
          where: {
            chatId: msg.chatId,
            senderTgId: msg.senderTgId,
            mediaType: "voice",
            sttStatus: "done",
            sentAt: { gte: hourAgo },
          },
        });
        if (recentFromSender >= MAX_VOICES_PER_SENDER_PER_HOUR) {
          await this.markSkipped(msg.id);
          skipped += 1;
          continue;
        }
      }

      const downloaded = await this.downloadTelegramVoice(msg.mediaFileId);
      if (!downloaded) {
        const ageMs = Date.now() - msg.createdAt.getTime();
        if (ageMs > STALE_PENDING_MINUTES * 60_000) {
          await this.prisma.groupMessage.update({
            where: { id: msg.id },
            data: { sttStatus: "failed", analyzedAt: new Date() },
          });
        }
        continue;
      }

      const diskName = `voice-${randomUUID()}.ogg`;
      const absPath = join(UPLOADS_DIR, diskName);
      const relPath = `/uploads/${diskName}`;
      await writeFile(absPath, downloaded);

      const res = await this.stt.transcribeFile(absPath, {
        title: msg.group.title,
        description: [msg.group.mahalla?.district?.name, msg.group.mahalla?.name]
          .filter(Boolean)
          .join(", "),
      });

      if (!res.ok) {
        await unlink(absPath).catch(() => undefined);
        const ageMs = Date.now() - msg.createdAt.getTime();
        if (ageMs > STALE_PENDING_MINUTES * 60_000) {
          await this.prisma.groupMessage.update({
            where: { id: msg.id },
            data: { sttStatus: "failed", analyzedAt: new Date() },
          });
        }
        continue;
      }

      if (!res.text || res.speechSeconds < 0.4) {
        await unlink(absPath).catch(() => undefined);
        await this.markSkipped(msg.id);
        skipped += 1;
        continue;
      }

      const durLabel = msg.mediaDuration ? ` (${formatSec(msg.mediaDuration)})` : "";
      const fullText = `[Ovozli xabar${durLabel}] ${res.text}`.slice(0, 2000);

      await this.prisma.groupMessage.update({
        where: { id: msg.id },
        data: {
          text: fullText,
          mediaPath: relPath,
          sttStatus: "done",
          // Leave analyzedAt = null so BOTH Signal AI and Unrest Radar analyze this voice transcript!
          analyzedAt: null,
        },
      });
      transcribed += 1;
      this.logger.log(
        `[VOICE_STT] chat=${msg.chatId} msg=${msg.messageId} lang=${res.lang ?? "uz"} speech=${res.speechSeconds.toFixed(1)}s time=${res.elapsedMs}ms len=${res.text.length}`,
      );
    }

    return { processed: pending.length, transcribed, skipped };
  }

  private async markSkipped(id: string): Promise<void> {
    await this.prisma.groupMessage
      .update({
        where: { id },
        data: { sttStatus: "skipped", analyzedAt: new Date() },
      })
      .catch(() => undefined);
  }

  private async downloadTelegramVoice(fileId: string): Promise<Buffer | null> {
    try {
      const gfRes = await fetch(`${TELEGRAM_API}/bot${env.botToken}/getFile`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file_id: fileId }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!gfRes.ok) return null;
      const gfJson = (await gfRes.json()) as {
        ok?: boolean;
        result?: { file_path?: string; file_size?: number };
      };
      if (!gfJson?.ok || !gfJson.result?.file_path) return null;
      if ((gfJson.result.file_size ?? 0) > MAX_VOICE_BYTES) return null;

      const dlRes = await fetch(
        `${TELEGRAM_API}/file/bot${env.botToken}/${gfJson.result.file_path}`,
        { signal: AbortSignal.timeout(25_000) },
      );
      if (!dlRes.ok) return null;
      const buf = Buffer.from(await dlRes.arrayBuffer());
      if (buf.length === 0 || buf.length > MAX_VOICE_BYTES) return null;
      return buf;
    } catch {
      return null;
    }
  }
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}
