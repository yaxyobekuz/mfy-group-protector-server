/**
 * MUAMMO ENDPOINT'LARI.
 *
 * ⚠️ `DELETE` YO'Q. Muammo o'chirilmaydi — rad etiladi (`rejected`)
 * sababi bilan. Rasmiy navbatdan yozuvni yo'q qilish "bu murojaat
 * umuman bo'lmagan" degan ma'noni berardi va hisobot raqamlari
 * orqaga ketardi.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";

import {
  CurrentUser, BotOnly,
  RequirePermissions,
  type RequestUser,
} from "../../common/decorators";
import { PaginationQuery } from "../../common/dto/pagination.dto";
import { toScope } from "../../common/scope.util";
import { MAX_FILE_SIZE } from "../uploads/uploads.constants";
import { UploadsService } from "../uploads/uploads.service";
import { AssignmentRulesService } from "./assignment-rules.service";
import { CategoriesService } from "./categories.service";
import { IssuesService } from "./issues.service";
import {
  AddCommentDto, ApproveAiReturnedDto, CitizenReplyDto, CitizenVerifyDto, CoachReplyDto, ConfirmAiReturnDto, OpenThreadDto,
  AssignIssueDto,
  CreateCategoryDto,
  CreateIssueDto, DistributeIssueDto,
  ListAssignmentRulesQuery,
  ListIssuesQuery,
  ResolveIssueDto,
  SaveAssignmentRuleDto,
} from "./dto/issues.dto";
import { ReturnApprovalDto, UpdateCategoryDto, UpdateIssueCategoryDto, UpdateIssueTerritoryDto } from "./dto/issues.dto";

@Controller("issues")
export class IssuesController {
  constructor(
    private readonly issues: IssuesService,
    private readonly rules: AssignmentRulesService,
    private readonly uploads: UploadsService,
  ) {}

  @BotOnly()
  @Post("comments/open-thread")
  openThread(@Body() dto:OpenThreadDto){return this.issues.openThread(dto);}

  @BotOnly()
  @Post("comments/receive")
  receive(@Body() dto:CitizenReplyDto){return this.issues.receiveReply(dto);}

  @BotOnly()
  @Post("citizen-verify")
  @HttpCode(200)
  citizenVerify(@Body() dto: CitizenVerifyDto) {
    return this.issues.recordCitizenVerification(dto);
  }

  @Get()
  @RequirePermissions("issues.view")
  list(@CurrentUser() user: RequestUser, @Query() query: ListIssuesQuery) {
    return this.issues.list(toScope(user), query);
  }

  @Get("citizen-replies")
  @RequirePermissions("issues.view")
  replies(@CurrentUser() user:RequestUser,@Query() query:PaginationQuery) {
    return this.issues.inbox(toScope(user),query);
  }

  @Patch("citizen-replies/:id/read")
  @RequirePermissions("issues.view")
  readReply(@CurrentUser() user:RequestUser,@Param("id") id:string) {
    return this.issues.readReply(toScope(user),id);
  }

  @Get("stats")
  @RequirePermissions("issues.view")
  stats(@CurrentUser() user: RequestUser, @Query() query: ListIssuesQuery) {
    return this.issues.getStats(toScope(user), query);
  }

  @Get("shared-approvals")
  @RequirePermissions("issues.resolve")
  listSharedApprovals(@CurrentUser() user: RequestUser) {
    return this.issues.listSharedApprovals(toScope(user));
  }

  @Delete("shared-approvals/:id")
  @RequirePermissions("issues.resolve")
  revokeSharedApproval(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.issues.revokeSharedApproval(id, toScope(user));
  }

  // ── IJROCHI QOIDALARI ────────────────────────────────────────────
  //
  // ⚠️ `:id` DAN OLDIN TURADI. NestJS yo'llarni E'LON TARTIBIDA
  // solishtiradi va pastda qo'yilsa, `/issues/assignment-rules`
  // so'rovi `findOne("assignment-rules")` ga tushib, "Murojaat
  // topilmadi" degan chalg'ituvchi 404 qaytarardi.

  /**
   * ⚠️ `issues.assign` RUXSATI: qoida — "oldindan belgilangan
   * ijrochi" va u qo'lda biriktirish bilan AYNI huquq darajasida
   * turishi kerak. Alohida ruxsat ochilsa, "biriktira oladi, lekin
   * qoidani ko'ra olmaydi" degan tushunarsiz holat chiqardi.
   */
  @Get("assignment-rules")
  @RequirePermissions("issues.assign")
  listRules(
    @CurrentUser() user: RequestUser,
    @Query() query: ListAssignmentRulesQuery,
  ) {
    return this.rules.list(toScope(user), query);
  }

  @Post("assignment-rules")
  @RequirePermissions("issues.assign")
  saveRule(
    @Body() dto: SaveAssignmentRuleDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.rules.save(dto, toScope(user));
  }

  @Delete("assignment-rules/:id")
  @RequirePermissions("issues.assign")
  removeRule(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.rules.remove(id, toScope(user));
  }

  @Get(":id")
  @RequirePermissions("issues.view")
  findOne(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.issues.findOne(id, toScope(user));
  }

  @Post()
  @RequirePermissions("issues.create")
  create(@Body() dto: CreateIssueDto, @CurrentUser() user: RequestUser) {
    return this.issues.create(dto, toScope(user));
  }

  @Patch(":id/assign")
  @RequirePermissions("issues.assign")
  assign(
    @Param("id") id: string,
    @Body() dto: AssignIssueDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.assign(id, dto, toScope(user));
  }

  @Patch(":id/category")
  @RequirePermissions("issues.assign")
  updateCategory(
    @Param("id") id: string,
    @Body() dto: UpdateIssueCategoryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.updateCategory(id, dto, toScope(user));
  }

  @Patch(":id/territory")
  @RequirePermissions("issues.assign")
  updateTerritory(
    @Param("id") id: string,
    @Body() dto: UpdateIssueTerritoryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.updateTerritory(id, dto, toScope(user));
  }

  @Post(":id/distribute")
  @RequirePermissions("issues.assign")
  @HttpCode(200)
  distribute(@Param("id") id:string, @Body() dto:DistributeIssueDto, @CurrentUser() user:RequestUser) {
    return this.issues.distribute(id,dto.categoryIds,toScope(user));
  }

  @Post(":id/resolution-media")
  @RequirePermissions("issues.resolve")
  @UseInterceptors(FileInterceptor("file", { limits: { fileSize: MAX_FILE_SIZE } }))
  async uploadResolutionMedia(
    @Param("id") id: string,
    @UploadedFile() file: { buffer: Buffer; size: number; originalname?: string } | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    if (!file) throw new BadRequestException("Fayl tanlanmagan");
    await this.issues.assertCanUploadResolutionMedia(id, toScope(user));
    const saved = await this.uploads.save(file, ["photo", "video", "document"]);
    const duplicateOfPublicNo = await this.issues.findDuplicateProof(id, saved.sha256);
    return { ...saved, duplicateOfPublicNo };
  }

  @Post(":id/reply-coach")
  @RequirePermissions("issues.resolve")
  @HttpCode(200)
  coachReply(
    @Param("id") id: string,
    @Body() dto: CoachReplyDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.coachReply(id, dto, toScope(user));
  }

  @Post(":id/ai-return/approve")
  @RequirePermissions("issues.resolve")
  @HttpCode(200)
  approveAiReturned(
    @Param("id") id: string,
    @Body() dto: ApproveAiReturnedDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.approveAiReturned(id, dto, toScope(user));
  }

  @Post(":id/ai-return/confirm")
  @RequirePermissions("issues.resolve")
  @HttpCode(200)
  confirmAiReturned(
    @Param("id") id: string,
    @Body() dto: ConfirmAiReturnDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.confirmAiReturned(id, dto, toScope(user));
  }

  @Patch(":id/resolve")
  @RequirePermissions("issues.resolve")
  resolve(
    @Param("id") id: string,
    @Body() dto: ResolveIssueDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.resolve(id, dto, toScope(user));
  }

  @Post(":id/send-group-reply")
  @RequirePermissions("issues.resolve")
  @HttpCode(200)
  sendGroupReply(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.issues.sendGroupReply(id, toScope(user));
  }

  @Post(":id/reply/return")
  @RequirePermissions("issues.resolve")
  @HttpCode(200)
  returnReply(@Param("id") id:string, @Body() dto:ReturnApprovalDto,@CurrentUser() user:RequestUser) {
    return this.issues.returnReply(id,dto.note,toScope(user));
  }

  @Post(":id/reject/approve")
  @RequirePermissions("issues.resolve")
  @HttpCode(200)
  approveReject(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.issues.approveReject(id, toScope(user));
  }

  @Post(":id/reject/return")
  @RequirePermissions("issues.resolve")
  @HttpCode(200)
  returnReject(
    @Param("id") id: string,
    @Body() dto: ReturnApprovalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.returnReject(id, dto.note, toScope(user));
  }

  @Patch(":id/reopen")
  @RequirePermissions("issues.resolve")
  reopen(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.issues.reopen(id, toScope(user));
  }

  @Post(":id/comments")
  @RequirePermissions("issues.comment")
  addComment(
    @Param("id") id: string,
    @Body() dto: AddCommentDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.issues.addComment(id, dto, toScope(user));
  }
}

@Controller("issue-categories")
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  /**
   * ⚠️ `issues.view` YETARLI, `issues.categories` EMAS: kategoriya
   * ro'yxati muammolar ro'yxatidagi FILTR uchun kerak va u hamma
   * ko'radigan narsa. Boshqarish esa alohida ruxsat talab qiladi.
   */
  @Get()
  @RequirePermissions("issues.view")
  list(@CurrentUser() user: RequestUser, @Query("activeOnly") activeOnly?: string) {
    return this.categories.list(activeOnly === "true", user.viewCategoryId);
  }

  @Post()
  @RequirePermissions("issues.categories")
  create(@Body() dto: CreateCategoryDto, @CurrentUser() user: RequestUser) {
    return this.categories.create(dto, user.id);
  }

  @Patch(":id")
  @RequirePermissions("issues.categories")
  update(
    @Param("id") id: string,
    @Body() dto: UpdateCategoryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.categories.update(id, dto, user.id);
  }

  /** ⚠️ Qattiq o'chirish emas — `isActive: false`. */
  @Delete(":id")
  @RequirePermissions("issues.categories")
  deactivate(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.categories.deactivate(id, user.id);
  }
}
