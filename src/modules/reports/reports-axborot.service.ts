import { Injectable } from "@nestjs/common";
import {
  AlignmentType,
  Document,
  Packer,
  Paragraph,
  TextRun,
  UnderlineType,
} from "docx";
import { IssueStatus, SignalStatus } from "@prisma/client";

import { PrismaService } from "../../prisma/prisma.service";
import type { ExportResult } from "./reports-export.service";
import type { SvodQuery } from "./dto/reports.dto";
import {
  emptyBucket,
  formatTashkentDate,
  overallRateOf,
  parseBound,
  type MetricsBucket,
} from "./reports-svod.service";

const COLOR_BLUE = "0070C0";
const COLOR_PURPLE = "7030A0";
const COLOR_RED = "C00000";
const COLOR_GREEN = "00B050";
const COLOR_DARK_BLUE = "1F4E79";
const COLOR_BLACK = "000000";

const FONT = "Calibri";
const SIZE_14PT = 28; // half-points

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
    .replace(/O['ʻʼ’]/g, "Ў").replace(/o['ʻʼ’]/g, "ў")
    .replace(/G['ʻʼ’]/g, "Ғ").replace(/g['ʻʼ’]/g, "ғ")
    .replace(/Sh/g, "Ш").replace(/SH/g, "Ш").replace(/sh/g, "ш")
    .replace(/Ch/g, "Ч").replace(/CH/g, "Ч").replace(/ch/g, "ч")
    .replace(/Yo/g, "Ё").replace(/yo/g, "ё")
    .replace(/Yu/g, "Ю").replace(/yu/g, "ю")
    .replace(/Ya/g, "Я").replace(/ya/g, "я")
    .replace(/Ts/g, "Ц").replace(/ts/g, "ц");
  const map: Record<string, string> = {
    A: "А", B: "Б", D: "Д", E: "Е", F: "Ф", G: "Г", H: "Ҳ", I: "И", J: "Ж",
    K: "К", L: "Л", M: "М", N: "Н", O: "О", P: "П", Q: "Қ", R: "Р", S: "С",
    T: "Т", U: "У", V: "В", X: "Х", Y: "Й", Z: "З",
    a: "а", b: "б", d: "д", e: "е", f: "ф", g: "г", h: "ҳ", i: "и", j: "ж",
    k: "к", l: "л", m: "м", n: "н", o: "о", p: "п", q: "қ", r: "р", s: "с",
    t: "т", u: "у", v: "в", x: "х", y: "й", z: "з",
    "'": "ъ", "ʻ": "ъ", "ʼ": "ъ", "’": "ъ",
  };
  return s.replace(/[A-Za-z'ʻʼ’]/g, (ch) => map[ch] ?? ch);
}

const toDistrictCyr = (name: string): string => DISTRICT_CYR[name] ?? latinToCyrillic(name);
const toCategoryCyr = (name: string): string => CATEGORY_CYR[name] ?? latinToCyrillic(name);

const fmtInt = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
const fmtPct = (rate01: number): string => (rate01 * 100).toFixed(1).replace(".", ",");

const rPlain = (text: string, opts?: { bold?: boolean; color?: string; underline?: boolean }): TextRun =>
  new TextRun({
    text,
    font: FONT,
    size: SIZE_14PT,
    bold: opts?.bold,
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

    const [activeGroupsCount, districts, categories, issues, signals] = await Promise.all([
      this.prisma.telegramGroup.count({
        where: {
          leftAt: null,
          status: { notIn: ["left", "kicked"] },
          mahallaId: { not: null },
        },
      }),
      this.prisma.district.findMany({
        where: { isArchived: false },
        select: { id: true, name: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.issueCategory.findMany({
        where: { isActive: true, parentId: null },
        select: { id: true, name: true, orgName: true, sortOrder: true },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      }),
      this.prisma.issue.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        select: {
          status: true,
          dueAt: true,
          rejectPending: true,
          categoryId: true,
          mahalla: { select: { districtId: true } },
        },
      }),
      this.prisma.groupSignal.findMany({
        where: createdAtFilter ? { createdAt: createdAtFilter } : undefined,
        select: {
          status: true,
          severity: true,
          isDuplicate: true,
          categoryId: true,
          group: { select: { mahalla: { select: { districtId: true } } } },
        },
      }),
    ]);

    const grand = emptyBucket();
    const byDistrict = new Map<string, MetricsBucket>();
    for (const d of districts) byDistrict.set(d.id, emptyBucket());
    const byCategory = new Map<string, MetricsBucket>();
    for (const c of categories) byCategory.set(c.id, emptyBucket());

    const pushIssue = (b: MetricsBucket, issue: (typeof issues)[number]) => {
      b.issuesTotal += 1;
      if (issue.status === IssueStatus.resolved) b.issuesResolved += 1;
      else if (issue.status === IssueStatus.rejected) b.issuesRejected += 1;
      else {
        b.issuesActive += 1;
        if (issue.dueAt && issue.dueAt.getTime() < nowMs) b.issuesOverdue += 1;
        if (issue.rejectPending) b.issuesRejectPending += 1;
      }
    };

    const pushSig = (b: MetricsBucket, sig: (typeof signals)[number]) => {
      b.signalsTotal += 1;
      if (sig.status === SignalStatus.new) b.signalsNew += 1;
      else if (sig.status === SignalStatus.dismiss_pending) b.signalsPending += 1;
      else if (sig.status === SignalStatus.attached) b.signalsAttached += 1;
      else if (sig.status === SignalStatus.dismissed) b.signalsDismissed += 1;
    };

    for (const issue of issues) {
      pushIssue(grand, issue);
      const dId = issue.mahalla?.districtId ?? null;
      if (dId && byDistrict.has(dId)) pushIssue(byDistrict.get(dId)!, issue);
      if (issue.categoryId && byCategory.has(issue.categoryId)) pushIssue(byCategory.get(issue.categoryId)!, issue);
    }

    for (const sig of signals) {
      if (!sig.isDuplicate) {
        pushSig(grand, sig);
        const dId = sig.group?.mahalla?.districtId ?? null;
        if (dId && byDistrict.has(dId)) pushSig(byDistrict.get(dId)!, sig);
      }
      if (sig.categoryId && byCategory.has(sig.categoryId)) {
        pushSig(byCategory.get(sig.categoryId)!, sig);
      }
    }

    const districtList = districts.map((d) => {
      const b = byDistrict.get(d.id)!;
      const rate = overallRateOf(b);
      return { id: d.id, name: d.name, cyr: toDistrictCyr(d.name), b, rate };
    });

    const topDistricts = districtList
      .filter((d) => d.rate >= 0.7 && d.b.signalsNew < 20 && d.b.issuesResolved > 0)
      .sort((a, b) => b.rate - a.rate);

    const midDistricts = districtList
      .filter((d) => d.rate >= 0.4 && d.rate < 0.7 && d.b.signalsNew < 20 && d.b.issuesResolved > 0)
      .sort((a, b) => b.rate - a.rate);

    const laggingDistricts = districtList
      .filter((d) => d.rate < 0.4 || d.b.signalsNew >= 20 || d.b.issuesResolved === 0)
      .sort((a, b) => a.rate - b.rate || b.b.signalsNew - a.b.signalsNew);

    const categoryList = categories
      .map((c) => {
        const b = byCategory.get(c.id)!;
        const workload = b.issuesActive + b.issuesResolved + b.signalsNew + b.signalsPending;
        return { id: c.id, name: c.name, cyr: toCategoryCyr(c.name), b, rate: overallRateOf(b), workload };
      })
      .filter((c) => c.workload > 0);

    const worstCategories = [...categoryList]
      .filter((c) => c.rate < 0.5 || c.b.signalsNew >= 10 || c.b.issuesOverdue > 0)
      .sort((a, b) => a.rate - b.rate || b.b.signalsNew - a.b.signalsNew)
      .slice(0, 5);

    const grandRate = overallRateOf(grand);
    const periodNote =
      query.from && query.to
        ? `${query.from} – ${query.to} даврида `
        : query.from
          ? `${query.from} дан буён `
          : query.to
            ? `${query.to} гача `
            : "";

    const paragraphs: Paragraph[] = [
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
        spacing: { line: 276, after: 160 },
        children: [
          rPlain("1. “E-Murojaat” тизими бўйича", {
            bold: true,
            color: COLOR_PURPLE,
            underline: true,
          }),
        ],
      }),
      // 1. Overview paragraph
      bodyParagraph([
        rPlain(`“E-Murojaat” рақамли назорат тизими доирасида ${periodNote}вилоят бўйича жами `),
        ...rNumUnit(fmtInt(activeGroupsCount), "та"),
        rPlain(" маҳалла Telegram гуруҳларида доимий мониторинг олиб борилмоқда. Тизим орқали жами "),
        ...rNumUnit(fmtInt(grand.signalsTotal), "та"),
        rPlain(" сигнал аниқланган бўлиб, шундан "),
        ...rNumUnit(fmtInt(grand.signalsNew + grand.signalsPending), "та"),
        rPlain(" сигнал ҳали жавобсиз (кўриб чиқилмаган), "),
        ...rNumUnit(fmtInt(grand.signalsDismissed), "та"),
        rPlain(" сигнал муаммо эмас деб ёпилган. Шунингдек, жами "),
        ...rNumUnit(fmtInt(grand.issuesTotal), "та"),
        rPlain(" расмий мурожаат шакллантирилиб, улардан "),
        ...rNumUnit(fmtInt(grand.issuesResolved), "та"),
        rPlain(" мурожаат ижобий ҳал этилган, "),
        ...rNumUnit(fmtInt(grand.issuesActive), "та"),
        rPlain(" мурожаат ижро жараёнида (шундан "),
        ...rNumUnit(fmtInt(grand.issuesOverdue), "та"),
        rPlain(" муддати ўтган). Барча очиқ сигналлар ва мурожаатларни ҳисобга олган ҳолда вилоят бўйича умумий ижро кўрсаткичи "),
        ...rNumUnit(fmtPct(grandRate), "фоиз"),
        rPlain(" ни ташкил этмоқда."),
      ]),
    ];

    // 2. Top districts paragraph
    if (topDistricts.length > 0) {
      const topText = topDistricts
        .map((d) => `${d.cyr} (${fmtPct(d.rate)}%)`)
        .join(", ");
      paragraphs.push(
        bodyParagraph([
          rPlain("Ҳудудлар кесимида таҳлил қилинганда, мурожаатлар ва гуруҳ сигналлари билан тизимли ишлаб, юқори натижа кўрсатган — "),
          rPlain("яхши бажарган", { bold: true, color: COLOR_BLUE, underline: true }),
          rPlain(` ҳудудлар сирасига ${topText} киради (70 фоиз ва ундан юқори умумий ижро).`),
        ]),
      );
    } else {
      paragraphs.push(
        bodyParagraph([
          rPlain("Ҳудудлар кесимида таҳлил қилинганда, ҳозирги ҳолатга кўра умумий ижро кўрсаткичи 70 фоиздан юқори — "),
          rPlain("яхши бажарган", { bold: true, color: COLOR_BLUE, underline: true }),
          rPlain(" ҳудуд қайд этилмаган."),
        ]),
      );
    }

    // 3. Mid-tier districts paragraph
    if (midDistricts.length > 0) {
      const midText = midDistricts
        .map((d) => `${d.cyr} (${fmtPct(d.rate)}%)`)
        .join(", ");
      paragraphs.push(
        bodyParagraph([
          rPlain("Шу билан бирга, "),
          rPlain("ўрта кўрсаткич", { bold: true, color: COLOR_GREEN, underline: true }),
          rPlain(` (40–69,9 фоиз) қайд этган ҳудудлар — ${midText} бўлиб, уларда сигналларни тезкор расмийлаштириш ва муддати ўтишининг олдини олиш талаб этилади.`),
        ]),
      );
    }

    // 4. Critical negative paragraph ("Бироқ,")
    const lagNames = laggingDistricts
      .slice(0, 10)
      .map((d) => {
        const parts: string[] = [`${fmtPct(d.rate)}%`];
        if (d.b.signalsNew > 0) parts.push(`${d.b.signalsNew} та жавобсиз сигнал`);
        if (d.b.issuesResolved === 0) parts.push("0 та ҳал этилган мурожаат");
        return `${d.cyr} (${parts.join(", ")})`;
      })
      .join(", ");

    const criticalRuns: TextRun[] = [
      rPlain("Бироқ,", { bold: true, color: COLOR_BLACK, underline: true }),
      rPlain(" айрим шаҳар ва туманларда маҳалла гуруҳларидан тушаётган аҳоли сигналлари эътиборсиз қолдирилаётгани ҳамда мурожаатлар ижроси сустлиги кузатилмоқда. Хусусан, "),
      rPlain(
        lagNames || "барча ҳудудларда қўшимча назорат талаб этилади",
        { bold: true, color: COLOR_RED, underline: true },
      ),
      rPlain(" да умумий ижро даражаси пастлигича қолмоқда ва кўриб чиқилмаган сигналлар тўпланиб қолган."),
    ];

    if (worstCategories.length > 0) {
      const worstCatText = worstCategories
        .map((c) => `${c.cyr} (${fmtPct(c.rate)}%, ${c.b.signalsNew} та жавобсиз сигнал, ${c.b.issuesActive} та очиқ мурожаат)`)
        .join("; ");
      criticalRuns.push(
        rPlain(" Йўналишлар кесимида эса энг паст ижро кўрсаткичлари "),
        rPlain(worstCatText, { bold: true, color: COLOR_RED, underline: true }),
        rPlain(" йўналишларида қайд этилди."),
      );
    }
    paragraphs.push(bodyParagraph(criticalRuns));

    // 5. ТОПШИРИҚ section
    paragraphs.push(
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

    const topLagShort = laggingDistricts.slice(0, 6).map((d) => d.cyr).join(", ") || "барча шаҳар ва туманлар";
    const topWorstCatsShort = worstCategories.slice(0, 4).map((c) => c.cyr).join(", ") || "барча масъул ташкилотлар";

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

    paragraphs.push(
      directive([
        rPlain("1 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
        rPlain(` ${topLagShort} да йиғилиб қолган барча жавобсиз сигналларни (жами `),
        ...rNumUnit(fmtInt(grand.signalsNew), "та"),
        rPlain(") тўлиқ инвентаризациядан ўтказиб, ҳақиқий муаммоларни зудлик билан расмий мурожаатга айлантириш ва масъул ижрочиларга бириктириш;"),
      ]),
      directive([
        rPlain("3 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
        rPlain(` ижро кўрсаткичи паст бўлган ${topWorstCatsShort} йўналишлари раҳбарлари фаолиятини танқидий муҳокама қилиб, муддати ўтган (`),
        ...rNumUnit(fmtInt(grand.issuesOverdue), "та"),
        rPlain(") ва очиқ мурожаатларни тўлиқ ҳал этиш ҳамда аҳолига маҳалла гуруҳларида расмий жавоб бериш;"),
      ]),
      directive([
        rPlain("1 кун муддатда", { bold: true, color: COLOR_BLACK, underline: true }),
        rPlain(" барча 17 та йўналиш бўйича бириктирилган кузатувчиларнинг “E-Murojaat” тизими ва Telegram-бот орқали кунлик ижро интизомини қатъий назоратга олиш ҳамда амалга оширилган ишлар юзасидан вилоят ҳокимлигига ахборот киритиш."),
      ]),
    );

    const doc = new Document({
      sections: [
        {
          properties: {
            page: {
              size: { width: 11906, height: 16838 }, // A4 portrait
              margin: { top: 1134, bottom: 1134, left: 1417, right: 850 },
            },
          },
          children: paragraphs,
        },
      ],
    });

    const buffer = await Packer.toBuffer(doc);
    const filename = `E-Murojaat_Axborot_${formatTashkentDate(now)}.docx`;
    return { filename, file: Buffer.from(buffer) };
  }
}
