import type { PrismaService } from "../../prisma/prisma.service";

type CachedEntry = {
  expiresAt: number;
  block: string;
};

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, CachedEntry>();

export function invalidateAiLessonsCache(): void {
  cache.clear();
}

function clip(s: string, max: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : clean.slice(0, max - 1) + "…";
}

/**
 * Loads recent real admin-corrected AI lessons (overrides + confirmed returns)
 * for the given category plus recent global overrides, formatted as a concise
 * few-shot guidance block so the AI immediately adapts and stops repeating
 * mistakes the provincial admin already corrected.
 */
export async function loadAiLessonsBlock(
  prisma: PrismaService,
  categoryId?: string | null,
): Promise<string> {
  const key = categoryId || "__global__";
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.block;

  try {
    const [catLessons, globalOverrides] = await Promise.all([
      categoryId
        ? prisma.aiReplyLesson.findMany({
            where: { categoryId },
            orderBy: { createdAt: "desc" },
            take: 6,
          })
        : Promise.resolve([]),
      prisma.aiReplyLesson.findMany({
        where: {
          adminAction: "approved_override",
          ...(categoryId ? { NOT: { categoryId } } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 4,
      }),
    ]);

    const seen = new Set<string>();
    const combined = [...catLessons, ...globalOverrides].filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });

    if (combined.length === 0) {
      cache.set(key, { expiresAt: now + CACHE_TTL_MS, block: "" });
      return "";
    }

    const lines = [
      "VILOYAT MA’MURI (ADMIN) O‘RGATGAN HAQIQIY MISOLLAR — BU TAJRIBADAN O‘RGAN VA XATONI TAKRORLAMA:",
    ];
    for (const item of combined.slice(0, 8)) {
      if (item.adminAction === "approved_override") {
        lines.push(
          `- [ADMIN TASDIQLADI — BU TURDAGI JAVOB TO‘G‘RI, QAYTARMA!] (${item.categoryName}) ` +
            `Murojaat: "${clip(item.appealSnippet, 110)}" | ` +
            `Javob: "${clip(item.executorReply, 180)}"` +
            (item.adminNote ? ` | Admin izohi: "${clip(item.adminNote, 90)}"` : ""),
        );
      } else {
        lines.push(
          `- [ADMIN QAYTARISHNI TASDIQLADI — BUNDAY JAVOBNI QAYTAR!] (${item.categoryName}) ` +
            `Murojaat: "${clip(item.appealSnippet, 110)}" | ` +
            `Javob: "${clip(item.executorReply, 160)}" | Sabab: "${clip(item.aiReason, 100)}"`,
        );
      }
    }

    const block = lines.join("\n");
    cache.set(key, { expiresAt: now + CACHE_TTL_MS, block });
    return block;
  } catch {
    return "";
  }
}
