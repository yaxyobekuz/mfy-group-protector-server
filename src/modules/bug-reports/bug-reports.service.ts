import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { RequestUser } from "../../common/decorators";
import { PrismaService } from "../../prisma/prisma.service";
import { UploadsService } from "../uploads/uploads.service";
import type {
  CreateBugReportDto,
  ListBugReportsQuery,
  UpdateBugReportDto,
} from "./dto/bug-reports.dto";

const ADMIN_PUBLIC_ORIGIN = "https://admin.e-murojaat.org";
const SERVER_UPLOADS_ROOT = "/var/www/e-murojaat/server";

const ROLE_LABELS_RU: Record<string, string> = {
  owner: "владелец (owner)",
  admin: "областной админ (admin)",
  operator: "районный оператор (operator)",
  viewer: "наблюдатель / исполнитель (viewer)",
};

interface SavedScreenshot {
  path: string;
  originalName: string | null;
  size: number;
  mime: string;
}

interface RecentApiErrorItem {
  method?: string;
  path?: string;
  status?: number;
  message?: string;
  at?: string;
}

function formatTashkentTime(date: Date): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Asia/Tashkent",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function sanitizeClientMeta(raw: Record<string, unknown> | undefined): {
  userAgent: string | null;
  viewport: string | null;
  recentErrors: RecentApiErrorItem[];
} {
  if (!raw || typeof raw !== "object") {
    return { userAgent: null, viewport: null, recentErrors: [] };
  }
  const userAgent =
    typeof raw.userAgent === "string" ? raw.userAgent.trim().slice(0, 300) || null : null;
  const viewport =
    typeof raw.viewport === "string" ? raw.viewport.trim().slice(0, 60) || null : null;

  const recentErrors: RecentApiErrorItem[] = [];
  if (Array.isArray(raw.recentErrors)) {
    for (const item of raw.recentErrors.slice(0, 5)) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      recentErrors.push({
        method: typeof obj.method === "string" ? obj.method.slice(0, 12) : "GET",
        path: typeof obj.path === "string" ? obj.path.slice(0, 200) : "",
        status: typeof obj.status === "number" ? obj.status : undefined,
        message: typeof obj.message === "string" ? obj.message.slice(0, 240) : "",
        at: typeof obj.at === "string" ? obj.at.slice(0, 40) : undefined,
      });
    }
  }
  return { userAgent, viewport, recentErrors };
}

@Injectable()
export class BugReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly uploads: UploadsService,
  ) {}

  isReceiver(user: Pick<RequestUser, "role" | "username">): boolean {
    return user.role === "owner" || user.username.toLowerCase() === "x_user";
  }

  assertReceiver(user: Pick<RequestUser, "role" | "username">): void {
    if (!this.isReceiver(user)) {
      throw new ForbiddenException("Bu bo‘lim faqat tizim egasi uchun ochiq");
    }
  }

  private buildReadyPrompt(input: {
    publicNo: string;
    createdAt: Date;
    reporterName: string;
    reporterUsername: string;
    reporterRole: string;
    districtName: string | null;
    categoryName: string | null;
    pageUrl: string;
    pagePath: string;
    description: string;
    screenshots: SavedScreenshot[];
    clientMeta: {
      userAgent: string | null;
      viewport: string | null;
      recentErrors: RecentApiErrorItem[];
    };
  }): string {
    const roleLabel = ROLE_LABELS_RU[input.reporterRole] ?? input.reporterRole;
    const whoParts = [
      `${input.reporterName} (@${input.reporterUsername}, роль: ${roleLabel})`,
      input.districtName ? `район: ${input.districtName}` : null,
      input.categoryName ? `направление: ${input.categoryName}` : null,
    ].filter(Boolean);

    const lines: string[] = [
      `Сотрудник E-Murojaat сообщил о проблеме в системе (${input.publicNo}):`,
      "",
      `- Кто сообщил: ${whoParts.join(" · ")}`,
      `- Страница: ${input.pageUrl || input.pagePath}`,
      `- Время: ${formatTashkentTime(input.createdAt)} (Ташкент)`,
    ];

    if (input.clientMeta.viewport) {
      lines.push(`- Экран: ${input.clientMeta.viewport}`);
    }

    lines.push("", "Описание проблемы от сотрудника:", input.description.trim());

    if (input.screenshots.length > 0) {
      lines.push("", `Прикреплённые скриншоты (${input.screenshots.length} шт.):`);
      input.screenshots.forEach((shot, i) => {
        const publicUrl = `${ADMIN_PUBLIC_ORIGIN}${shot.path}`;
        const serverPath = `${SERVER_UPLOADS_ROOT}${shot.path}`;
        lines.push(`${i + 1}. ${publicUrl} (файл на сервере: ${serverPath})`);
      });
    }

    if (input.clientMeta.recentErrors.length > 0) {
      lines.push("", "Последние ошибки API на странице (пойманы автоматически):");
      for (const err of input.clientMeta.recentErrors) {
        lines.push(
          `- ${err.method ?? "REQ"} ${err.path ?? ""} -> HTTP ${err.status ?? "?"}: ${err.message ?? ""}`,
        );
      }
    }

    lines.push(
      "",
      "Задача: проверь указанную страницу, скриншоты (если есть — прочитай файлы на сервере) и логи/код, найди точную причину проблемы и исправь её.",
    );

    return lines.join("\n");
  }

  private async nextPublicNo(): Promise<string> {
    const count = await this.prisma.systemBugReport.count();
    const candidate = `BUG-${String(count + 1).padStart(4, "0")}`;
    const exists = await this.prisma.systemBugReport.findUnique({
      where: { publicNo: candidate },
      select: { id: true },
    });
    if (!exists) return candidate;
    return `BUG-${Date.now().toString().slice(-6)}`;
  }

  async create(user: RequestUser, dto: CreateBugReportDto) {
    const description = dto.description.trim();
    if (description.length < 5) {
      throw new BadRequestException("Muammoni kamida 5 ta belgi bilan yozing");
    }

    const screenshots: SavedScreenshot[] = [];
    for (const token of (dto.attachmentTokens ?? []).slice(0, 4)) {
      const ref = this.uploads.resolveToken(token);
      if (!ref || ref.kind !== "photo") continue;
      screenshots.push({
        path: ref.path,
        originalName: ref.originalName,
        size: ref.size,
        mime: ref.mime,
      });
    }

    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: {
        firstName: true,
        lastName: true,
        username: true,
        role: true,
        scopeKind: true,
        district: { select: { name: true } },
        viewCategory: { select: { name: true } },
        assignmentRules: {
          take: 2,
          select: { category: { select: { name: true } } },
        },
      },
    });

    const reporterName =
      [dbUser?.firstName, dbUser?.lastName].filter(Boolean).join(" ").trim() || user.username;
    const districtName = dbUser?.district?.name ?? null;
    const categoryNames = [
      dbUser?.viewCategory?.name,
      ...(dbUser?.assignmentRules ?? []).map((r) => r.category.name),
    ].filter((v): v is string => Boolean(v));
    const categoryName = categoryNames.length > 0 ? Array.from(new Set(categoryNames)).join(", ") : null;

    const cleanMeta = sanitizeClientMeta(dto.clientMeta);
    const createdAt = new Date();
    const publicNo = await this.nextPublicNo();
    const pageUrl = dto.pageUrl.trim().slice(0, 1000);
    const pagePath = dto.pagePath.trim().slice(0, 500);

    const generatedPrompt = this.buildReadyPrompt({
      publicNo,
      createdAt,
      reporterName,
      reporterUsername: user.username,
      reporterRole: user.role,
      districtName,
      categoryName,
      pageUrl,
      pagePath,
      description,
      screenshots,
      clientMeta: cleanMeta,
    });

    const created = await this.prisma.systemBugReport.create({
      data: {
        publicNo,
        status: "new",
        reporterId: user.id,
        reporterName,
        reporterUsername: user.username,
        reporterRole: user.role,
        reporterScope: user.scopeKind,
        districtName,
        categoryName,
        pageUrl,
        pagePath,
        description,
        screenshots: screenshots as unknown as Prisma.InputJsonValue,
        clientMeta: cleanMeta as unknown as Prisma.InputJsonValue,
        generatedPrompt,
        createdAt,
      },
      select: { id: true, publicNo: true, createdAt: true },
    });

    return created;
  }

  async unreadCount(user: RequestUser): Promise<{ unread: number; allowed: boolean }> {
    if (!this.isReceiver(user)) {
      return { unread: 0, allowed: false };
    }
    const unread = await this.prisma.systemBugReport.count({ where: { status: "new" } });
    return { unread, allowed: true };
  }

  async list(user: RequestUser, query: ListBugReportsQuery) {
    this.assertReceiver(user);
    const where: Prisma.SystemBugReportWhereInput = {};
    if (query.status && query.status !== "all") {
      where.status = query.status;
    }
    const q = query.search?.trim();
    if (q) {
      where.OR = [
        { publicNo: { contains: q, mode: "insensitive" } },
        { description: { contains: q, mode: "insensitive" } },
        { reporterName: { contains: q, mode: "insensitive" } },
        { reporterUsername: { contains: q, mode: "insensitive" } },
        { pagePath: { contains: q, mode: "insensitive" } },
        { districtName: { contains: q, mode: "insensitive" } },
      ];
    }

    const skip = (query.page - 1) * query.limit;
    const [items, total, byStatus] = await Promise.all([
      this.prisma.systemBugReport.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: query.limit,
      }),
      this.prisma.systemBugReport.count({ where }),
      this.prisma.systemBugReport.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
    ]);

    const counts = { new: 0, in_progress: 0, resolved: 0, total: 0 };
    for (const row of byStatus) {
      if (row.status === "new") counts.new = row._count._all;
      if (row.status === "in_progress") counts.in_progress = row._count._all;
      if (row.status === "resolved") counts.resolved = row._count._all;
      counts.total += row._count._all;
    }

    return {
      items,
      total,
      page: query.page,
      limit: query.limit,
      hasMore: skip + items.length < total,
      counts,
    };
  }

  async update(user: RequestUser, id: string, dto: UpdateBugReportDto) {
    this.assertReceiver(user);
    const existing = await this.prisma.systemBugReport.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Xabar topilmadi");

    return this.prisma.systemBugReport.update({
      where: { id },
      data: {
        ...(dto.status ? { status: dto.status } : {}),
        ...(dto.status === "resolved"
          ? { resolvedAt: new Date() }
          : dto.status
            ? { resolvedAt: null }
            : {}),
        ...(dto.ownerNote !== undefined ? { ownerNote: dto.ownerNote.trim() || null } : {}),
      },
    });
  }

  async remove(user: RequestUser, id: string) {
    this.assertReceiver(user);
    const existing = await this.prisma.systemBugReport.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Xabar topilmadi");
    await this.prisma.systemBugReport.delete({ where: { id } });
    return { id, deleted: true };
  }
}
