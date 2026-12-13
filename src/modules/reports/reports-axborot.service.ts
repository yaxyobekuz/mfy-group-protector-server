import { BadRequestException, Injectable } from "@nestjs/common";
import {
  AlignmentType,
  BorderStyle,
  Document,
  Packer,
  PageBreak,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  UnderlineType,
  VerticalAlign,
  WidthType,
} from "docx";

import { PrismaService } from "../../prisma/prisma.service";
import type { ExportResult } from "./reports-export.service";
import type { SvodQuery } from "./dto/reports.dto";
import {
  addIssueToBucket,
  addSignalToBucket,
  BAYES_PRIOR_WEIGHT,
  emptyBucket,
  formatTashkentDate,
  loadDistrictCoverage,
  parseBoolFlag,
  parseBound,
  pctFillAndFont,
  slugify,
  SMALL_SAMPLE_MIN,
  STALE_SIGNAL_HOURS,
  unifiedOf,
  weightedRateOf,
  type DistrictCoverage,
  type MetricsBucket,
  type UnifiedMetrics,
} from "./reports-svod.service";

const COLOR_BLUE = "0070C0";
const COLOR_PURPLE = "7030A0";
const COLOR_RED = "C00000";
const COLOR_GREEN = "00B050";
const COLOR_DARK_BLUE = "1F4E79";
const COLOR_BLACK = "000000";
const COLOR_MUTED = "475569";

const FONT = "Calibri";
const SIZE_14PT = 28; // half-points
const SIZE_12PT = 24;
const SIZE_9_5PT = 19;
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
const NEW_CATEGORY_GRACE_MS = 5 * 86_400_000;

const UZ_MONTHS_CYR = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];

const DISTRICT_CYR: Record<string, string> = {
  "Andijon shahri": "Андижон шаҳри",
  "Xonobod shahri": "Хонобод шаҳри",
  "Andijon tumani": "Андижон тумани",
  "Asaka tumani": "Асака тумани",
  "Baliqchi tumani": "Балиқчи тумани",
  "Boʻston tumani": "Бўстон тумани",
  "Bo'ston tumani": "Бўстон тумани",
  "Buloqboshi tumani": "Булоқбоши тумани",
  "Izboskan tumani": "Избоскан тумани",
  "Jalaquduq tumani": "Жалақудуқ тумани",
  "Marhamat tumani": "Марҳамат тумани",
  "Oltinkoʻl tumani": "Олтинкўл тумани",
  "Oltinko'l tumani": "Олтинкўл тумани",
  "Paxtaobod tumani": "Пахтаобод тумани",
  "Qoʻrgʻontepa tumani": "Қўрғонтепа тумани",
  "Qo'rg'ontepa tumani": "Қўрғонтепа тумани",
  "Shahrixon tumani": "Шаҳрихон тумани",
  "Ulugʻnor tumani": "Улуғнор тумани",
  "Ulug'nor tumani": "Улуғнор тумани",
  "Xoʻjaobod tumani": "Хўжаобод тумани",
  "Xo'jaobod tumani": "Хўжаобод тумани",
};

const CATEGORY_CYR: Record<string, string> = {
  "Ichki ishlar (Xavfsizlik)": "Ички ишлар (Хавфсизлик)",
  "Elektr energiyasi": "Электр энергияси",
  "Tabiiy va suyultirilgan gaz": "Табиий ва суюлтирилган газ",
  "Tabiiy gaz": "Табиий ва суюлтирилган газ",
  "Ichimlik suvi va kanalizatsiya": "Ичимлик суви ва канализация",
  'Ekologiya va chiqindilar ("Toza hudud")': "Экология ва чиқиндилар («Тоза ҳудуд»)",
  'Ijtimoiy himoya ("Inson")': "Ижтимоий ҳимоя («Инсон»)",
  "Mahalla uyushmasi": "Маҳалла уюшмаси",
  "Favqulodda vaziyatlar (FVB)": "Фавқулодда вазиятлар (ФВБ)",
  "Xalq qabulxonasi": "Халқ қабулхонаси",
  "Qurilish va uy-joy kommunal xoʻjaligi": "Қурилиш ва уй-жой коммунал хўжалиги",
  "Maktabgacha va maktab taʼlimi": "Мактабгача ва мактаб таълими",
  "Obodonlashtirish va koʻcha yoritish": "Ободонлаштириш ва кўча ёритиш",
  "Sogʻliqni saqlash (Tibbiyot)": "Соғлиқни сақлаш (Тиббиёт)",
  "Matbuot xizmati (Matbuot kotibi)": "Матбуот хизмати (Матбуот котиби)",
  "Internet va aloqa (Telekom)": "Интернет ва алоқа (Телеком)",
  "Yoshlar ishlari agentligi": "Ёшлар ишлари агентлиги",
  "Avtomobil yoʻllari (Yoʻl xoʻjaligi)": "Автомобиль йўллари (Йўл хўжалиги)",
};

function latinToCyrillic(input: string): string {
  const s = input
    .replace(/O['ʻʼ’]/g, "Ў")
    .replace(/o['ʻʼ’]/g, "ў")
    .replace(/G['ʻʼ’]/g, "Ғ")
    .replace(/g['ʻʼ’]/g, "ғ")
    .replace(/Sh/g, "Ш")
    .replace(/SH/g, "Ш")
    .replace(/sh/g, "ш")
    .replace(/Ch/g, "Ч")
    .replace(/CH/g, "Ч")
    .replace(/ch/g, "ч")
    .replace(/Ng/g, "Нг")
    .replace(/ng/g, "нг");
  const map: Record<string, string> = {
    A: "А", B: "Б", D: "Д", E: "Е", F: "Ф", G: "Г", H: "Ҳ", I: "И", J: "Ж", K: "К",
    L: "Л", M: "М", N: "Н", O: "О", P: "П", Q: "Қ", R: "Р", S: "С", T: "Т", U: "У",
    V: "В", X: "Х", Y: "Й", Z: "З",
    a: "а", b: "б", d: "д", e: "е", f: "ф", g: "г", h: "ҳ", i: "и", j: "ж", k: "к",
    l: "л", m: "м", n: "н", o: "о", p: "п", q: "қ", r: "р", s: "с", t: "т", u: "у",
    v: "в", x: "х", y: "й", z: "з",
    "'": "ъ", "ʻ": "ъ", "ʼ": "ъ", "’": "ъ",
  };
  return s.replace(/[A-Za-z'ʻʼ’]/g, (ch) => map[ch] ?? ch);
}

const toDistrictCyr = (name: string): string => DISTRICT_CYR[name] ?? latinToCyrillic(name);
const toCategoryCyr = (name: string): string => CATEGORY_CYR[name] ?? latinToCyrillic(name);

const fmtInt = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const fmtPct = (rate01: number): string => (rate01 * 100).toFixed(1).replace(".", ",");

const joinUz = (items: string[]): string => {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} ва ${items[1]}`;
  return `${items.slice(0, -1).join(", ")} ва ${items[items.length - 1]}`;
};

const stripDistrictUnit = (cyr: string): { stem: string; kind: "city" | "district" | "other" } => {
  if (cyr.endsWith(" шаҳри")) return { stem: cyr.slice(0, -" шаҳри".length), kind: "city" };
  if (cyr.endsWith(" тумани")) return { stem: cyr.slice(0, -" тумани".length), kind: "district" };
  return { stem: cyr, kind: "other" };
};

/**
 * Grammatically exact Uzbek Cyrillic locative list — NEVER emits ") да" or "тумани да".
 * Examples:
 *  - ["Асака тумани"] -> "Асака туманида"
 *  - ["Асака тумани", "Хўжаобод тумани"] -> "Асака ва Хўжаобод туманларида"
 *  - ["Андижон шаҳри", "Асака тумани", "Хўжаобод тумани"] -> "Андижон шаҳри ҳамда Асака ва Хўжаобод туманларида"
 */
function formatDistrictListWithLocative(cyrNames: string[]): string {
  if (cyrNames.length === 0) return "";
  if (cyrNames.length === 1) {
    const p = stripDistrictUnit(cyrNames[0]);
    if (p.kind === "city") return `${p.stem} шаҳрида`;
    if (p.kind === "district") return `${p.stem} туманида`;
    return `${cyrNames[0]}да`;
  }
  const cities: string[] = [];
  const districts: string[] = [];
  const others: string[] = [];
  for (const name of cyrNames) {
    const p = stripDistrictUnit(name);
    if (p.kind === "city") cities.push(p.stem);
    else if (p.kind === "district") districts.push(p.stem);
    else others.push(name);
  }
  const groups: Array<{ text: string; type: "city" | "district" | "other" }> = [];
  if (cities.length === 1) groups.push({ text: `${cities[0]} шаҳри`, type: "city" });
  else if (cities.length > 1) groups.push({ text: `${joinUz(cities)} шаҳарлари`, type: "city" });
  if (districts.length === 1) groups.push({ text: `${districts[0]} тумани`, type: "district" });
  else if (districts.length > 1) groups.push({ text: `${joinUz(districts)} туманлари`, type: "district" });
  for (const o of others) groups.push({ text: o, type: "other" });

  if (groups.length === 1) return `${groups[0].text}да`;
  const last = groups[groups.length - 1];
  const init = groups.slice(0, -1).map((g) => g.text);
  const conj = cities.length + districts.length > 2 ? " ҳамда " : " ва ";
  return `${init.join(", ")}${conj}${last.text}да`;
}

/**
 * Locative list with inline per-district count annotations — ZERO ") да" typos.
 * Examples:
 *  - [Izboskan(42)] -> "Избоскан туманида (42 та)"
 *  - [Izboskan(42), Paxtaobod(24)] -> "Избоскан (42 та) ва Пахтаобод (24 та) туманларида"
 *  - [Andijon sh(50), Izboskan(42)] -> "Андижон шаҳри (50 та) ва Избоскан туманида (42 та)"
 */
function formatDistrictListWithCountsLocative(
  items: Array<{ cyr: string; countLabel: string }>,
): string {
  if (items.length === 0) return "";
  if (items.length === 1) {
    return `${formatDistrictListWithLocative([items[0].cyr])} (${items[0].countLabel})`;
  }
  const cities: Array<{ stem: string; countLabel: string }> = [];
  const districts: Array<{ stem: string; countLabel: string }> = [];
  const others: Array<{ stem: string; countLabel: string }> = [];
  for (const it of items) {
    const p = stripDistrictUnit(it.cyr);
    if (p.kind === "city") cities.push({ stem: p.stem, countLabel: it.countLabel });
    else if (p.kind === "district") districts.push({ stem: p.stem, countLabel: it.countLabel });
    else others.push({ stem: it.cyr, countLabel: it.countLabel });
  }
  const parts: string[] = [];
  const hasDistricts = districts.length > 0;
  const hasOthers = others.length > 0;
  if (cities.length === 1) {
    parts.push(
      hasDistricts || hasOthers
        ? `${cities[0].stem} шаҳри (${cities[0].countLabel})`
        : `${cities[0].stem} шаҳрида (${cities[0].countLabel})`,
    );
  } else if (cities.length > 1) {
    const list = joinUz(cities.map((c) => `${c.stem} (${c.countLabel})`));
    parts.push(hasDistricts || hasOthers ? `${list} шаҳарлари` : `${list} шаҳарларида`);
  }
  if (districts.length === 1) {
    parts.push(
      hasOthers
        ? `${districts[0].stem} тумани (${districts[0].countLabel})`
        : `${districts[0].stem} туманида (${districts[0].countLabel})`,
    );
  } else if (districts.length > 1) {
    const list = joinUz(districts.map((d) => `${d.stem} (${d.countLabel})`));
    parts.push(hasOthers ? `${list} туманлари` : `${list} туманларида`);
  }
  if (others.length > 0) {
    parts.push(joinUz(others.map((o) => `${o.stem}да (${o.countLabel})`)));
  }
  if (parts.length === 1) return parts[0];
  const conj = items.length > 2 ? " ҳамда " : " ва ";
  return `${parts.slice(0, -1).join(", ")}${conj}${parts[parts.length - 1]}`;
}

function toTashkentParts(d: Date): { year: number; month: number; day: number } {
  const t = new Date(d.getTime() + TASHKENT_OFFSET_MS);
  return { year: t.getUTCFullYear(), month: t.getUTCMonth(), day: t.getUTCDate() };
}

function monthStem(monthIdx: number): string {
  const m = UZ_MONTHS_CYR[monthIdx] ?? "";
  return m.endsWith("ь") ? m.slice(0, -1) : m;
}

function formatDateLine(fromDate: Date | undefined, toDate: Date | undefined, now: Date): string {
  if (!fromDate && !toDate) {
    const p = toTashkentParts(now);
    return `${p.year} йил ${p.day} ${UZ_MONTHS_CYR[p.month]} ҳолатига`;
  }
  if (fromDate && toDate) {
    const a = toTashkentParts(fromDate);
    const b = toTashkentParts(toDate);
    if (a.year === b.year && a.month === b.month) {
      if (a.day === b.day) {
        return `${a.year} йил ${a.day} ${UZ_MONTHS_CYR[a.month]} куни бўйича`;
      }
      return `${a.year} йил ${a.day}–${b.day} ${UZ_MONTHS_CYR[a.month]} даври бўйича`;
    }
    if (a.year === b.year) {
      return `${a.year} йил ${a.day} ${UZ_MONTHS_CYR[a.month]} — ${b.day} ${UZ_MONTHS_CYR[b.month]} даври бўйича`;
    }
    return `${a.year} йил ${a.day} ${UZ_MONTHS_CYR[a.month]} — ${b.year} йил ${b.day} ${UZ_MONTHS_CYR[b.month]} даври бўйича`;
  }
  if (fromDate) {
    const a = toTashkentParts(fromDate);
    return `${a.year} йил ${a.day} ${monthStem(a.month)}дан бошлаб`;
  }
  const b = toTashkentParts(toDate!);
  return `${b.year} йил ${b.day} ${monthStem(b.month)}гача`;
}

const rPlain = (
  text: string,
  opts?: { bold?: boolean; color?: string; underline?: boolean; italics?: boolean; size?: number },
): TextRun =>
  new TextRun({
    text,
    font: FONT,
    size: opts?.size ?? SIZE_14PT,
    bold: opts?.bold,
    italics: opts?.italics,
    color: opts?.color ?? COLOR_BLACK,
    underline: opts?.underline ? { type: UnderlineType.SINGLE } : undefined,
  });

const rNumUnit = (num: string, unit: string): TextRun[] => [
  rPlain(num, { bold: true, color: COLOR_RED }),
  rPlain(" " + unit, { bold: true, color: COLOR_BLUE }),
];

const bodyParagraph = (children: TextRun[], spaceAfter = 140): Paragraph =>
  new Paragraph({
    alignment: AlignmentType.JUSTIFIED,
    indent: { firstLine: 709 },
    spacing: { line: 276, after: spaceAfter },
    children,
  });

interface DistrictStat {
  id: string;
  name: string;
  cyr: string;
  b: MetricsBucket;
  u: UnifiedMetrics;
  wRate: number | null;
  tierRate: number | null;
  cov: DistrictCoverage;
}

@Injectable()
export class ReportsAxborotService {
  constructor(private readonly prisma: PrismaService) {}

  async generate(query: SvodQuery): Promise<ExportResult> {
    const fromDate = parseBound(query.from, false);
    const toDate = parseBound(query.to, true);
    const createdAtFilter =
      fromDate || toDate
        ? {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {}),
          }
        : undefined;
    const now = new Date();
    const nowMs = now.getTime();
    const staleCutoffMs = nowMs - STALE_SIGNAL_HOURS * 3_600_000;
    const graceCutoffMs = nowMs - NEW_CATEGORY_GRACE_MS;

    const includeCoverage = parseBoolFlag(query.includeCoverage, true);
    const weightByVolume = parseBoolFlag(query.weightByVolume, false);
    const includeTable = parseBoolFlag(query.includeTable, false);
    const categoryId = query.categoryId?.trim() || undefined;

    let selectedCategory: { id: string; name: string; orgName: string | null } | null = null;
    if (categoryId) {
      selectedCategory = await this.prisma.issueCategory.findFirst({
        where: { id: categoryId, isActive: true },
        select: { id: true, name: true, orgName: true },
      });
      if (!selectedCategory) {
        throw new BadRequestException("Faol yo'nalish topilmadi");
      }
    }

    const [coverage, districts, categories, issues, signals] = await Promise.all([
      loadDistrictCoverage(this.prisma),
      this.prisma.district.findMany({
        where: { isArchived: false },
        select: { id: true, name: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.issueCategory.findMany({
        where: { isActive: true, parentId: null },
        select: { id: true, name: true, orgName: true, sortOrder: true, createdAt: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.issue.findMany({
        where: {
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
          ...(selectedCategory ? { categoryId: selectedCategory.id } : {}),
        },
        select: {
          status: true,
          dueAt: true,
          rejectPending: true,
          categoryId: true,
          mahalla: { select: { districtId: true } },
        },
      }),
      this.prisma.groupSignal.findMany({
        where: {
          ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
          ...(selectedCategory ? { categoryId: selectedCategory.id } : {}),
        },
        select: {
          status: true,
          severity: true,
          isDuplicate: true,
          categoryId: true,
          createdAt: true,
          group: { select: { mahalla: { select: { districtId: true } } } },
        },
      }),
    ]);

    const grand = emptyBucket();
    const unmapped = emptyBucket();
    const byDistrict = new Map<string, MetricsBucket>();
    for (const d of districts) byDistrict.set(d.id, emptyBucket());
    const byCategory = new Map<string, MetricsBucket>();
    for (const c of categories) byCategory.set(c.id, emptyBucket());

    for (const issue of issues) {
      addIssueToBucket(grand, issue, nowMs);
      const dId = issue.mahalla?.districtId ?? null;
      if (dId && byDistrict.has(dId)) {
        addIssueToBucket(byDistrict.get(dId)!, issue, nowMs);
      } else {
        addIssueToBucket(unmapped, issue, nowMs);
      }
      if (!selectedCategory && issue.categoryId && byCategory.has(issue.categoryId)) {
        addIssueToBucket(byCategory.get(issue.categoryId)!, issue, nowMs);
      }
    }

    for (const sig of signals) {
      const dId = sig.group?.mahalla?.districtId ?? null;
      // Full-province grand & districts count primary signals only (exact parity with Excel Hududlar);
      // single-direction mode includes every signal for that direction.
      if (selectedCategory || !sig.isDuplicate) {
        addSignalToBucket(grand, sig, staleCutoffMs);
        if (dId && byDistrict.has(dId)) {
          addSignalToBucket(byDistrict.get(dId)!, sig, staleCutoffMs);
        } else {
          addSignalToBucket(unmapped, sig, staleCutoffMs);
        }
      }
      if (!selectedCategory && sig.categoryId && byCategory.has(sig.categoryId)) {
        addSignalToBucket(byCategory.get(sig.categoryId)!, sig, staleCutoffMs);
      }
    }

    const grandU = unifiedOf(grand);
    const pBar = grandU.denom > 0 ? grandU.resolvedTotal / grandU.denom : 0.5;

    const districtStats: DistrictStat[] = districts
      .map((d) => {
        const b = byDistrict.get(d.id)!;
        const u = unifiedOf(b);
        const wRate = weightedRateOf(b, pBar, grandU.denom);
        const tierRate = weightByVolume ? wRate : u.rate;
        const cov = coverage.byDistrict.get(d.id) ?? { totalMfys: 0, mappedMfys: 0, rate: null };
        return { id: d.id, name: d.name, cyr: toDistrictCyr(d.name), b, u, wRate, tierRate, cov };
      })
      .sort((a, b) => {
        const ra = a.tierRate ?? -1;
        const rb = b.tierRate ?? -1;
        if (Math.abs(rb - ra) > 1e-9) return rb - ra;
        if (b.u.resolvedTotal !== a.u.resolvedTotal) return b.u.resolvedTotal - a.u.resolvedTotal;
        if (a.u.activeTotal !== b.u.activeTotal) return a.u.activeTotal - b.u.activeTotal;
        return a.name.localeCompare(b.name, "uz");
      });

    // Strictly disjoint tiers — NO district can appear in two tiers!
    const topDistricts = districtStats.filter(
      (d) => d.tierRate !== null && d.tierRate >= 0.7 && d.u.denom >= SMALL_SAMPLE_MIN,
    );
    const topIds = new Set(topDistricts.map((d) => d.id));
    const midDistricts = districtStats.filter(
      (d) =>
        !topIds.has(d.id) &&
        d.tierRate !== null &&
        d.tierRate >= 0.4 &&
        d.u.resolvedTotal > 0,
    );
    const midIds = new Set(midDistricts.map((d) => d.id));
    const laggingDistricts = districtStats
      .filter(
        (d) =>
          !topIds.has(d.id) &&
          !midIds.has(d.id) &&
          d.u.denom > 0 &&
          (d.tierRate === null || d.tierRate < 0.4 || d.u.resolvedTotal === 0),
      )
      .sort(
        (a, b) =>
          (a.tierRate ?? 0) - (b.tierRate ?? 0) ||
          b.b.signalsNew - a.b.signalsNew ||
          b.u.activeTotal - a.u.activeTotal,
      );

    const lowCoverageDistricts = includeCoverage
      ? districtStats
          .filter((d) => d.cov.totalMfys > 0 && (d.cov.rate ?? 0) < 0.8)
          .sort((a, b) => (a.cov.rate ?? 0) - (b.cov.rate ?? 0))
      : [];

    const catStats = !selectedCategory
      ? categories.map((c) => {
          const b = byCategory.get(c.id)!;
          return {
            id: c.id,
            name: c.name,
            cyr: toCategoryCyr(c.name),
            createdAt: c.createdAt,
            b,
            u: unifiedOf(b),
          };
        })
      : [];

    const topProblemCats = !selectedCategory
      ? [...catStats]
          .filter((c) => c.u.grandTotal > 0)
          .sort((a, b) => b.u.grandTotal - a.u.grandTotal)
          .slice(0, 4)
          .filter((c, idx) => idx < 3 || c.u.grandTotal >= 50)
      : [];

    // New-category 5-day grace period + small-sample (< 5) exclusion
    const worstCategories = !selectedCategory
      ? catStats
          .filter(
            (c) =>
              c.createdAt.getTime() <= graceCutoffMs &&
              c.u.denom >= SMALL_SAMPLE_MIN &&
              (c.u.rate ?? 0) < 0.45,
          )
          .sort(
            (a, b) =>
              (a.u.rate ?? 0) - (b.u.rate ?? 0) ||
              b.u.activeTotal - a.u.activeTotal ||
              b.b.signalsNew - a.b.signalsNew,
          )
          .slice(0, 5)
      : [];

    const selectedCatCyr = selectedCategory ? toCategoryCyr(selectedCategory.name) : null;
    const dateLineText =
      formatDateLine(fromDate, toDate, now) +
      (weightByVolume
        ? ` · Ҳажмни ҳисобга олувчи адолатли рейтинг (m=${BAYES_PRIOR_WEIGHT})`
        : "");
    const periodNote =
      query.from && query.to
        ? `${query.from} – ${query.to} даврида `
        : query.from
          ? `${query.from} дан буён `
          : query.to
            ? `${query.to} гача `
            : "";

    const fmtDistrictRateLabel = (d: DistrictStat): string => {
      const rawPct = d.u.rate !== null ? `${fmtPct(d.u.rate)}%` : "—";
      if (weightByVolume && d.wRate !== null) {
        return `${d.cyr} (вазнли ${fmtPct(d.wRate)}%, ижро ${rawPct})`;
      }
      return `${d.cyr} (${rawPct})`;
    };

    const docChildren: Array<Paragraph | Table> = [
      // Title
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { line: 276, after: 180 },
        children: [
          rPlain("РАҚАМЛАШТИРИШ ВА СУНЪИЙ ИНТЕЛЛЕКТ БЎЙИЧА", {
            bold: true,
            color: COLOR_BLUE,
          }),
        ],
      }),
      // Section 1 heading
      new Paragraph({
        alignment: AlignmentType.LEFT,
        indent: { firstLine: 709 },
        spacing: { line: 276, after: 60 },
        children: [
          rPlain(
            selectedCatCyr
              ? `1. “E-Murojaat” тизими — “${selectedCatCyr}” йўналиши бўйича`
              : "1. “E-Murojaat” тизими бўйича",
            {
              bold: true,
              color: COLOR_PURPLE,
              underline: true,
            },
          ),
        ],
      }),
      // Date / period subtitle line
      new Paragraph({
        alignment: AlignmentType.LEFT,
        indent: { firstLine: 709 },
        spacing: { line: 240, after: 140 },
        children: [
          rPlain(dateLineText, {
            italics: true,
            color: COLOR_MUTED,
            size: SIZE_12PT,
          }),
        ],
      }),
    ];

    // 1. Overview paragraph (exact unified numeric parity with Excel Hududlar JAMI!)
    const overviewRuns: TextRun[] = [];
    if (selectedCatCyr) {
      overviewRuns.push(
        rPlain(`“E-Murojaat” рақамли назорат тизимида ${periodNote}“${selectedCatCyr}” йўналиши бўйича вилоят миқёсида жами `),
        ...rNumUnit(fmtInt(grandU.grandTotal), "та"),
        rPlain(" мурожаат ва гуруҳ сигнали қайд этилган бўлиб, шундан "),
      );
    } else if (includeCoverage) {
      overviewRuns.push(
        rPlain(`“E-Murojaat” рақамли назорат тизими доирасида ${periodNote}вилоятдаги жами `),
        ...rNumUnit(fmtInt(coverage.totalMfys), "та"),
        rPlain(" МФЙдан "),
        ...rNumUnit(fmtInt(coverage.mappedMfys), "таси"),
        rPlain(" ("),
        ...rNumUnit(fmtPct(coverage.rate ?? 0), "фоизи"),
        rPlain(") маҳалла Telegram гуруҳлари орқали тизимга уланган бўлиб, жами "),
        ...rNumUnit(fmtInt(coverage.activeGroupsCount), "та"),
        rPlain(" гуруҳда доимий мониторинг олиб борилмоқда. Тизим орқали жами "),
        ...rNumUnit(fmtInt(grandU.grandTotal), "та"),
        rPlain(" мурожаат ва сигнал қайд этилган бўлиб, шундан "),
      );
    } else {
      overviewRuns.push(
        rPlain(`“E-Murojaat” рақамли назорат тизими доирасида ${periodNote}вилоят бўйича жами `),
        ...rNumUnit(fmtInt(grandU.grandTotal), "та"),
        rPlain(" мурожаат ва сигнал қайд этилган бўлиб, шундан "),
      );
    }

    overviewRuns.push(
      ...rNumUnit(fmtInt(grandU.activeTotal), "таси"),
      rPlain(" жараёнда (очиқ мурожаат ва жавобсиз сигналлар, шундан "),
      ...rNumUnit(fmtInt(grandU.overdueTotal), "таси"),
      rPlain(" муддати ўтган ёки 48 соатдан ортиқ жавобсиз), "),
      ...rNumUnit(fmtInt(grandU.resolvedTotal), "таси"),
      rPlain(" ижобий ҳал этилган, "),
      ...rNumUnit(fmtInt(grandU.rejectedTotal), "таси"),
      rPlain(" рад этилган ёки муаммо эмас деб ёпилган. "),
    );

    if (grandU.rate !== null) {
      overviewRuns.push(
        rPlain(
          selectedCatCyr
            ? "Барча очиқ сигналлар ва мурожаатларни ҳисобга олган ҳолда ушбу йўналиш бўйича умумий ижро кўрсаткичи "
            : "Барча очиқ сигналлар ва мурожаатларни ҳисобга олган ҳолда вилоят бўйича умумий ижро кўрсаткичи ",
        ),
        ...rNumUnit(fmtPct(grandU.rate), "фоизни"),
        rPlain(" ташкил этмоқда."),
      );
    } else {
      overviewRuns.push(
        rPlain("Ҳозирги даврда фаол ёки ҳал этилган мурожаатлар қайд этилмаган."),
      );
    }
    docChildren.push(bodyParagraph(overviewRuns));

    // Top-3/4 citizen problems (full-province mode only)
    if (!selectedCategory && topProblemCats.length > 0) {
      const topProblemsText = joinUz(
        topProblemCats.map((c) => `${c.cyr} (${fmtInt(c.u.grandTotal)} та)`),
      );
      docChildren.push(
        bodyParagraph([
          rPlain("Аҳоли томонидан энг кўп кўтарилган муаммолар "),
          rPlain(topProblemsText, { bold: true, color: COLOR_DARK_BLUE }),
          rPlain(" йўналишларига тўғри келмоқда."),
        ]),
      );
    }

    // 2. Good districts paragraph (>= 70%, denom >= 5)
    if (topDistricts.length > 0) {
      const topText = joinUz(topDistricts.map(fmtDistrictRateLabel));
      docChildren.push(
        bodyParagraph([
          rPlain("Ҳудудлар кесимида таҳлил қилинганда, мурожаатлар ва гуруҳ сигналлари билан тизимли ишлаб, юқори натижа кўрсатган — "),
          rPlain("яхши бажарган", { bold: true, color: COLOR_BLUE, underline: true }),
          rPlain(` ҳудудлар сирасига ${topText} киради (70 фоиз ва ундан юқори ${weightByVolume ? "вазнли " : ""}ижро).`),
        ]),
      );
    } else {
      docChildren.push(
        bodyParagraph([
          rPlain(`Ҳудудлар кесимида таҳлил қилинганда, ҳозирги ҳолатга кўра ${weightByVolume ? "вазнли " : "умумий "}ижро кўрсаткичи 70 фоиздан юқори — `),
          rPlain("яхши бажарган", { bold: true, color: COLOR_BLUE, underline: true }),
          rPlain(" ҳудуд қайд этилмаган."),
        ]),
      );
    }

    // 3. Mid districts paragraph (40% - 69.9%)
    if (midDistricts.length > 0) {
      const midText = joinUz(midDistricts.map(fmtDistrictRateLabel));
      const midHighUnans = midDistricts
        .filter((d) => d.b.signalsNew >= 25)
        .sort((a, b) => b.b.signalsNew - a.b.signalsNew);
      const midTail =
        midHighUnans.length > 0
          ? `, бироқ ${formatDistrictListWithCountsLocative(
              midHighUnans.map((d) => ({ cyr: d.cyr, countLabel: `${fmtInt(d.b.signalsNew)} та` })),
            )} жавобсиз сигналларни тезкор расмийлаштириш талаб этилади.`
          : " бўлиб, уларда сигналларни тезкор расмийлаштириш ва муддати ўтишининг олдини олиш талаб этилади.";
      docChildren.push(
        bodyParagraph([
          rPlain("Шу билан бирга, "),
          rPlain("ўрта кўрсаткич", { bold: true, color: COLOR_GREEN, underline: true }),
          rPlain(` (40–69,9 фоиз) қайд этган ҳудудлар — ${midText}${midTail}`),
        ]),
      );
    }

    // 4. Critical negative paragraph ("Бироқ,")
    const criticalRuns: TextRun[] = [
      rPlain("Бироқ,", { bold: true, color: COLOR_BLACK, underline: true }),
    ];

    if (laggingDistricts.length > 0) {
      const lagNames = joinUz(
        laggingDistricts.slice(0, 10).map((d) => {
          const parts: string[] = [];
          if (weightByVolume && d.wRate !== null) {
            parts.push(`вазнли ${fmtPct(d.wRate)}%`);
          }
          if (d.u.rate !== null) parts.push(`${fmtPct(d.u.rate)}%`);
          if (d.b.signalsNew > 0) parts.push(`${fmtInt(d.b.signalsNew)} та жавобсиз сигнал`);
          if (d.u.resolvedTotal === 0) parts.push("0 та ҳал этилган");
          return `${d.cyr} (${parts.join(", ")})`;
        }),
      );
      criticalRuns.push(
        rPlain(" айрим шаҳар ва туманларда маҳалла гуруҳларидан тушаётган аҳоли сигналлари эътиборсиз қолдирилаётгани ҳамда мурожаатлар ижроси сустлиги кузатилмоқда. Хусусан, "),
        rPlain(lagNames, { bold: true, color: COLOR_RED, underline: true }),
        rPlain(" ҳудудларида ижро интизоми пастлигича қолмоқда."),
      );
    } else {
      criticalRuns.push(
        rPlain(" барча ҳудудларда 40 фоиздан юқори ижро таъминланган бўлса-да, қолдиқ сигналлар ва очиқ мурожаатларни тўлиқ якунлаш юзасидан назоратни кучайтириш зарур."),
      );
    }

    if (!selectedCategory && worstCategories.length > 0) {
      const worstCatText = joinUz(
        worstCategories.map((c) => `${c.cyr} (${fmtPct(c.u.rate ?? 0)}%)`),
      );
      criticalRuns.push(
        rPlain(" Йўналишлар кесимида энг паст ижро кўрсаткичлари "),
        rPlain(worstCatText, { bold: true, color: COLOR_RED, underline: true }),
        rPlain(" йўналишларида қайд этилди."),
      );
    }

    if (includeCoverage && lowCoverageDistricts.length > 0) {
      const lowCovText = joinUz(
        lowCoverageDistricts.map(
          (d) =>
            `${d.cyr} — ${fmtPct(d.cov.rate ?? 0)}% (${d.cov.mappedMfys}/${d.cov.totalMfys} МФЙ)`,
        ),
      );
      criticalRuns.push(
        rPlain(" Шунингдек, маҳалла Telegram гуруҳларини тизимга улаш қамрови пастлигича қолмоқда: "),
        rPlain(lowCovText, { bold: true, color: COLOR_RED, underline: true }),
        rPlain("."),
      );
    }

    docChildren.push(bodyParagraph(criticalRuns));

    // 5. ТОПШИРИҚ section
    docChildren.push(
      new Paragraph({
        alignment: AlignmentType.LEFT,
        indent: { firstLine: 709 },
        spacing: { line: 276, before: 120, after: 100 },
        children: [
          rPlain("ТОПШИРИҚ:", { bold: true, color: COLOR_BLUE, underline: true }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.LEFT,
        indent: { firstLine: 709 },
        spacing: { line: 276, after: 100 },
        children: [
          rPlain("Шаҳар ва туман ҳокимлари:", { bold: true, color: COLOR_DARK_BLUE }),
        ],
      }),
    );

    const directive = (runs: TextRun[]) =>
      new Paragraph({
        alignment: AlignmentType.JUSTIFIED,
        indent: { left: 709, hanging: 280 },
        spacing: { line: 276, after: 100 },
        children: [
          rPlain("➢ ", { bold: true, color: COLOR_BLUE }),
          ...runs,
        ],
      });

    // Directive 1: exact subset sum of lagging districts with signalsNew > 0
    const laggingWithUnans = laggingDistricts
      .filter((d) => d.b.signalsNew > 0)
      .sort((a, b) => b.b.signalsNew - a.b.signalsNew);
    const targetUnans =
      laggingWithUnans.length > 0
        ? laggingWithUnans
        : districtStats
            .filter((d) => d.b.signalsNew > 0)
            .sort((a, b) => b.b.signalsNew - a.b.signalsNew)
            .slice(0, 6);

    if (targetUnans.length > 0) {
      const subsetSum = targetUnans.reduce((acc, d) => acc + d.b.signalsNew, 0);
      const locText = formatDistrictListWithLocative(targetUnans.map((d) => d.cyr));
      docChildren.push(
        directive([
          rPlain("1 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
          rPlain(` ${locText} йиғилиб қолган барча жавобсиз сигналларни (жами `),
          ...rNumUnit(fmtInt(subsetSum), "та"),
          rPlain(") тўлиқ инвентаризациядан ўтказиб, ҳақиқий муаммоларни зудлик билан расмий мурожаатга айлантириш ва масъул ижрочиларга бириктириш;"),
        ]),
      );
    }

    // Directive 2 (optional): low MFY group coverage
    if (includeCoverage && lowCoverageDistricts.length > 0) {
      const covLocText = formatDistrictListWithLocative(lowCoverageDistricts.map((d) => d.cyr));
      docChildren.push(
        directive([
          rPlain("1 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
          rPlain(` ${covLocText} қолган маҳалла Telegram гуруҳларини тизимга тўлиқ улаш ва ботга администратор ҳуқуқларини беришни таъминлаш;`),
        ]),
      );
    }

    // Directive 3: overdue & worst directions (or selected direction)
    if (selectedCatCyr) {
      docChildren.push(
        directive([
          rPlain("3 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
          rPlain(` “${selectedCatCyr}” йўналиши бўйича муддати ўтган ва 48 соатдан ортиқ жавобсиз қолган (`),
          ...rNumUnit(fmtInt(grandU.overdueTotal), "та"),
          rPlain(") ҳамда барча очиқ мурожаатларни тўлиқ ҳал этиш ва аҳолига маҳалла гуруҳларида расмий жавоб бериш;"),
        ]),
      );
    } else {
      const topWorstCatsShort =
        worstCategories.length > 0
          ? joinUz(worstCategories.slice(0, 4).map((c) => c.cyr))
          : "барча масъул ташкилотлар";
      docChildren.push(
        directive([
          rPlain("3 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
          rPlain(` ижро кўрсаткичи паст бўлган ${topWorstCatsShort} йўналишлари раҳбарлари фаолиятини танқидий муҳокама қилиб, муддати ўтган ва 48 соатдан ортиқ жавобсиз қолган (`),
          ...rNumUnit(fmtInt(grandU.overdueTotal), "та"),
          rPlain(") ҳамда барча очиқ мурожаатларни тўлиқ ҳал этиш ва аҳолига маҳалла гуруҳларида расмий жавоб бериш;"),
        ]),
      );
    }

    // Directive 4: daily discipline
    docChildren.push(
      directive([
        rPlain("1 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
        rPlain(
          selectedCatCyr
            ? ` барча 16 та шаҳар ва тумандаги “${selectedCatCyr}” йўналиши кузатувчиларининг “E-Murojaat” тизими ва Telegram-бот орқали кунлик ижро интизомини қатъий назоратга олиш ҳамда амалга оширилган ишлар юзасидан вилоят ҳокимлигига ахборот киритиш.`
            : ` барча ${categories.length} та йўналиш бўйича бириктирилган кузатувчиларнинг “E-Murojaat” тизими ва Telegram-бот орқали кунлик ижро интизомини қатъий назоратга олиш ҳамда амалга оширилган ишлар юзасидан вилоят ҳокимлигига ахборот киритиш.`,
        ),
      ]),
    );

    // Optional Page-2 Executive Table
    if (includeTable) {
      docChildren.push(
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { line: 276, after: 80 },
          children: [
            rPlain(
              selectedCatCyr
                ? `“${selectedCatCyr}” ЙЎНАЛИШИ БЎЙИЧА ҲУДУДЛАР КЕСИМИДА ЙИҒМА ЖАДВАЛ`
                : "ҲУДУДЛАР КЕСИМИДА ЙИҒМА ЖАДВАЛ",
              { bold: true, color: COLOR_DARK_BLUE, size: 26 },
            ),
          ],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { line: 240, after: 140 },
          children: [
            rPlain(dateLineText, { italics: true, color: COLOR_MUTED, size: 20 }),
          ],
        }),
        this.buildSummaryTable({
          districtStats,
          unmapped,
          grandU,
          coverage,
          includeCoverage,
          weightByVolume,
        }),
      );
    }

    const doc = new Document({
      sections: [
        {
          properties: {
            page: {
              size: { width: 11906, height: 16838 }, // A4 portrait
              margin: { top: 1134, bottom: 1134, left: 1417, right: 850 },
            },
          },
          children: docChildren,
        },
      ],
    });

    const buffer = await Packer.toBuffer(doc);
    const filename = selectedCategory
      ? `E-Murojaat_Axborot_${slugify(selectedCategory.name)}_${formatTashkentDate(now)}.docx`
      : `E-Murojaat_Axborot_${formatTashkentDate(now)}.docx`;
    return { filename, file: Buffer.from(buffer) };
  }

  private buildSummaryTable(params: {
    districtStats: DistrictStat[];
    unmapped: MetricsBucket;
    grandU: UnifiedMetrics;
    coverage: { totalMfys: number; mappedMfys: number; rate: number | null };
    includeCoverage: boolean;
    weightByVolume: boolean;
  }): Table {
    const { districtStats, unmapped, grandU, coverage, includeCoverage, weightByVolume } = params;
    const border = { style: BorderStyle.SINGLE, size: 4, color: "CBD5E1" };
    const borders = { top: border, bottom: border, left: border, right: border };

    const headers: string[] = [
      "№",
      "Ҳудуд",
      "Жами",
      "Жараёнда",
      "Муддати ўтган",
      "Ҳал этилган",
    ];
    if (includeCoverage) headers.push("Қамров %");
    headers.push("Ижро %");
    if (weightByVolume) headers.push("Вазнли %");

    const makeCell = (
      text: string,
      opts?: {
        bold?: boolean;
        italics?: boolean;
        color?: string;
        fill?: string;
        align?: (typeof AlignmentType)[keyof typeof AlignmentType];
      },
    ): TableCell =>
      new TableCell({
        verticalAlign: VerticalAlign.CENTER,
        borders,
        shading: opts?.fill
          ? { type: ShadingType.CLEAR, color: "auto", fill: opts.fill }
          : undefined,
        margins: { top: 60, bottom: 60, left: 80, right: 80 },
        children: [
          new Paragraph({
            alignment: opts?.align ?? AlignmentType.CENTER,
            spacing: { line: 220, after: 0 },
            children: [
              new TextRun({
                text,
                font: FONT,
                size: SIZE_9_5PT,
                bold: opts?.bold,
                italics: opts?.italics,
                color: opts?.color ?? COLOR_BLACK,
              }),
            ],
          }),
        ],
      });

    const pctCell = (rate: number | null): TableCell => {
      if (rate === null || !Number.isFinite(rate)) {
        return makeCell("—", { bold: true, color: "64748B", fill: "F1F5F9" });
      }
      const { fillArgb, fontArgb } = pctFillAndFont(rate);
      return makeCell(`${fmtPct(rate)}%`, {
        bold: true,
        color: fontArgb.slice(2),
        fill: fillArgb.slice(2),
      });
    };

    const tableRows: TableRow[] = [
      new TableRow({
        tableHeader: true,
        children: headers.map((h) =>
          makeCell(h, { bold: true, color: "FFFFFF", fill: COLOR_DARK_BLUE }),
        ),
      }),
    ];

    districtStats.forEach((d, idx) => {
      const fill = idx % 2 === 1 ? "F8FAFC" : undefined;
      const cells: TableCell[] = [
        makeCell(String(idx + 1), { fill }),
        makeCell(d.cyr, { align: AlignmentType.LEFT, fill }),
        makeCell(fmtInt(d.u.grandTotal), { align: AlignmentType.RIGHT, fill }),
        makeCell(fmtInt(d.u.activeTotal), { align: AlignmentType.RIGHT, fill }),
        makeCell(fmtInt(d.u.overdueTotal), { align: AlignmentType.RIGHT, fill }),
        makeCell(fmtInt(d.u.resolvedTotal), { align: AlignmentType.RIGHT, fill }),
      ];
      if (includeCoverage) cells.push(pctCell(d.cov.rate));
      cells.push(pctCell(d.u.rate));
      if (weightByVolume) cells.push(pctCell(d.wRate));
      tableRows.push(new TableRow({ children: cells }));
    });

    const unmU = unifiedOf(unmapped);
    if (unmU.grandTotal > 0) {
      const cells: TableCell[] = [
        makeCell("—", { italics: true, color: COLOR_MUTED, fill: "F8FAFC" }),
        makeCell("Ҳудуди белгиланмаган", {
          align: AlignmentType.LEFT,
          italics: true,
          color: COLOR_MUTED,
          fill: "F8FAFC",
        }),
        makeCell(fmtInt(unmU.grandTotal), { align: AlignmentType.RIGHT, color: COLOR_MUTED, fill: "F8FAFC" }),
        makeCell(fmtInt(unmU.activeTotal), { align: AlignmentType.RIGHT, color: COLOR_MUTED, fill: "F8FAFC" }),
        makeCell(fmtInt(unmU.overdueTotal), { align: AlignmentType.RIGHT, color: COLOR_MUTED, fill: "F8FAFC" }),
        makeCell(fmtInt(unmU.resolvedTotal), { align: AlignmentType.RIGHT, color: COLOR_MUTED, fill: "F8FAFC" }),
      ];
      if (includeCoverage) cells.push(pctCell(null));
      cells.push(pctCell(unmU.rate));
      if (weightByVolume) cells.push(pctCell(null));
      tableRows.push(new TableRow({ children: cells }));
    }

    const totalCells: TableCell[] = [
      makeCell("", { bold: true, fill: "E2E8F0" }),
      makeCell("ЖАМИ", { bold: true, align: AlignmentType.LEFT, fill: "E2E8F0" }),
      makeCell(fmtInt(grandU.grandTotal), { bold: true, align: AlignmentType.RIGHT, fill: "E2E8F0" }),
      makeCell(fmtInt(grandU.activeTotal), { bold: true, align: AlignmentType.RIGHT, fill: "E2E8F0" }),
      makeCell(fmtInt(grandU.overdueTotal), { bold: true, align: AlignmentType.RIGHT, fill: "E2E8F0" }),
      makeCell(fmtInt(grandU.resolvedTotal), { bold: true, align: AlignmentType.RIGHT, fill: "E2E8F0" }),
    ];
    if (includeCoverage) totalCells.push(pctCell(coverage.rate));
    totalCells.push(pctCell(grandU.rate));
    if (weightByVolume) totalCells.push(pctCell(grandU.rate));
    tableRows.push(new TableRow({ children: totalCells }));

    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: tableRows,
    });
  }
}
