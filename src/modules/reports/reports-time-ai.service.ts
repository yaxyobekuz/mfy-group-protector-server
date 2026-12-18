import { ForbiddenException, Injectable, Logger } from "@nestjs/common";
import { SignalStatus } from "@prisma/client";
import OpenAI from "openai";
import { TASHKENT_OFFSET_MINUTES, tashkentDayStart } from "../../common/date.util";
import { isProvinceWide, type ScopeContext } from "../../common/scope.util";
import { env } from "../../config/env.config";
import { PrismaService } from "../../prisma/prisma.service";
import { MODEL } from "../signals/ai/signal-ai.constants";
import type { TimeAnalysisQuery, TimeAnalysisSource } from "./dto/reports.dto";

const WEEKDAY_LABELS = [
  { full: "Dushanba", short: "Du" },
  { full: "Seshanba", short: "Se" },
  { full: "Chorshanba", short: "Ch" },
  { full: "Payshanba", short: "Pa" },
  { full: "Juma", short: "Ju" },
  { full: "Shanba", short: "Sh" },
  { full: "Yakshanba", short: "Ya" },
] as const;

const TIME_BANDS = [
  { id: "night", label: "Tun", range: "00:00–06:00", start: 0, end: 6 },
  { id: "morning", label: "Tong", range: "06:00–12:00", start: 6, end: 12 },
  { id: "afternoon", label: "Kunduz", range: "12:00–18:00", start: 12, end: 18 },
  { id: "evening", label: "Kechqurun", range: "18:00–24:00", start: 18, end: 24 },
] as const;

const AI_CACHE_TTL_MS = 30 * 60 * 1000;
const AI_CACHE_MAX = 200;

export interface TimeAnalysisDirectionRow {
  categoryId: string;
  name: string;
  orgName: string | null;
  color: string | null;
  total: number;
  prevTotal: number;
  deltaPct: number | null;
  sharePct: number;
  hourly: number[];
  weekday: number[];
  peakHour: number;
  peakHourLabel: string;
  peakHourCount: number;
  peakWindow: string;
  peakWindowCount: number;
  peakWindowSharePct: number;
  peakWeekday: number;
  peakWeekdayLabel: string;
  peakWeekdayCount: number;
  topAreas: Array<{ name: string; count: number }>;
}

export interface TimeBandSummary {
  id: string;
  label: string;
  range: string;
  count: number;
  sharePct: number;
  topDirection: { name: string; count: number; color: string | null } | null;
}

export interface TimeAnalysisAiInsight {
  generatedAt: string;
  cached: boolean;
  model: string | null;
  mode: "ai" | "heuristic";
  headline: string;
  overview: string;
  peakPatterns: Array<{ direction: string; window: string; detail: string }>;
  anomalies: string[];
  recommendations: string[];
}

export interface TimeAnalysisResponse {
  meta: {
    days: number;
    source: TimeAnalysisSource;
    district: { id: string; name: string } | null;
    isDistrictScoped: boolean;
    generatedAt: string;
  };
  summary: {
    total: number;
    prevTotal: number;
    deltaPct: number | null;
    issuesCount: number;
    signalsCount: number;
    peakHour: { hour: number; label: string; count: number; sharePct: number } | null;
    peakWeekday: {
      day: number;
      label: string;
      shortLabel: string;
      count: number;
      sharePct: number;
    } | null;
    topDirection: {
      categoryId: string;
      name: string;
      color: string | null;
      count: number;
      sharePct: number;
      peakWindow: string;
      peakWeekday: string;
    } | null;
    timeBands: TimeBandSummary[];
  };
  hourlyTotals: number[];
  weekdayTotals: number[];
  directions: TimeAnalysisDirectionRow[];
  aiInsight: TimeAnalysisAiInsight;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");
const hourRangeLabel = (hour: number): string => `${pad2(hour)}:00–${pad2((hour + 1) % 24)}:00`;

const toTashkentParts = (date: Date): { hour: number; weekday: number } => {
  const shifted = new Date(date.getTime() + TASHKENT_OFFSET_MINUTES * 60_000);
  const hour = shifted.getUTCHours();
  // JS getUTCDay(): 0=Sun..6=Sat -> convert to 0=Mon..6=Sun
  const weekday = (shifted.getUTCDay() + 6) % 7;
  return { hour, weekday };
};

const round1 = (value: number): number => Math.round(value * 10) / 10;

const calcDeltaPct = (curr: number, prev: number, minPrev = 10): number | null => {
  if (prev < minPrev) return null;
  const pct = round1(((curr - prev) / prev) * 100);
  if (Math.abs(pct) > 500) return null;
  return pct;
};

const best3HourWindow = (hourly: number[]): { start: number; count: number; label: string } => {
  let bestStart = 0;
  let bestSum = -1;
  for (let h = 0; h < 24; h++) {
    const sum = hourly[h]! + hourly[(h + 1) % 24]! + hourly[(h + 2) % 24]!;
    if (sum > bestSum) {
      bestSum = sum;
      bestStart = h;
    }
  }
  const end = (bestStart + 3) % 24;
  return {
    start: bestStart,
    count: Math.max(0, bestSum),
    label: `${pad2(bestStart)}:00–${pad2(end)}:00`,
  };
};

interface CachedInsight {
  expiresAt: number;
  data: TimeAnalysisAiInsight;
}

@Injectable()
export class ReportsTimeAiService {
  private readonly logger = new Logger(ReportsTimeAiService.name);
  private readonly insightCache = new Map<string, CachedInsight>();
  private readonly inFlight = new Map<string, Promise<TimeAnalysisAiInsight>>();

  constructor(private readonly prisma: PrismaService) {}

  async analyze(scope: ScopeContext, query: TimeAnalysisQuery): Promise<TimeAnalysisResponse> {
    if (!["owner", "admin", "operator"].includes(scope.role)) {
      throw new ForbiddenException("AI tahlil faqat tuman operatori va administratorlar uchun");
    }

    const provinceWide = isProvinceWide(scope);
    const effectiveDistrictId = provinceWide
      ? query.districtId?.trim() || null
      : scope.districtId ?? null;

    if (!provinceWide && !effectiveDistrictId) {
      throw new ForbiddenException("Hudud biriktirilmagan");
    }

    const days = [7, 30, 90].includes(query.days) ? query.days : Math.min(90, Math.max(7, query.days || 30));
    const source: TimeAnalysisSource =
      query.source === "signals" || query.source === "all" ? query.source : "issues";

    const currentFrom = tashkentDayStart(-(days - 1));
    const prevFrom = tashkentDayStart(-(days * 2 - 1));

    const [topCategories, allCategories, district] = await Promise.all([
      this.prisma.issueCategory.findMany({
        where: { isActive: true, parentId: null },
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        select: { id: true, name: true, orgName: true, color: true },
      }),
      this.prisma.issueCategory.findMany({
        select: { id: true, parentId: true },
      }),
      effectiveDistrictId
        ? this.prisma.district.findUnique({
            where: { id: effectiveDistrictId },
            select: { id: true, name: true },
          })
        : Promise.resolve(null),
    ]);

    const parentMap = new Map<string, string>();
    for (const c of allCategories) {
      parentMap.set(c.id, c.parentId ?? c.id);
    }
    const catInfo = new Map(topCategories.map((c) => [c.id, c]));

    const includeIssues = source === "issues" || source === "all";
    const includeSignals = source === "signals" || source === "all";

    const issueWhere = {
      createdAt: { gte: prevFrom },
      ...(effectiveDistrictId ? { mahalla: { districtId: effectiveDistrictId } } : {}),
    };

    // For `all`, include only unattached non-dismissed signals so signal-derived issues are not double-counted.
    const signalWhere = {
      createdAt: { gte: prevFrom },
      status:
        source === "all"
          ? { in: [SignalStatus.new, SignalStatus.dismiss_pending] }
          : { not: SignalStatus.dismissed },
      categoryId: { not: null },
      ...(effectiveDistrictId ? { group: { mahalla: { districtId: effectiveDistrictId } } } : {}),
    };

    const [issues, signals] = await Promise.all([
      includeIssues
        ? this.prisma.issue.findMany({
            where: issueWhere,
            select: {
              createdAt: true,
              categoryId: true,
              mahalla: { select: { name: true, district: { select: { name: true } } } },
            },
          })
        : Promise.resolve([]),
      includeSignals
        ? this.prisma.groupSignal.findMany({
            where: signalWhere,
            select: {
              sentAt: true,
              createdAt: true,
              categoryId: true,
              group: {
                select: {
                  mahalla: { select: { name: true, district: { select: { name: true } } } },
                },
              },
            },
          })
        : Promise.resolve([]),
    ]);

    type Acc = {
      total: number;
      prevTotal: number;
      hourly: number[];
      weekday: number[];
      areas: Map<string, number>;
    };
    const byDirection = new Map<string, Acc>();
    const ensureAcc = (dirId: string): Acc => {
      let acc = byDirection.get(dirId);
      if (!acc) {
        acc = {
          total: 0,
          prevTotal: 0,
          hourly: new Array<number>(24).fill(0),
          weekday: new Array<number>(7).fill(0),
          areas: new Map<string, number>(),
        };
        byDirection.set(dirId, acc);
      }
      return acc;
    };

    const hourlyTotals = new Array<number>(24).fill(0);
    const weekdayTotals = new Array<number>(7).fill(0);
    let total = 0;
    let prevTotal = 0;
    let issuesCount = 0;
    let signalsCount = 0;
    const currentFromMs = currentFrom.getTime();

    const ingest = (
      ts: Date,
      rawCategoryId: string | null,
      areaLabel: string | null,
      kind: "issue" | "signal",
    ) => {
      if (!rawCategoryId) return;
      const topId = parentMap.get(rawCategoryId) ?? rawCategoryId;
      if (!catInfo.has(topId)) return;
      const acc = ensureAcc(topId);

      if (ts.getTime() < currentFromMs) {
        acc.prevTotal += 1;
        prevTotal += 1;
        return;
      }

      const { hour, weekday } = toTashkentParts(ts);
      acc.total += 1;
      acc.hourly[hour]! += 1;
      acc.weekday[weekday]! += 1;
      if (areaLabel) {
        acc.areas.set(areaLabel, (acc.areas.get(areaLabel) ?? 0) + 1);
      }
      hourlyTotals[hour]! += 1;
      weekdayTotals[weekday]! += 1;
      total += 1;
      if (kind === "issue") issuesCount += 1;
      else signalsCount += 1;
    };

    for (const row of issues) {
      const area = effectiveDistrictId
        ? row.mahalla?.name ?? null
        : row.mahalla?.district?.name ?? null;
      ingest(row.createdAt, row.categoryId, area, "issue");
    }

    for (const row of signals) {
      const area = effectiveDistrictId
        ? row.group.mahalla?.name ?? null
        : row.group.mahalla?.district?.name ?? null;
      ingest(row.sentAt ?? row.createdAt, row.categoryId, area, "signal");
    }

    const directions: TimeAnalysisDirectionRow[] = [];
    for (const cat of topCategories) {
      const acc = byDirection.get(cat.id);
      if (!acc || (acc.total === 0 && acc.prevTotal === 0)) continue;

      let peakHour = 0;
      let peakHourCount = -1;
      for (let h = 0; h < 24; h++) {
        if (acc.hourly[h]! > peakHourCount) {
          peakHourCount = acc.hourly[h]!;
          peakHour = h;
        }
      }

      let peakWeekday = 0;
      let peakWeekdayCount = -1;
      for (let d = 0; d < 7; d++) {
        if (acc.weekday[d]! > peakWeekdayCount) {
          peakWeekdayCount = acc.weekday[d]!;
          peakWeekday = d;
        }
      }

      const win = best3HourWindow(acc.hourly);
      const topAreas = [...acc.areas.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([name, count]) => ({ name, count }));

      directions.push({
        categoryId: cat.id,
        name: cat.name,
        orgName: cat.orgName ?? null,
        color: cat.color ?? null,
        total: acc.total,
        prevTotal: acc.prevTotal,
        deltaPct: calcDeltaPct(acc.total, acc.prevTotal, 10),
        sharePct: total > 0 ? round1((acc.total / total) * 100) : 0,
        hourly: acc.hourly,
        weekday: acc.weekday,
        peakHour,
        peakHourLabel: hourRangeLabel(peakHour),
        peakHourCount: Math.max(0, peakHourCount),
        peakWindow: win.label,
        peakWindowCount: win.count,
        peakWindowSharePct: acc.total > 0 ? round1((win.count / acc.total) * 100) : 0,
        peakWeekday,
        peakWeekdayLabel: WEEKDAY_LABELS[peakWeekday]!.full,
        peakWeekdayCount: Math.max(0, peakWeekdayCount),
        topAreas,
      });
    }

    directions.sort((a, b) => b.total - a.total || b.prevTotal - a.prevTotal);

    let peakHourIdx = -1;
    let peakHourVal = 0;
    for (let h = 0; h < 24; h++) {
      if (hourlyTotals[h]! > peakHourVal) {
        peakHourVal = hourlyTotals[h]!;
        peakHourIdx = h;
      }
    }

    let peakDayIdx = -1;
    let peakDayVal = 0;
    for (let d = 0; d < 7; d++) {
      if (weekdayTotals[d]! > peakDayVal) {
        peakDayVal = weekdayTotals[d]!;
        peakDayIdx = d;
      }
    }

    const timeBands: TimeBandSummary[] = TIME_BANDS.map((band) => {
      let bandCount = 0;
      for (let h = band.start; h < band.end; h++) bandCount += hourlyTotals[h]!;
      let topDir: { name: string; count: number; color: string | null } | null = null;
      for (const dir of directions) {
        let dirBand = 0;
        for (let h = band.start; h < band.end; h++) dirBand += dir.hourly[h]!;
        if (dirBand > 0 && (!topDir || dirBand > topDir.count)) {
          topDir = { name: dir.name, count: dirBand, color: dir.color };
        }
      }
      return {
        id: band.id,
        label: band.label,
        range: band.range,
        count: bandCount,
        sharePct: total > 0 ? round1((bandCount / total) * 100) : 0,
        topDirection: topDir,
      };
    });

    const lead = directions.find((d) => d.total > 0) ?? null;

    const summary: TimeAnalysisResponse["summary"] = {
      total,
      prevTotal,
      deltaPct: calcDeltaPct(total, prevTotal, 25),
      issuesCount,
      signalsCount,
      peakHour:
        peakHourIdx >= 0
          ? {
              hour: peakHourIdx,
              label: hourRangeLabel(peakHourIdx),
              count: peakHourVal,
              sharePct: total > 0 ? round1((peakHourVal / total) * 100) : 0,
            }
          : null,
      peakWeekday:
        peakDayIdx >= 0
          ? {
              day: peakDayIdx,
              label: WEEKDAY_LABELS[peakDayIdx]!.full,
              shortLabel: WEEKDAY_LABELS[peakDayIdx]!.short,
              count: peakDayVal,
              sharePct: total > 0 ? round1((peakDayVal / total) * 100) : 0,
            }
          : null,
      topDirection: lead
        ? {
            categoryId: lead.categoryId,
            name: lead.name,
            color: lead.color,
            count: lead.total,
            sharePct: lead.sharePct,
            peakWindow: lead.peakWindow,
            peakWeekday: lead.peakWeekdayLabel,
          }
        : null,
      timeBands,
    };

    const cacheKey = `${effectiveDistrictId ?? "province"}:${days}:${source}`;
    const aiInsight = await this.getOrGenerateInsight(
      cacheKey,
      {
        days,
        source,
        districtName: district?.name ?? null,
        summary,
        hourlyTotals,
        weekdayTotals,
        directions: directions.slice(0, 10),
      },
      Boolean(query.refresh),
    );

    return {
      meta: {
        days,
        source,
        district,
        isDistrictScoped: !provinceWide,
        generatedAt: new Date().toISOString(),
      },
      summary,
      hourlyTotals,
      weekdayTotals,
      directions,
      aiInsight,
    };
  }

  private async getOrGenerateInsight(
    cacheKey: string,
    payload: {
      days: number;
      source: TimeAnalysisSource;
      districtName: string | null;
      summary: TimeAnalysisResponse["summary"];
      hourlyTotals: number[];
      weekdayTotals: number[];
      directions: TimeAnalysisDirectionRow[];
    },
    forceRefresh: boolean,
  ): Promise<TimeAnalysisAiInsight> {
    const now = Date.now();
    if (!forceRefresh) {
      const hit = this.insightCache.get(cacheKey);
      if (hit && hit.expiresAt > now) {
        return { ...hit.data, cached: true };
      }
    }

    if (payload.summary.total === 0) {
      return this.buildHeuristicInsight(payload);
    }

    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight) return existingFlight;

    const promise = this.callAiForInsight(payload)
      .catch((error: unknown) => {
        this.logger.warn(`AI time-analysis xatosi: ${(error as Error).message}`);
        return this.buildHeuristicInsight(payload);
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });

    this.inFlight.set(cacheKey, promise);
    const result = await promise;

    if (this.insightCache.size >= AI_CACHE_MAX) {
      const oldestKey = this.insightCache.keys().next().value;
      if (oldestKey) this.insightCache.delete(oldestKey);
    }
    this.insightCache.set(cacheKey, { expiresAt: Date.now() + AI_CACHE_TTL_MS, data: result });
    return result;
  }

  private async callAiForInsight(payload: {
    days: number;
    source: TimeAnalysisSource;
    districtName: string | null;
    summary: TimeAnalysisResponse["summary"];
    hourlyTotals: number[];
    weekdayTotals: number[];
    directions: TimeAnalysisDirectionRow[];
  }): Promise<TimeAnalysisAiInsight> {
    if (!env.aiApiKey) {
      return this.buildHeuristicInsight(payload);
    }

    const sourceName =
      payload.source === "signals"
        ? "guruh signallari"
        : payload.source === "all"
          ? "murojaatlar va faol signallar"
          : "rasmiy murojaatlar";

    const compactData = {
      hudud: payload.districtName ?? "Andijon viloyati (barcha tumanlar)",
      davrKun: payload.days,
      manba: sourceName,
      jami: payload.summary.total,
      oldingiDavr: payload.summary.prevTotal,
      ozgarishFoiz: payload.summary.deltaPct,
      engFaolSoat: payload.summary.peakHour,
      engFaolKun: payload.summary.peakWeekday,
      kunQismlari: payload.summary.timeBands.map((b) => ({
        qism: `${b.label} (${b.range})`,
        soni: b.count,
        ulush: b.sharePct,
        yetakchi: b.topDirection?.name ?? null,
      })),
      yonalishlar: payload.directions.slice(0, 8).map((d) => ({
        nomi: d.name,
        soni: d.total,
        ulush: d.sharePct,
        ozgarishFoiz: d.deltaPct,
        pikOraliq: d.peakWindow,
        pikOraliqUlush: d.peakWindowSharePct,
        pikSoat: d.peakHourLabel,
        pikKun: d.peakWeekdayLabel,
        faolHududlar: d.topAreas.map((a) => `${a.name} (${a.count})`),
      })),
    };

    const ai = new OpenAI({
      apiKey: env.aiApiKey,
      baseURL: env.aiBaseUrl,
      timeout: 22_000,
      maxRetries: 0,
    });

    const systemPrompt =
      "Sen Andijon viloyati E-Murojaat tizimi tahlilchisisiz. Berilgan aniq statistika asosida qaysi vaqtda va qaysi kunlarda qaysi yo'nalish bo'yicha murojaatlar ko'payayotganini lo'nda, aniq va amaliy tilda o'zbek tilida (lotin yozuvida) tushuntirib ber. " +
      "HECH QACHON berilgan raqamlardan tashqari o'ylab topilgan fakt, MFY yoki foiz yozma. Agar `ozgarishFoiz` null bo'lsa, oldingi davrga nisbatan foizli o'sishni hisoblama va yozma — buning o'rniga pik soatlar, kun qismlari, yetakchi yo'nalishlar va faol hududlarga e'tibor qarat. Har bir fikr qisqa, rahbar va tuman operatori darhol qaror qabul qila oladigan bo'lsin.";

    const completion = await ai.chat.completions.create({
      model: MODEL,
      temperature: 0.2,
      max_tokens: 1400,
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content:
            "Quyidagi ma'lumotlar asosida qisqa va aniq tahlil tayyorla (JSON formatida):\n" +
            JSON.stringify(compactData),
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "time_direction_analysis",
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["headline", "overview", "peakPatterns", "anomalies", "recommendations"],
            properties: {
              headline: { type: "string" },
              overview: { type: "string" },
              peakPatterns: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["direction", "window", "detail"],
                  properties: {
                    direction: { type: "string" },
                    window: { type: "string" },
                    detail: { type: "string" },
                  },
                },
              },
              anomalies: { type: "array", items: { type: "string" } },
              recommendations: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    });

    const raw = completion.choices[0]?.message?.content?.trim();
    if (!raw) return this.buildHeuristicInsight(payload);
    const parsed = JSON.parse(raw) as Partial<TimeAnalysisAiInsight>;
    if (!parsed.headline || !parsed.overview) {
      return this.buildHeuristicInsight(payload);
    }

    return {
      generatedAt: new Date().toISOString(),
      cached: false,
      model: MODEL,
      mode: "ai",
      headline: String(parsed.headline).slice(0, 220),
      overview: String(parsed.overview).slice(0, 700),
      peakPatterns: Array.isArray(parsed.peakPatterns)
        ? parsed.peakPatterns.slice(0, 5).map((p) => ({
            direction: String(p.direction ?? "").slice(0, 120),
            window: String(p.window ?? "").slice(0, 80),
            detail: String(p.detail ?? "").slice(0, 260),
          }))
        : [],
      anomalies: Array.isArray(parsed.anomalies)
        ? parsed.anomalies.slice(0, 4).map((a) => String(a).slice(0, 240))
        : [],
      recommendations: Array.isArray(parsed.recommendations)
        ? parsed.recommendations.slice(0, 4).map((r) => String(r).slice(0, 240))
        : [],
    };
  }

  private buildHeuristicInsight(payload: {
    days: number;
    source: TimeAnalysisSource;
    districtName: string | null;
    summary: TimeAnalysisResponse["summary"];
    directions: TimeAnalysisDirectionRow[];
  }): TimeAnalysisAiInsight {
    const areaTitle = payload.districtName ?? "viloyat";
    const { total, peakHour, peakWeekday, topDirection, deltaPct } = payload.summary;

    if (total === 0 || !topDirection) {
      return {
        generatedAt: new Date().toISOString(),
        cached: false,
        model: null,
        mode: "heuristic",
        headline: `Oxirgi ${payload.days} kunda ${areaTitle} bo‘yicha ma’lumot topilmadi`,
        overview: "Tanlangan davr va filtrlar bo‘yicha tahlil qilish uchun yetarli yozuv mavjud emas.",
        peakPatterns: [],
        anomalies: [],
        recommendations: ["Davrni 30 yoki 90 kunga kengaytirib ko‘ring."],
      };
    }

    const deltaText =
      deltaPct === null
        ? ""
        : deltaPct > 0
          ? ` (oldingi ${payload.days} kunga nisbatan +${deltaPct}% o‘sish)`
          : deltaPct < 0
            ? ` (oldingi ${payload.days} kunga nisbatan ${deltaPct}% kamayish)`
            : " (oldingi davr bilan teng)";

    const peakPatterns = payload.directions.slice(0, 4).map((d) => ({
      direction: d.name,
      window: `${d.peakWindow} · ${d.peakWeekdayLabel}`,
      detail: `${d.total} ta (${d.sharePct}%), eng katta oqim ${d.peakWindow} oralig‘ida (${d.peakWindowSharePct}%)${
        d.topAreas.length ? ` — asosan ${d.topAreas.map((a) => a.name).join(", ")}` : ""
      }.`,
    }));

    const anomalies = payload.directions
      .filter((d) => d.total >= 5 && d.deltaPct !== null && d.deltaPct >= 25)
      .slice(0, 3)
      .map(
        (d) =>
          `${d.name}: oldingi davrga nisbatan +${d.deltaPct}% o‘sish (${d.prevTotal} → ${d.total}), pik vaqti ${d.peakWindow}.`,
      );

    const recommendations = [
      peakHour
        ? `${peakHour.label} oralig‘ida navbatchi operator va mas’ullar javob berish tezligini kuchaytirish tavsiya etiladi.`
        : "Pik soatlarda navbatchilikni kuchaytiring.",
      `${topDirection.name} bo‘yicha ${topDirection.peakWindow} dan avval profilaktik ogohlantirish va rejaviy nazorat o‘tkazing.`,
    ];

    return {
      generatedAt: new Date().toISOString(),
      cached: false,
      model: null,
      mode: "heuristic",
      headline: `${topDirection.name} yetakchi (${topDirection.sharePct}%), eng yuqori oqim — ${peakHour?.label ?? "—"}`,
      overview: `Oxirgi ${payload.days} kunda ${areaTitle} bo‘yicha jami ${total} ta yozuv qayd etildi${deltaText}. Eng faol soat ${
        peakHour ? `${peakHour.label} (${peakHour.count} ta)` : "—"
      }, eng faol hafta kuni esa ${peakWeekday ? `${peakWeekday.label} (${peakWeekday.count} ta)` : "—"}.`,
      peakPatterns,
      anomalies,
      recommendations,
    };
  }
}
