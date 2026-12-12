import { Module } from "@nestjs/common";

import { UploadsModule } from "../uploads/uploads.module";
import { PromosController } from "./promos.controller";
import { PromosService } from "./promos.service";

/**
 * REKLAMA MODULI.
 *
 * ⚠️ `PromosService` EKSPORT QILINADI: fuqaro endpoint'lari
 * `MobileController` da turadi (hamma `@CitizenOnly()` bitta
 * faylda) va ular SHU xizmatni chaqiradi. Mantiq ko'chirilsa,
 * paneldagi yangi maydon bir tomonda qo'shilib, ikkinchisida
 * unutilardi.
 *
 * ⚠️ `UploadsModule` — surat tokenini TEKSHIRISH uchun: fayl
 * tekshiruvi bitta joyda qoladi (`uploads.service.ts`) va reklama
 * uchun nusxa yozilmaydi.
 */
@Module({
  imports: [UploadsModule],
  controllers: [PromosController],
  providers: [PromosService],
  exports: [PromosService],
})
export class PromosModule {}
