import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from "@nestjs/common";
import {
  CurrentUser,
  RequirePermissions,
  type RequestUser,
} from "../../common/decorators";
import { toScope } from "../../common/scope.util";
import { SignalsService } from "./signals.service";
import { SignalsJob } from "./signals.job";
import { SignalAiService } from "./ai/signal-ai.service";
import {
  AttachSignalDto,
  DismissSignalDto,
  ApproveRerouteSignalDto,
  DuplicateSignalDto,
  ListSignalsQuery,
  ReturnSignalDismissDto,
} from "./dto/signals.dto";

@Controller("signals")
export class SignalsController {
  constructor(
    private readonly signals: SignalsService,
    private readonly job: SignalsJob,
    private readonly ai: SignalAiService,
  ) {}

  @Get()
  @RequirePermissions("signals.view")
  list(@CurrentUser() user: RequestUser, @Query() query: ListSignalsQuery) {
    return this.signals.list(toScope(user), query);
  }

  @Get(":id/reports")
  @RequirePermissions("signals.view")
  reports(@Param("id") id:string,@CurrentUser() user:RequestUser) {
    return this.signals.reports(id,toScope(user));
  }

  @Get("stats")
  @RequirePermissions("signals.view")
  stats(@CurrentUser() user: RequestUser, @Query() query: ListSignalsQuery) {
    return this.signals.getStats(toScope(user), query);
  }

  @Get("counts")
  @RequirePermissions("signals.view")
  counts(@CurrentUser() user: RequestUser, @Query() query: ListSignalsQuery) {
    return this.signals.getStats(toScope(user), query);
  }

  @Get("status")
  @RequirePermissions("signals.view")
  status(@CurrentUser() user: RequestUser) {
    if(user.viewCategoryId) return {aiEnabled:this.ai.isEnabled(), model:this.ai.model, isRunning:false,lastRunAt:null,lastResult:null};
    return {
      aiEnabled: this.ai.isEnabled(),
      model: this.ai.model,
      ...this.job.getStatus(),
    };
  }

  @Post("run")
  @RequirePermissions("signals.run")
  @HttpCode(200)
  run() {
    return this.job.runNow();
  }

  @Patch(":id/attach")
  @RequirePermissions("signals.attach")
  attach(
    @Param("id") id: string,
    @Body() dto: AttachSignalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.signals.attach(id, dto, toScope(user));
  }

  @Post(":id/attach")
  @RequirePermissions("signals.attach")
  @HttpCode(200)
  attachPost(
    @Param("id") id: string,
    @Body() dto: AttachSignalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.signals.attach(id, dto, toScope(user));
  }

  @Patch(":id/dismiss")
  @RequirePermissions("signals.dismiss")
  dismiss(
    @Param("id") id: string,
    @Body() dto: DismissSignalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.signals.dismiss(id, dto, toScope(user));
  }

  @Post(":id/dismiss")
  @RequirePermissions("signals.dismiss")
  @HttpCode(200)
  dismissPost(
    @Param("id") id: string,
    @Body() dto: DismissSignalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.signals.dismiss(id, dto, toScope(user));
  }

  @Post(":id/dismiss/approve")
  @RequirePermissions("signals.dismiss")
  @HttpCode(200)
  approveDismiss(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.signals.approveDismiss(id, toScope(user));
  }

  @Post(":id/approve-reroute")
  @RequirePermissions("signals.dismiss")
  @HttpCode(200)
  approveReroute(
    @Param("id") id: string,
    @Body() dto: ApproveRerouteSignalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.signals.approveReroute(id, dto, toScope(user));
  }

  @Post(":id/duplicate")
  @RequirePermissions("signals.attach")
  @HttpCode(200)
  duplicate(
    @Param("id") id: string,
    @Body() dto: DuplicateSignalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.signals.duplicate(id, dto, toScope(user));
  }

  @Post(":id/dismiss/return")
  @RequirePermissions("signals.dismiss")
  @HttpCode(200)
  returnDismiss(
    @Param("id") id: string,
    @Body() dto: ReturnSignalDismissDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.signals.returnDismiss(id, dto.note, toScope(user));
  }

  @Delete(":id")
  @RequirePermissions("signals.dismiss")
  @HttpCode(200)
  remove(@Param("id") id: string, @CurrentUser() user: RequestUser) {
    return this.signals.remove(id, toScope(user));
  }
}
