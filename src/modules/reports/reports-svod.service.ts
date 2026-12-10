import { BadRequestException, ForbiddenException, Injectable } from "@nestjs/common";
import { IssueStatus, SignalSeverity, SignalStatus } from "@prisma/client";
import ExcelJS from "exceljs";

import type { RequestUser } from "../../common/decorators";
import { PrismaService } from "../../prisma/prisma.service";
import type { ExportResult } from "./reports-export.service";
import type { SvodQuery } from "./dto/reports.dto";

const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
const MS_PER_DAY = 86_400_000;

const C_BANNER_BG = "FF0F172A";
const C_SUBTITLE_BG = "FFF1F5F9";
const C_SECTION_BG = "FF334155";
const C_HEADER_BG = "FF1E293B";
const C_ZEBRA_BG = "FFF8FAFC";
const C_TOTAL_BG = "FFE2E8F0";
const C_BORDER = "FFCBD5E1";
const C_BORDER_DARK = "FF64748B";
const C_TEXT_DARK = "FF0F172A";
const C_TEXT_MUTED = "FF334155";
const C_WHITE = "FFFFFFFF";

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: C_BORDER } },
  left: { style: "thin", color: { argb: C_BORDER } },
  bottom: { style: "thin", color: { argb: C_BORDER } },
  right: { style: "thin", color: { argb: C_BORDER } },
};

const TOTAL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "medium", color: { argb: C_BORDER_DARK } },
  left: { style: "thin", color: { argb: C_BORDER } },
  bottom: { style: "medium", color: { argb: C_HEADER_BG } },
  right: { style: "thin", color: { argb: C_BORDER } },
};

const STATUS_UZ: Record<IssueStatus, string> = {
  new: "Yangi",
  in_progress: "Jarayonda",
  resolved: "Hal qilindi",
  rejected: "Rad etildi",
};

interface MetricsBucket {
  issuesTotal: number;
  issuesResolved: number;
  issuesOpen: number;
  issuesOverdue: number;
  issuesRejected: number;
  issuesRejectPending: number;
  signalsTotal: number;
  signalsNew: number;
  signalsHigh: number;
  signalsAttached: number;
  signalsDismissPending: number;
  signalsDismissed: number;
}

const emptyBucket = (): MetricsBucket => ({
  issuesTotal: 0,
  issuesResolved: 0,
  issuesOpen: 0,
  issuesOverdue: 0,
  issuesRejected: 0,
  issuesRejectPending: 0,
  signalsTotal: 0,
  signalsNew: 0,
  signalsHigh: 0,
  signalsAttached: 0,
  signalsDismissPending: 0,
  signalsDismissed: 0,
});

const resolveRateOf = (b: MetricsBucket): number => {
  const denom = b.issuesTotal - b.issuesRejected;
  return denom > 0 ? b.issuesResolved / denom : 0;
};

const pad2 = (n: number): string => String(n).padStart(2, "0");

const formatTashkentDate = (d: Date): string => {
  const t = new Date(d.getTime() + TASHKENT_OFFSET_MS);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
};

const formatTashkentDateTime = (d: Date): string => {
  const t = new Date(d.getTime() + TASHKENT_OFFSET_MS);
  return `${pad2(t.getUTCDate())}.${pad2(t.getUTCMonth() + 1)}.${t.getUTCFullYear()} ${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
};

const parseBound = (raw: string | undefined, endOfDay: boolean): Date | undefined => {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+05:00`)
    : new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException("Sana formati noto'g'ri (YYYY-MM-DD)");
  }
  return parsed;
};

const colLetter = (index1: number): string => {
  let n = index1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
};

@Injectable()
export class ReportsSvodService {
  constructor(private readonly prisma: PrismaService) {}

  assertAllowed(user: RequestUser): void {
    const allowed = (process.env.SVOD_ALLOWED_USERNAMES ?? "owner,x_user")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const uname = (user.username ?? "").trim().toLowerCase();
    if (user.role === "owner" || allowed.includes(uname)) {
      return;
    }
    throw new ForbiddenException("Svod hisobotini yuklab olish huquqi yo'q");
  }

  async generate(query: SvodQuery): Promise<ExportResult> {
    const fromDate = parseBound(query.from, false);
    const toDate = parseBound(query.to, true);
    if (fromDate && toDate && fromDate > toDate) {
      throw new BadRequestException("Boshlanish sanasi tugash sanasidan katta bo'lmasligi kerak");
    }

    const createdAtFilter =
      fromDate || toDate
        ? {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          }
        : undefined;

    const now = new Date();
    const periodLabel =
      query.from && query.to
        ? `${query.from} — ${query.to}`
        : query.from
          ? `${query.from} dan`
          : query.to
            ? `${query.to} gacha`
            : "Barcha davr";
    const generatedAt = `${formatTashkentDateTime(now)} (Toshkent)`;

    const [districts, categories, assignees, issues, signals] = await Promise.all([
      this.prisma.district.findMany({
        where: { isArchived: false },
        select: { id: true, name: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.issueCategory.findMany({
        where: { isActive: true },
        select: { id: true, name: true, orgName: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.districtAssignee.findMany({
        where: { isActive: true },
        select: {
          districtId: true,
          categoryId: true,
          user: { select: { firstName: true, lastName: true, username: true } },
        },
      }),
      this.prisma.issue.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        select: {
          id: true,
          publicNo: true,
          status: true,
          dueAt: true,
          rejectPending: true,
          categoryId: true,
          category: { select: { name: true } },
          mahalla: {
            select: {
              name: true,
              districtId: true,
              district: { select: { name: true } },
            },
          },
          assignee: { select: { firstName: true, lastName: true } },
        },
      }),
      this.prisma.groupSignal.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        select: {
          id: true,
          status: true,
          severity: true,
          categoryId: true,
          group: { select: { mahalla: { select: { districtId: true } } } },
        },
      }),
    ]);

    const byDistrict = new Map<string, MetricsBucket>();
    for (const d of districts) byDistrict.set(d.id, emptyBucket());

    const byCategory = new Map<string, MetricsBucket>();
    for (const c of categories) byCategory.set(c.id, emptyBucket());

    const byPair = new Map<string, MetricsBucket>();
    for (const d of districts) {
      for (const c of categories) {
        byPair.set(`${d.id}::${c.id}`, emptyBucket());
      }
    }

    const assigneeMap = new Map<string, string>();
    for (const a of assignees) {
      const full = `${a.user.firstName} ${a.user.lastName}`.trim() || a.user.username;
      assigneeMap.set(`${a.districtId}::${a.categoryId}`, full);
    }

    const applyIssue = (bucket: MetricsBucket | undefined, status: IssueStatus, isOverdue: boolean, rejectPending: boolean) => {
      if (!bucket) return;
      bucket.issuesTotal++;
      if (status === IssueStatus.resolved) bucket.issuesResolved++;
      else if (status === IssueStatus.rejected) bucket.issuesRejected++;
      else {
        bucket.issuesOpen++;
        if (isOverdue) bucket.issuesOverdue++;
      }
      if (rejectPending && (status === IssueStatus.new || status === IssueStatus.in_progress)) {
        bucket.issuesRejectPending++;
      }
    };

    const applySignal = (bucket: MetricsBucket | undefined, status: SignalStatus, severity: SignalSeverity) => {
      if (!bucket) return;
      bucket.signalsTotal++;
      if (status === SignalStatus.new) bucket.signalsNew++;
      else if (status === SignalStatus.attached) bucket.signalsAttached++;
      else if (status === SignalStatus.dismiss_pending) bucket.signalsDismissPending++;
      else if (status === SignalStatus.dismissed) bucket.signalsDismissed++;
      if (severity === SignalSeverity.high && status === SignalStatus.new) {
        bucket.signalsHigh++;
      }
    };

    let unmappedIssues = 0;
    let unmappedSignals = 0;

    interface OverdueRow {
      publicNo: string;
      districtName: string;
      mahallaName: string;
      categoryName: string;
      assigneeName: string;
      dueAt: Date;
      overdueDays: number;
      statusLabel: string;
    }
    const overdueRows: OverdueRow[] = [];

    for (const issue of issues) {
      const isOpen = issue.status === IssueStatus.new || issue.status === IssueStatus.in_progress;
      const isOverdue = isOpen && Boolean(issue.dueAt && issue.dueAt.getTime() < now.getTime());
      const dId = issue.mahalla?.districtId ?? null;
      if (!dId) unmappedIssues++;

      applyIssue(dId ? byDistrict.get(dId) : undefined, issue.status, isOverdue, issue.rejectPending);
      applyIssue(byCategory.get(issue.categoryId), issue.status, isOverdue, issue.rejectPending);
      if (dId) {
        applyIssue(byPair.get(`${dId}::${issue.categoryId}`), issue.status, isOverdue, issue.rejectPending);
      }

      if (isOverdue && issue.dueAt) {
        const overdueDays = Math.max(1, Math.ceil((now.getTime() - issue.dueAt.getTime()) / MS_PER_DAY));
        overdueRows.push({
          publicNo: issue.publicNo,
          districtName: issue.mahalla?.district?.name ?? "Hududi belgilanmagan",
          mahallaName: issue.mahalla?.name ?? "—",
          categoryName: issue.category.name,
          assigneeName: issue.assignee
            ? `${issue.assignee.firstName} ${issue.assignee.lastName}`.trim()
            : "—",
          dueAt: issue.dueAt,
          overdueDays,
          statusLabel: STATUS_UZ[issue.status],
        });
      }
    }

    for (const sig of signals) {
      const dId = sig.group.mahalla?.districtId ?? null;
      if (!dId) unmappedSignals++;
      applySignal(dId ? byDistrict.get(dId) : undefined, sig.status, sig.severity);
      if (sig.categoryId) {
        applySignal(byCategory.get(sig.categoryId), sig.status, sig.severity);
      }
      if (dId && sig.categoryId) {
        applySignal(byPair.get(`${dId}::${sig.categoryId}`), sig.status, sig.severity);
      }
    }

    overdueRows.sort(
      (a, b) => b.overdueDays - a.overdueDays || a.dueAt.getTime() - b.dueAt.getTime(),
    );

    const wb = new ExcelJS.Workbook();
    wb.creator = "E-Murojaat";
    wb.created = now;

    // ── Sheet 1: Hududlar ─────────────────────────────────────────
    const districtRows = districts
      .map((d) => ({ district: d, m: byDistrict.get(d.id) ?? emptyBucket() }))
      .sort((a, b) => {
        const diff = resolveRateOf(b.m) - resolveRateOf(a.m);
        if (Math.abs(diff) > 1e-9) return diff;
        if (b.m.issuesTotal !== a.m.issuesTotal) return b.m.issuesTotal - a.m.issuesTotal;
        return a.district.name.localeCompare(b.district.name, "uz");
      });

    this.buildDistrictsSheet(wb, districtRows, periodLabel, generatedAt, unmappedIssues, unmappedSignals);

    // ── Sheet 2: Yo'nalishlar ─────────────────────────────────────
    const categoryRows = categories
      .map((c) => ({ category: c, m: byCategory.get(c.id) ?? emptyBucket() }))
      .sort((a, b) => {
        const diff = resolveRateOf(b.m) - resolveRateOf(a.m);
        if (Math.abs(diff) > 1e-9) return diff;
        if (b.m.issuesTotal !== a.m.issuesTotal) return b.m.issuesTotal - a.m.issuesTotal;
        return a.category.name.localeCompare(b.category.name, "uz");
      });

    this.buildCategoriesSheet(wb, categoryRows, periodLabel, generatedAt);

    // ── Sheet 3: Hudud × Yo'nalish ────────────────────────────────
    this.buildMatrixSheet(wb, districts, categories, byPair, assigneeMap, periodLabel, generatedAt);

    // ── Sheet 4: Muddati o'tganlar ────────────────────────────────
    this.buildOverdueSheet(wb, overdueRows, periodLabel, generatedAt);

    const raw = await wb.xlsx.writeBuffer();
    const file = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);

    return {
      filename: `e-murojaat-svod-${formatTashkentDate(now)}.xlsx`,
      file,
    };
  }

  private setupBanner(
    ws: ExcelJS.Worksheet,
    colCount: number,
    title: string,
    periodLabel: string,
    generatedAt: string,
    extraNote?: string,
  ): void {
    const lastCol = colLetter(colCount);
    ws.pageSetup = {
      paperSize: 9,
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 },
    };

    ws.mergeCells(`A1:${lastCol}1`);
    const r1 = ws.getRow(1);
    r1.height = 28;
    const c1 = ws.getCell("A1");
    c1.value = title;
    c1.font = { name: "Calibri", size: 13, bold: true, color: { argb: C_WHITE } };
    c1.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_BANNER_BG } };
    c1.alignment = { vertical: "middle", horizontal: "left", indent: 1 };

    ws.mergeCells(`A2:${lastCol}2`);
    const r2 = ws.getRow(2);
    r2.height = 20;
    const c2 = ws.getCell("A2");
    c2.value = `Davr: ${periodLabel}   |   Shakllantirilgan: ${generatedAt}${extraNote ? `   |   ${extraNote}` : ""}`;
    c2.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: C_TEXT_MUTED } };
    c2.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SUBTITLE_BG } };
    c2.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    c2.border = { bottom: { style: "thin", color: { argb: C_BORDER } } };

    ws.getRow(3).height = 8;
  }

  private styleSectionGroups(
    ws: ExcelJS.Worksheet,
    rowIdx: number,
    groups: Array<{ from: number; to: number; label: string }>,
  ): void {
    const row = ws.getRow(rowIdx);
    row.height = 22;
    for (const g of groups) {
      if (g.to > g.from) {
        ws.mergeCells(rowIdx, g.from, rowIdx, g.to);
      }
      for (let col = g.from; col <= g.to; col++) {
        const cell = row.getCell(col);
        if (col === g.from) cell.value = g.label;
        cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: C_WHITE } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_SECTION_BG } };
        cell.alignment = { vertical: "middle", horizontal: "center" };
        cell.border = {
          top: { style: "thin", color: { argb: C_HEADER_BG } },
          left: { style: "thin", color: { argb: C_HEADER_BG } },
          bottom: { style: "thin", color: { argb: C_HEADER_BG } },
          right: { style: "thin", color: { argb: C_HEADER_BG } },
        };
      }
    }
  }

  private styleHeaders(ws: ExcelJS.Worksheet, rowIdx: number, headers: string[]): void {
    const row = ws.getRow(rowIdx);
    row.height = 30;
    headers.forEach((h, i) => {
      const cell = row.getCell(i + 1);
      cell.value = h;
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: C_WHITE } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_HEADER_BG } };
      cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      cell.border = {
        top: { style: "thin", color: { argb: C_SECTION_BG } },
        left: { style: "thin", color: { argb: C_SECTION_BG } },
        bottom: { style: "medium", color: { argb: C_BANNER_BG } },
        right: { style: "thin", color: { argb: C_SECTION_BG } },
      };
    });
    ws.views = [{ state: "frozen", ySplit: rowIdx }];
    ws.autoFilter = {
      from: { row: rowIdx, column: 1 },
      to: { row: rowIdx, column: headers.length },
    };
  }

  private styleDataRow(
    row: ExcelJS.Row,
    colCount: number,
    zebra: boolean,
    opts: { leftCols: number[]; centerCols: number[]; pctCols: number[]; intCols: number[] },
  ): void {
    row.height = 20;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.font = { name: "Calibri", size: 10, color: { argb: C_TEXT_DARK } };
      if (zebra) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_ZEBRA_BG } };
      }
      cell.border = THIN_BORDER;
      if (opts.centerCols.includes(c)) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else if (opts.leftCols.includes(c)) {
        cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      } else {
        cell.alignment = { vertical: "middle", horizontal: "right" };
      }
      if (opts.pctCols.includes(c)) {
        cell.numFmt = "0.0%";
      } else if (opts.intCols.includes(c)) {
        cell.numFmt = "#,##0";
      }
    }
  }

  private styleTotalRow(
    row: ExcelJS.Row,
    colCount: number,
    opts: { leftCols: number[]; centerCols: number[]; pctCols: number[]; intCols: number[] },
  ): void {
    row.height = 23;
    for (let c = 1; c <= colCount; c++) {
      const cell = row.getCell(c);
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: C_TEXT_DARK } };
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: C_TOTAL_BG } };
      cell.border = TOTAL_BORDER;
      if (opts.centerCols.includes(c)) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else if (opts.leftCols.includes(c)) {
        cell.alignment = { vertical: "middle", horizontal: "left" };
      } else {
        cell.alignment = { vertical: "middle", horizontal: "right" };
      }
      if (opts.pctCols.includes(c)) {
        cell.numFmt = "0.0%";
      } else if (opts.intCols.includes(c)) {
        cell.numFmt = "#,##0";
      }
    }
  }

  private buildDistrictsSheet(
    wb: ExcelJS.Workbook,
    rows: Array<{ district: { id: string; name: string }; m: MetricsBucket }>,
    periodLabel: string,
    generatedAt: string,
    unmappedIssues: number,
    unmappedSignals: number,
  ): void {
    const ws = wb.addWorksheet("Hududlar");
    const colCount = 15;
    this.setupBanner(
      ws,
      colCount,
      "ANDIJON VILOYATI — HUDUDLAR KESIMIDA E-MUROJAAT SVOD HISOBOTI",
      periodLabel,
      generatedAt,
      "Ijro % = Hal qilindi / (Jami - Rad etildi)",
    );
    this.styleSectionGroups(ws, 4, [
      { from: 1, to: 2, label: "Hudud" },
      { from: 3, to: 9, label: "Murojaatlar" },
      { from: 10, to: 15, label: "Signallar" },
    ]);
    this.styleHeaders(ws, 5, [
      "№",
      "Hudud (Tuman / Shahar)",
      "Jami",
      "Hal qilindi",
      "Ochiq",
      "Muddati o'tgan",
      "Rad etildi",
      "Tasdiqlashda",
      "Ijro %",
      "Jami signal",
      "Yangi",
      "Yuqori jiddiylik",
      "Murojaatga aylangan",
      "Tasdiqlashda",
      "Muammo emas",
    ]);

    const widths = [5, 26, 10, 12, 10, 13, 11, 13, 11, 12, 10, 14, 15, 13, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 6;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2],
      pctCols: [9],
      intCols: [3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15],
    };

    rows.forEach(({ district, m }, idx) => {
      const r = startRow + idx;
      const row = ws.getRow(r);
      row.values = [
        idx + 1,
        district.name,
        m.issuesTotal,
        m.issuesResolved,
        m.issuesOpen,
        m.issuesOverdue,
        m.issuesRejected,
        m.issuesRejectPending,
        { formula: `IF((C${r}-G${r})>0,D${r}/(C${r}-G${r}),0)`, result: resolveRateOf(m) },
        m.signalsTotal,
        m.signalsNew,
        m.signalsHigh,
        m.signalsAttached,
        m.signalsDismissPending,
        m.signalsDismissed,
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts);
    });

    const endRow = startRow + rows.length - 1;
    const totalRowIdx = endRow + 1;
    const tot = ws.getRow(totalRowIdx);
    const sumFormula = (col: string) =>
      rows.length > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})` } : 0;

    tot.values = [
      "",
      "JAMI",
      sumFormula("C"),
      sumFormula("D"),
      sumFormula("E"),
      sumFormula("F"),
      sumFormula("G"),
      sumFormula("H"),
      { formula: `IF((C${totalRowIdx}-G${totalRowIdx})>0,D${totalRowIdx}/(C${totalRowIdx}-G${totalRowIdx}),0)` },
      sumFormula("J"),
      sumFormula("K"),
      sumFormula("L"),
      sumFormula("M"),
      sumFormula("N"),
      sumFormula("O"),
    ];
    this.styleTotalRow(tot, colCount, styleOpts);

    if (unmappedIssues > 0 || unmappedSignals > 0) {
      const noteIdx = totalRowIdx + 2;
      ws.mergeCells(`A${noteIdx}:O${noteIdx}`);
      const nc = ws.getCell(`A${noteIdx}`);
      nc.value = `Izoh: Hududi belgilanmagan (yuqoridagi hududlarga kirmagan) yozuvlar — murojaatlar: ${unmappedIssues} ta, signallar: ${unmappedSignals} ta.`;
      nc.font = { name: "Calibri", size: 9, italic: true, color: { argb: C_TEXT_MUTED } };
    }
  }

  private buildCategoriesSheet(
    wb: ExcelJS.Workbook,
    rows: Array<{ category: { id: string; name: string; orgName: string | null }; m: MetricsBucket }>,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const ws = wb.addWorksheet("Yo'nalishlar");
    const colCount = 16;
    this.setupBanner(
      ws,
      colCount,
      "ANDIJON VILOYATI — YO'NALISHLAR (ISHCHI GURUHLAR) KESIMIDA SVOD",
      periodLabel,
      generatedAt,
      "Ijro % = Hal qilindi / (Jami - Rad etildi)",
    );
    this.styleSectionGroups(ws, 4, [
      { from: 1, to: 3, label: "Yo'nalish va mas'ul tashkilot" },
      { from: 4, to: 10, label: "Murojaatlar" },
      { from: 11, to: 16, label: "Signallar" },
    ]);
    this.styleHeaders(ws, 5, [
      "№",
      "Yo'nalish",
      "Tashkilot",
      "Jami",
      "Hal qilindi",
      "Ochiq",
      "Muddati o'tgan",
      "Rad etildi",
      "Tasdiqlashda",
      "Ijro %",
      "Jami signal",
      "Yangi",
      "Yuqori jiddiylik",
      "Murojaatga aylangan",
      "Tasdiqlashda",
      "Muammo emas",
    ]);

    const widths = [5, 30, 36, 10, 12, 10, 13, 11, 13, 11, 12, 10, 14, 15, 13, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 6;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2, 3],
      pctCols: [10],
      intCols: [4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16],
    };

    rows.forEach(({ category, m }, idx) => {
      const r = startRow + idx;
      const row = ws.getRow(r);
      row.values = [
        idx + 1,
        category.name,
        category.orgName ?? "—",
        m.issuesTotal,
        m.issuesResolved,
        m.issuesOpen,
        m.issuesOverdue,
        m.issuesRejected,
        m.issuesRejectPending,
        { formula: `IF((D${r}-H${r})>0,E${r}/(D${r}-H${r}),0)`, result: resolveRateOf(m) },
        m.signalsTotal,
        m.signalsNew,
        m.signalsHigh,
        m.signalsAttached,
        m.signalsDismissPending,
        m.signalsDismissed,
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts);
    });

    const endRow = startRow + rows.length - 1;
    const totalRowIdx = endRow + 1;
    const tot = ws.getRow(totalRowIdx);
    const sumFormula = (col: string) =>
      rows.length > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})` } : 0;

    tot.values = [
      "",
      "JAMI",
      "",
      sumFormula("D"),
      sumFormula("E"),
      sumFormula("F"),
      sumFormula("G"),
      sumFormula("H"),
      sumFormula("I"),
      { formula: `IF((D${totalRowIdx}-H${totalRowIdx})>0,E${totalRowIdx}/(D${totalRowIdx}-H${totalRowIdx}),0)` },
      sumFormula("K"),
      sumFormula("L"),
      sumFormula("M"),
      sumFormula("N"),
      sumFormula("O"),
      sumFormula("P"),
    ];
    this.styleTotalRow(tot, colCount, styleOpts);
  }

  private buildMatrixSheet(
    wb: ExcelJS.Workbook,
    districts: Array<{ id: string; name: string }>,
    categories: Array<{ id: string; name: string; orgName: string | null }>,
    byPair: Map<string, MetricsBucket>,
    assigneeMap: Map<string, string>,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const ws = wb.addWorksheet("Hudud × Yo'nalish");
    const colCount = 15;
    this.setupBanner(
      ws,
      colCount,
      `HUDUD × YO'NALISH KESIMIDA BATAFSIL MATRITSA (${districts.length} × ${categories.length} = ${districts.length * categories.length})`,
      periodLabel,
      generatedAt,
    );
    this.styleSectionGroups(ws, 4, [
      { from: 1, to: 5, label: "Hudud, yo'nalish va mas'ul ijrochi" },
      { from: 6, to: 11, label: "Murojaatlar" },
      { from: 12, to: 15, label: "Signallar" },
    ]);
    this.styleHeaders(ws, 5, [
      "№",
      "Hudud",
      "Yo'nalish",
      "Tashkilot",
      "Ijrochi (Kuzatuvchi)",
      "Jami",
      "Hal qilindi",
      "Ochiq",
      "Muddati o'tgan",
      "Rad etildi",
      "Ijro %",
      "Yangi",
      "Murojaatga aylangan",
      "Muammo emas",
      "Tasdiqlashda",
    ]);

    const widths = [5, 22, 26, 30, 24, 9, 11, 9, 13, 10, 10, 9, 15, 13, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 6;
    const styleOpts = {
      centerCols: [1],
      leftCols: [2, 3, 4, 5],
      pctCols: [11],
      intCols: [6, 7, 8, 9, 10, 12, 13, 14, 15],
    };

    let idx = 0;
    for (const d of districts) {
      for (const c of categories) {
        const key = `${d.id}::${c.id}`;
        const m = byPair.get(key) ?? emptyBucket();
        const r = startRow + idx;
        const row = ws.getRow(r);
        row.values = [
          idx + 1,
          d.name,
          c.name,
          c.orgName ?? "—",
          assigneeMap.get(key) ?? "—",
          m.issuesTotal,
          m.issuesResolved,
          m.issuesOpen,
          m.issuesOverdue,
          m.issuesRejected,
          { formula: `IF((F${r}-J${r})>0,G${r}/(F${r}-J${r}),0)`, result: resolveRateOf(m) },
          m.signalsNew,
          m.signalsAttached,
          m.signalsDismissed,
          m.signalsDismissPending,
        ];
        this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts);
        idx++;
      }
    }

    const endRow = startRow + idx - 1;
    const totalRowIdx = endRow + 1;
    const tot = ws.getRow(totalRowIdx);
    const sumFormula = (col: string) =>
      idx > 0 ? { formula: `SUM(${col}${startRow}:${col}${endRow})` } : 0;

    tot.values = [
      "",
      "JAMI",
      "",
      "",
      "",
      sumFormula("F"),
      sumFormula("G"),
      sumFormula("H"),
      sumFormula("I"),
      sumFormula("J"),
      { formula: `IF((F${totalRowIdx}-J${totalRowIdx})>0,G${totalRowIdx}/(F${totalRowIdx}-J${totalRowIdx}),0)` },
      sumFormula("L"),
      sumFormula("M"),
      sumFormula("N"),
      sumFormula("O"),
    ];
    this.styleTotalRow(tot, colCount, styleOpts);
  }

  private buildOverdueSheet(
    wb: ExcelJS.Workbook,
    rows: Array<{
      publicNo: string;
      districtName: string;
      mahallaName: string;
      categoryName: string;
      assigneeName: string;
      dueAt: Date;
      overdueDays: number;
      statusLabel: string;
    }>,
    periodLabel: string,
    generatedAt: string,
  ): void {
    const ws = wb.addWorksheet("Muddati o'tganlar");
    const colCount = 9;
    this.setupBanner(
      ws,
      colCount,
      `MUDDATI O'TGAN OCHIQ MUROJAATLAR REYESTRI (${rows.length} ta)`,
      periodLabel,
      generatedAt,
    );
    this.styleHeaders(ws, 4, [
      "№",
      "Raqam",
      "Hudud",
      "MFY",
      "Yo'nalish",
      "Ijrochi",
      "Muddat",
      "Kechikish (kun)",
      "Holat",
    ]);

    const widths = [5, 16, 22, 24, 28, 24, 18, 15, 13];
    widths.forEach((w, i) => {
      ws.getColumn(i + 1).width = w;
    });

    const startRow = 5;
    if (rows.length === 0) {
      ws.mergeCells("A5:I5");
      const cell = ws.getCell("A5");
      cell.value = "Tanlangan davr bo'yicha muddati o'tgan ochiq murojaatlar mavjud emas.";
      cell.font = { name: "Calibri", size: 10, italic: true, color: { argb: C_TEXT_MUTED } };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      ws.getRow(5).height = 24;
      return;
    }

    const styleOpts = {
      centerCols: [1, 2, 7, 9],
      leftCols: [3, 4, 5, 6],
      pctCols: [],
      intCols: [8],
    };

    rows.forEach((item, idx) => {
      const row = ws.getRow(startRow + idx);
      row.values = [
        idx + 1,
        item.publicNo,
        item.districtName,
        item.mahallaName,
        item.categoryName,
        item.assigneeName,
        formatTashkentDateTime(item.dueAt),
        item.overdueDays,
        item.statusLabel,
      ];
      this.styleDataRow(row, colCount, idx % 2 === 1, styleOpts);
    });
  }
}
