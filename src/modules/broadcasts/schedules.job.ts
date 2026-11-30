/**
 * TAKRORIY TARQATMALARNI ISHGA TUSHIRADI.
 *
 * ⚠️ `broadcasts.job.ts` DAN ALOHIDA JOB: ikkisi ikki BOSHQA
 * savolga javob beradi — biri "vaqti kelgan bitta tarqatma",
 * ikkinchisi "vaqti kelgan QOIDA". Bitta tanada bo'lsa, qoidadan
 * tug'ilgan tarqatma o'sha aylanishda yuborilmay, keyingi
 * daqiqaga qolardi va "har soat 00 da" degan qoida 01 da
 * chiqardi.
 *
 * ⚠️ HAR DAQIQADA, CRON IFODASIDA MUDDAT YO'Q (doktrina): ifoda
 * har daqiqada uriladi, har qoida esa O'Z `nextRunAt` ini
 * tekshiradi. Ifodaga "har kuni 9 da" deb yozilsa, qoidani panelda
 * o'zgartirish uchun deploy kerak bo'lardi.
 */

import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";

import { SchedulesService } from "./schedules.service";

@Injectable()
export class SchedulesJob {
  private readonly logger = new Logger(SchedulesJob.name);

  /**
   * ⚠️ BIR VAQTDA BITTA AYLANISH (`signals.job.ts` bilan ayni
   * qaror): qoidadan tug'ilgan tarqatma minglab xabar yuboradi va
   * ikkinchi aylanish ustma-ust tushsa, AYNI qoida ikki marta
   * ishga tushardi — aholiga ikkita bir xil xabar borardi va uni
   * qaytarib bo'lmasdi.
   */
  private running = false;

  constructor(private readonly schedules: SchedulesService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      const due = await this.schedules.due();

      for (const id of due) {
        this.logger.log(`Takroriy tarqatma ishga tushdi: ${id}`);

        /**
         * ⚠️ KETMA-KET, PARALLEL EMAS: Telegram chegarasi
         * (sekundiga ~30 xabar) BUTUN bot uchun va ikki qoida
         * birga yuborilsa, ikkalasi ham `429` yeb sekinlashardi.
         *
         * ⚠️ XATO YUTILADI: bitta qoida yiqilsa, navbatdagilari
         * baribir chiqishi kerak. Sabab qoidaning o'zida
         * (`lastError`) saqlanadi va panelda ko'rinadi.
         */
        await this.schedules.fire(id).catch((error: Error) => {
          this.logger.error(`Takroriy tarqatma ${id} yiqildi: ${error.message}`);
        });
      }
    } catch (error) {
      this.logger.warn(`Takroriy qoidalarni olishda xato: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
