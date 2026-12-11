import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";

import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { BotStaffController } from "./bot-staff.controller";
import { BotStaffService } from "./bot-staff.service";

/**
 * ⚠️ `JwtModule.register({})` — SIR BU YERDA BERILMAYDI. Har
 * `signAsync`/`verifyAsync` chaqiruvida ALOHIDA sir uzatiladi
 * (access/refresh), chunki ular BOSHQA. Modulda bitta sir
 * qo'yilsa, chaqiruvda uni berishni unutgan kod JIMGINA noto'g'ri
 * sir bilan ishlab ketardi.
 */
@Module({
  imports: [JwtModule.register({})],
  controllers: [AuthController, BotStaffController],
  providers: [AuthService, BotStaffService],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
