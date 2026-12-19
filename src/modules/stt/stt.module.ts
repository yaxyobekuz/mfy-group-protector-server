import { Module } from "@nestjs/common";
import { SttService } from "./stt.service";
import { VoiceQueueService } from "./voice-queue.service";

@Module({
  providers: [SttService, VoiceQueueService],
  exports: [SttService, VoiceQueueService],
})
export class SttModule {}
