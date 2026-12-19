import { createHash } from "node:crypto";
import type { PrismaService } from "../../prisma/prisma.service";
import { normalizeForRepeatCheck } from "./group-reply";

/** Fixed 24-hour validity for admin-approved shared texts and shared proof files. */
export const SHARED_REPLY_TTL_MS = 24 * 60 * 60 * 1000;

export function textFingerprint(text: string | null | undefined): string | null {
  if (!text) return null;
  const norm = normalizeForRepeatCheck(text).trim();
  if (norm.length < 12) return null;
  return createHash("sha256").update(norm).digest("hex");
}

export interface SharedWhitelistMatch {
  textApproved: boolean;
  textAllowsWithoutProof: boolean;
  approvedFileHashes: Set<string>;
  hasApprovedFile: boolean;
}

export async function checkSharedWhitelist(
  prisma: PrismaService,
  input: {
    rawText?: string | null;
    polishedText?: string | null;
    fileHashes?: Array<string | null | undefined>;
  },
): Promise<SharedWhitelistMatch> {
  const textHashes = Array.from(
    new Set(
      [textFingerprint(input.rawText), textFingerprint(input.polishedText)].filter(
        (h): h is string => Boolean(h),
      ),
    ),
  );
  const cleanFileHashes = Array.from(
    new Set(
      (input.fileHashes ?? [])
        .map((h) => (typeof h === "string" ? h.trim() : ""))
        .filter((h) => h.length >= 16),
    ),
  );

  if (textHashes.length === 0 && cleanFileHashes.length === 0) {
    return {
      textApproved: false,
      textAllowsWithoutProof: false,
      approvedFileHashes: new Set(),
      hasApprovedFile: false,
    };
  }

  const now = new Date();
  const orConditions: Array<{ kind: string; fingerprint: { in: string[] } }> = [];
  if (textHashes.length > 0) {
    orConditions.push({ kind: "text", fingerprint: { in: textHashes } });
  }
  if (cleanFileHashes.length > 0) {
    orConditions.push({ kind: "file", fingerprint: { in: cleanFileHashes } });
  }

  const rows = await prisma.approvedSharedReply.findMany({
    where: {
      expiresAt: { gt: now },
      OR: orConditions,
    },
    select: {
      kind: true,
      fingerprint: true,
      allowWithoutProof: true,
    },
  });

  let textApproved = false;
  let textAllowsWithoutProof = false;
  const approvedFileHashes = new Set<string>();

  for (const row of rows) {
    if (row.kind === "text") {
      textApproved = true;
      if (row.allowWithoutProof) textAllowsWithoutProof = true;
    } else if (row.kind === "file") {
      approvedFileHashes.add(row.fingerprint);
    }
  }

  return {
    textApproved,
    textAllowsWithoutProof,
    approvedFileHashes,
    hasApprovedFile: approvedFileHashes.size > 0,
  };
}

export async function isFileSharedWhitelisted(
  prisma: PrismaService,
  sha256?: string | null,
): Promise<boolean> {
  const clean = sha256?.trim();
  if (!clean || clean.length < 16) return false;
  const row = await prisma.approvedSharedReply.findFirst({
    where: {
      kind: "file",
      fingerprint: clean,
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });
  return Boolean(row);
}

export async function registerSharedWhitelist(
  prisma: PrismaService,
  input: {
    adminUserId: string;
    adminUserName: string;
    sourceIssueId: string;
    sourcePublicNo: string;
    texts: Array<string | null | undefined>;
    files: Array<{ sha256?: string | null; originalName?: string | null; kind?: string | null }>;
    allowWithoutProof: boolean;
  },
): Promise<{
  textFingerprints: Set<string>;
  fileHashes: Set<string>;
  expiresAt: Date;
}> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SHARED_REPLY_TTL_MS);

  const textEntries = new Map<string, string>();
  for (const raw of input.texts) {
    const fp = textFingerprint(raw);
    if (fp && !textEntries.has(fp)) {
      textEntries.set(fp, (raw ?? "").trim().replace(/\s+/g, " ").slice(0, 220));
    }
  }

  const fileEntries = new Map<string, string>();
  for (const f of input.files) {
    const hash = f.sha256?.trim();
    if (hash && hash.length >= 16 && !fileEntries.has(hash)) {
      const label = f.originalName?.trim() || (f.kind === "document" ? "Hujjat (PDF)" : f.kind === "video" ? "Video dalil" : "Rasm / Grafik");
      fileEntries.set(hash, label.slice(0, 220));
    }
  }

  for (const [fingerprint, preview] of textEntries.entries()) {
    await prisma.approvedSharedReply.upsert({
      where: { kind_fingerprint: { kind: "text", fingerprint } },
      create: {
        kind: "text",
        fingerprint,
        preview,
        allowWithoutProof: input.allowWithoutProof,
        sourceIssueId: input.sourceIssueId,
        sourcePublicNo: input.sourcePublicNo,
        approvedById: input.adminUserId,
        approvedByName: input.adminUserName,
        expiresAt,
      },
      update: {
        preview,
        allowWithoutProof: input.allowWithoutProof,
        sourceIssueId: input.sourceIssueId,
        sourcePublicNo: input.sourcePublicNo,
        approvedById: input.adminUserId,
        approvedByName: input.adminUserName,
        expiresAt,
      },
    });
  }

  for (const [fingerprint, preview] of fileEntries.entries()) {
    await prisma.approvedSharedReply.upsert({
      where: { kind_fingerprint: { kind: "file", fingerprint } },
      create: {
        kind: "file",
        fingerprint,
        preview,
        allowWithoutProof: false,
        sourceIssueId: input.sourceIssueId,
        sourcePublicNo: input.sourcePublicNo,
        approvedById: input.adminUserId,
        approvedByName: input.adminUserName,
        expiresAt,
      },
      update: {
        preview,
        sourceIssueId: input.sourceIssueId,
        sourcePublicNo: input.sourcePublicNo,
        approvedById: input.adminUserId,
        approvedByName: input.adminUserName,
        expiresAt,
      },
    });
  }

  return {
    textFingerprints: new Set(textEntries.keys()),
    fileHashes: new Set(fileEntries.keys()),
    expiresAt,
  };
}
