import { Module } from "@nestjs/common";
import { UnrestController } from "./unrest.controller";
import { UnrestJob } from "./unrest.job";
import { UnrestService } from "./unrest.service";

@Module({
  controllers: [UnrestController],
  providers: [UnrestService, UnrestJob],
  exports: [UnrestService],
})
export class UnrestModule {}
