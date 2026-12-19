import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../../prisma/prisma.service";
import { HOURS, disputed, freshOutage, utilityMatch, type Domain } from "./ai/andijon";

export const reportSelect = { id: true, text: true, senderTgId: true, sentAt: true } as const;
export function tally(reports: { id: string; text: string; senderTgId: string | null; sentAt: Date }[]) {
  if (reports.length < 2) return null;
  const preview = reports.slice(-3).map(({ id, text, sentAt }) => ({ id, text, sentAt }));
  return {
    messages: reports.length,
    people: new Set(reports.map((r) => r.senderTgId).filter(Boolean)).size,
    first: reports[0].sentAt,
    last: reports[reports.length - 1].sentAt,
    preview,
  };
}

export async function recordUtility(
  db: PrismaService,
  domain: Domain,
  categoryName: string,
  data: Prisma.GroupSignalUncheckedCreateInput,
  text: string,
) {
  const { chatId, categoryId, messageId } = data;
  if (!categoryId || !messageId || !(data.sentAt instanceof Date)) throw Error("Missing utility source");
  const sentAt = data.sentAt;
  return db.$transaction(async (tx) => {
    // Serialize competing batches for this group and service, even before the first row exists.
    const lock = chatId + ":" + domain;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${lock},0))`;
    const prior = await tx.utilityReport.findUnique({
      where: { chatId_messageId_domain: { chatId, messageId, domain } },
    });
    if (prior) return { created: false, id: prior.signalId, alert: null };
    const cutoff = new Date(+sentAt - HOURS[domain] * 3600000);
    const candidates = await tx.groupSignal.findMany({
      where: {
        chatId,
        categoryId,
        OR: [
          { status: { in: ["new", "dismiss_pending"] } },
          { status: "attached", issue: { status: { in: ["new", "in_progress"] } } },
          {
            status: "attached",
            issue: {
              status: "resolved",
              OR: [
                { groupReplySentAt: { gt: cutoff } },
                { groupReplySentAt: null, reviewedAt: { gt: cutoff } },
                { groupReplySentAt: null, signalGroupKey: { not: null } },
                { operatorTask: "recheck" },
              ],
            },
          },
        ],
      },
      select: {
        _count: { select: { reports: true } },
        id: true,
        utilityKind: true,
        summary: true,
        messageId: true,
        originalText: true,
        senderTgId: true,
        sentAt: true,
        issue: {
          select: {
            id: true,
            status: true,
            groupReplySentAt: true,
            assigneeId: true,
            publicNo: true,
            operatorTask: true,
            citizenVerifyStatus: true,
            signalGroupKey: true,
            reviewedAt: true,
            mahalla: { select: { districtId: true } },
          },
        },
      },
      orderBy: [{ sentAt: "desc" }, { createdAt: "desc" }],
    });
    // A prepared answer can still be waiting on another department.
    const keys = candidates.flatMap(({ issue: i }) =>
      i?.status === "resolved" &&
      !i.groupReplySentAt &&
      i.signalGroupKey &&
      i.reviewedAt &&
      i.reviewedAt <= cutoff
        ? [i.signalGroupKey]
        : [],
    );
    const waiting = new Set<string | null>();
    if (keys.length) {
      for (const s of await tx.groupSignal.findMany({
        where: {
          groupKey: { in: keys },
          OR: [
            { status: { in: ["new", "dismiss_pending"] } },
            { status: "attached", issue: { status: { in: ["new", "in_progress"] } } },
          ],
        },
        select: { groupKey: true },
      }))
        waiting.add(s.groupKey);
    }
    const compatible = candidates
      .filter(
        ({ issue: i }) =>
          !i ||
          i.status !== "resolved" ||
          i.groupReplySentAt ||
          (i.reviewedAt && i.reviewedAt > cutoff) ||
          waiting.has(i.signalGroupKey),
      )
      .filter(
        (s) =>
          s.utilityKind === domain ||
          (!s.utilityKind && utilityMatch(categoryName, s.originalText ?? s.summary, s.summary) === domain),
      );
    const active = compatible.filter((s) => s.issue?.status !== "resolved");
    const match =
      active.find((s) => s.issue) ||
      active[0] ||
      compatible.find((s) => {
        const replied = s.issue?.groupReplySentAt;
        if (!replied || +sentAt <= +replied) return true;
        return !freshOutage(text) && (+replied > +cutoff || s.issue?.operatorTask === "recheck");
      });
    const source = { chatId, messageId, domain, text, sentAt, senderTgId: data.senderTgId ?? null };
    if (!match) {
      const row = await tx.groupSignal.create({
        data: { ...data, utilityKind: domain, messageCount: 1, reports: { create: source } },
        select: { id: true },
      });
      return { created: true, id: row.id, alert: null };
    }
    if (!match._count.reports && match.messageId && match.sentAt && match.messageId !== messageId) {
      const first = await tx.groupMessage.findUnique({
        where: { chatId_messageId: { chatId, messageId: match.messageId } },
        select: { text: true },
      });
      await tx.utilityReport.createMany({
        skipDuplicates: true,
        data: [
          {
            chatId,
            messageId: match.messageId,
            signalId: match.id,
            domain,
            senderTgId: match.senderTgId,
            sentAt: match.sentAt,
            text: first?.text ?? match.originalText ?? match.summary,
          },
        ],
      });
    }
    await tx.utilityReport.create({ data: { ...source, signalId: match.id } });
    const count = await tx.utilityReport.count({ where: { signalId: match.id } });
    await tx.groupSignal.update({
      where: { id: match.id },
      data: {
        utilityKind: domain,
        messageCount: count,
        ...(data.severity === "high" ? { severity: "high" } : {}),
      },
    });
    const issue = match.issue;
    if (
      issue?.status === "resolved" &&
      issue.groupReplySentAt &&
      +sentAt > +issue.groupReplySentAt &&
      !issue.operatorTask &&
      issue.citizenVerifyStatus !== "confirmed" &&
      issue.citizenVerifyStatus !== "admin_closed" &&
      disputed(text)
    ) {
      const pending = await tx.issue.updateMany({
        where: {
          id: issue.id,
          operatorTask: null,
          status: "resolved",
          groupReplySentAt: issue.groupReplySentAt,
          OR: [
            { citizenVerifyStatus: null },
            { citizenVerifyStatus: { notIn: ["confirmed", "admin_closed"] } },
          ],
        },
        data: {
          operatorTask: "recheck",
          operatorToken: randomUUID(),
          operatorReason: text,
          operatorRequestedAt: new Date(),
        },
      });
      if (pending.count) return { created: false, id: match.id, alert: issue };
    }
    return { created: false, id: match.id, alert: null };
  });
}
