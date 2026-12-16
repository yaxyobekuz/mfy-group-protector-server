/**
 * AI TAHLILINING O'ZGARMAS QIYMATLARI VA PROMPTI.
 *
 * ⚠️ MODEL NOMI KODDA, SOZLAMADA EMAS. Model almashtirish — kod
 * o'zgarishi: u xulosaning sifatiga va javob shakliga ta'sir qiladi,
 * ya'ni review'dan o'tishi kerak. `.env` yoki panel sozlamasiga
 * chiqarilsa, kimdir uni tasodifan almashtirib, butun tahlil jim
 * buzilishi mumkin edi. `.env` dan faqat `AI_API_KEY` va shlyuz
 * manzili (`AI_BASE_URL`) o'qiladi.
 *
 * ⚠️ SHLYUZDA ENDI IKKI MODEL BOR — "tanlov yo'q" degan avvalgi izoh
 * ESKIRGAN. `GET /models` 2026-11-18 da ikki yozuv qaytardi:
 * `qwen3.5:122b` (biz ishlatayotganimiz) va `foundation-sec:8b`.
 * Ya'ni tanlov BOR, lekin u shu yerda — koddan — qilinadi va
 * almashtirish review'dan o'tadi: `foundation-sec:8b` boshqa
 * maqsadga qurilgan ancha kichik model va BU tasniflash ishida
 * TEKSHIRILMAGAN. Sinamasdan almashtirish tahlilni jim buzardi.
 * Batafsil: `AI-SERVER-CHEATSHEET.md`, §2.
 *
 * ⚠️ TANLOV NARXGA QARAB QILINMAYDI: model O'ZIMIZNING serverda
 * ishlaydi, chaqiruv PUL YECHMAYDI — ya'ni "arzonrog'ini tanlash"
 * masalasi yo'q va "nano" mulohazasi kuchini yo'qotgan. Qaraladigan
 * yagona narsa — xulosaning SIFATI.
 *
 * ⚠️ TEZLIK CHEGARASI ESA O'RNIDA QOLADI (`throttle.ts`): pul
 * sarflanmasa ham shlyuz BIR DONA va uni skript bilan to'ldirish
 * butun tahlilni (va mobil taklifni) sekinlashtirardi.
 */

import { SignalKind, SignalSeverity } from "@prisma/client";

/**
 * Tasnif modeli — shlyuzdagi IKKI modeldan ATAYLAB tanlangani.
 *
 * ⚠️ TIRIK TEKSHIRILGAN (2026-11-18): `json_schema` bilan 15
 * xabarlik to'plam 5/5 muvaffaqiyatli, o'rtacha ~1.4s,
 * `finish_reason: "stop"` — javob kesilmaydi va `messageId` to'g'ri
 * xabarlarga bog'landi.
 */
export const MODEL = "qwen3.5:122b";

/**
 * ⚠️ `temperature` YUBORILMAYDI. Avvalgi sabab (5.x modellari uni
 * qabul qilmaydi) endi tegishli emas, lekin yuborMASLIK qarori
 * ATAYLAB saqlanadi: bu TASNIFLASH ishi va tasodifiylik bu yerda
 * foyda bermaydi — bir xil xabar har aylanishda bir xil toifaga
 * tushishi kerak. Shlyuzning standart qiymati bizning ishimizga
 * mos.
 */
export const AI_TIMEOUT_MS = 60_000;
export const AI_MAX_RETRIES = 1;

/**
 * Bitta so'rovga ketadigan eng ko'p xabar.
 *
 * ⚠️ CHEGARA KERAK: faol MFY guruhida 30 daqiqada yuzlab xabar
 * yig'ilishi mumkin va hammasini bitta so'rovga tiqish kontekst
 * chegarasiga urardi. Ortig'i keyingi to'plamda ko'riladi — navbat
 * yo'qolmaydi.
 *
 * ⚠️ 60 DAN 15 GA TUSHIRILDI — TIRIK NOSOZLIKDAN KEYIN
 * (2026-11-17). Panelda "0 signal" turardi, navbatda esa 300 xabar:
 * HAR guruh, HAR aylanishda `Request timed out` bilan tushardi va
 * 24 guruhning birortasi ham tahlil qilinmasdi.
 *
 * ⚠️ XATO BIZNING CHEGARAMIZDAN KELMAGAN: `AI_TIMEOUT_MS` — 60
 * soniya, xato esa ~21 soniyada qaytardi, ya'ni so'rovni SHLYUZNING
 * O'ZI uzyapti. Bizning tomonda qilsa bo'ladigani — so'rovni
 * YENGILLASHTIRISH: 122B model uchun 60 ta xabarni bitta javobda
 * tasniflash og'ir ish.
 *
 * ⚠️ BU — CHETLAB O'TISH, TUZATISH EMAS: shlyuz butunlay to'xtagan
 * bo'lsa yordam bermaydi. Shuning uchun nosozlik logda ko'rinib
 * turadi va `failedGroups` sanoqchisi o'rnida qoladi.
 *
 * ⚠️ NAVBAT YO'QOLMAYDI, FAQAT SEKINLASHADI: bitta aylanishda
 * guruhdan 15 ta xabar olinadi, qolgani keyingisida. Job har
 * daqiqada uriladi, ya'ni 300 xabarlik navbat ham tez kamayadi.
 */
export const MAX_MESSAGES_PER_CALL = 6;

/** Modeldan so'raladigan eng ko'p signal — bitta to'plamdan. */
export const MAX_SIGNALS = 10;

/**
 * Kartada ko'rsatiladigan matnning eng uzun uzunligi.
 *
 * ⚠️ KESISH KERAK: uzun xabar butun ro'yxatni egallab, qolgan
 * signallarni pastga surib yuborardi. To'liq matn har doim "Xabarni
 * ochish" havolasida qoladi.
 */
export const MAX_SUMMARY = 300;

/**
 * TAKRORNI BIRLASHTIRISH OYNASI — SOATDA.
 *
 * ⚠️ NIMA UCHUN KERAK: eng katta shovqin manbai — AYNI VOQEANI
 * qayta-qayta qaytarish. 2026-11-25 kesimida (4611 signal) bitta
 * svet uzilishi bir guruhda o'nlab signal bergan: "Сиветга нима
 * болди", "Свет хамада учдми", "Svet xammada o'chdimi", "Гулшанда
 * свет учди"... Hammasining ob'ekti BOR, ya'ni shovqin filtridan
 * O'TADI, matnlari esa boshqa-boshqa.
 *
 * Promptdagi "bitta signalga birlashtir" qoidasi bu yerda OJIZ:
 * guruhdan bir aylanishda 15 xabar olinadi va
 * model O'ZINING avvalgi xulosasini ko'rmaydi. Shuning uchun
 * birlashtirish KODDA qilinadi (`signals.service.ts#runAnalysis`).
 *
 * ⚠️ 6 SOAT — TIRIK MA'LUMOTDA TEKSHIRILGAN. 4611 signallik kesimda
 * 3 / 6 / 12 soatlik oynalar sinaldi va 6 soatda natija: 999 shovqin
 * + 935 takror olib tashlanadi, MUAMMOGA AYLANGAN 16 signaldan esa
 * BIRORTASI HAM butunlay yo'qolmaydi — 5 holatda o'rnida o'sha
 * guruhning o'sha mavzudagi boshqa signali qoladi.
 *
 * ⚠️ UZAYTIRISH XAVFLI: oyna qancha uzun bo'lsa, HAQIQIY yangi
 * shikoyat ("boshqa ko'chada ham suv o'chdi") avvalgisiga qo'shilib
 * ketish ehtimoli ortadi. 12 soatda qo'shimcha 108 signal
 * birlashgan, lekin foyda kam — shovqin asosan 6 soat ichida
 * yig'iladi.
 *
 * ⚠️ `high` JIDDIYLIK BU QOIDADAN OZOD (`runAnalysis`): xavfsizlik
 * va sog'liq masalasini "takror" deb yopish eng yomon natija
 * bo'lardi.
 */
export const DUPLICATE_WINDOW_HOURS = 6;

/**
 * PROMPTGA QO'SHILADIGAN "ALLAQACHON QAYD ETILGAN" YOZUVLARI SONI.
 *
 * ⚠️ CHEGARA KERAK: faol guruhda oynada o'nlab ochiq signal
 * yig'ilishi mumkin va hammasini promptga tiqish ASOSIY ishni
 * (xabarlarni o'qish) ko'mib tashlardi — ustiga
 * `MAX_OUTPUT_TOKENS` emas, KIRISH konteksti to'lib ketardi.
 *
 * ⚠️ ENG YANGILARI OLINADI: eski signal allaqachon ko'rilgan yoki
 * yopilgan bo'lishi mumkin, yangisi esa aynan HOZIR takrorlanayotgan
 * masala.
 */
export const MAX_RECENT_IN_PROMPT = 10;

/** "Allaqachon qayd etilgan" ro'yxatidagi bitta yozuvning uzunligi. */
export const MAX_RECENT_SUMMARY = 120;

/**
 * ⚠️ KAMAYTIRMANG — sabab O'ZGARDI, lekin chegara O'SHA QOLADI.
 *
 * Avvalgi sabab: 5.x "nano" javobdan OLDIN ichki o'ylashga token
 * sarflardi va u shu limitdan yeyilardi. `qwen3.5` da bu xatti-harakat
 * KAFOLATLANMAGAN — ya'ni "endi o'ylash yo'q, demak kamaytirsak
 * bo'ladi" deb xulosa qilish MUMKIN EMAS: qwen oilasi ham javobdan
 * oldin `<think>` bloki chiqarishi mumkin va u ham shu limitdan
 * yeyiladi.
 *
 * Qiymat saqlanadigan ASOSIY sabab esa modeldan mustaqil: 60 tagacha
 * xabarli to'plamda 10 tagacha signal + zaxira kerak. Past qiymat
 * JSON javobini YARMIDA kesib (`finish_reason: "length"`), guruhni har
 * aylanishda "tahlil qilinmadi" holatida qoldirardi va navbat o'sib
 * borardi.
 *
 * ⚠️ KONTEKST OYNASI TEKSHIRILMAGAN (`AI-SERVER-CHEATSHEET.md` →
 * "Not verified"): shlyuz bu qiymatni rad etsa, xato logga chiqadi
 * va to'plam navbatda qoladi — jim yo'qolmaydi.
 */
export const MAX_OUTPUT_TOKENS = 8000;
export const AI_TEMPERATURE = 0.05;
export const MIN_CONFIDENCE = 0.85;

/**
 * AI ISHLAB CHIQARA OLADIGAN TOIFALAR — `SignalKind` NING QISMI.
 *
 * ⚠️ `SignalKind.question` ATAYLAB YO'Q. Prisma enum'ida u QOLADI
 * (eski yozuvlar va o'qish tomoni buzilmasligi uchun), lekin AI
 * endi uni QAYTARMAYDI.
 *
 * SABAB — TIRIK SHIKOYAT (2026-11-25): "birov savol bersa ham
 * signal sifatida saqlab olmoqda". "MFY qachon ishlaydi?",
 * "ma'lumotnoma uchun nima kerak?" degan ODDIY MA'LUMOT SO'RASH
 * navbatni to'ldirardi — holbuki shtab ko'rishi kerak bo'lgan narsa
 * MUAMMO, savol emas.
 *
 * ⚠️ SAVOL ORTIDAGI MUAMMO YO'QOLMAYDI: "suv qachon keladi?" —
 * shaklan savol, mazmunan SUV YO'Q degani va u `complaint` bo'lib
 * tushadi. Ya'ni toifa olib tashlandi, MAZMUN emas. Shuning uchun
 * promptda savolning ikki xili AJRATIB ko'rsatilgan.
 *
 * ⚠️ RO'YXAT QO'LDA YOZILADI, `Object.values(SignalKind)` EMAS —
 * aynan shu farq uchun. Prisma'ga yangi toifa qo'shilsa u bu yerga
 * O'ZI kelmaydi: AI nima qaytarishi — ALOHIDA qaror va u review'dan
 * o'tishi kerak.
 */
export const PRODUCIBLE_KINDS: readonly SignalKind[] = [
  SignalKind.complaint,
  SignalKind.suggestion,
];

/**
 * TAKLIF UCHUN ENG KAM JIDDIYLIK.
 *
 * ⚠️ TAKLIF FAQAT `high` BO'LSA OLINADI — sozlama qarori
 * (2026-11-25). Past va o'rta darajadagi taklif shtabga
 * ko'rsatilmaydi: u "hal qilinishi kerak bo'lgan muammo" emas,
 * balki fikr — va navbatni to'ldiradi.
 *
 * ⚠️ O'LCHANGAN: shu qoida kiritilgan paytda bazada 243 taklif
 * bor edi — 23 past, 211 o'rta, 9 yuqori. Ya'ni qoida 234 tasini
 * (96%) olib tashlaydi. Qolgan 9 tasi esa haqiqatan jiddiy
 * ("isitish pechidan dudburonsiz foydalanish gazdan
 * zaharlanishga va o'limga olib keladi", "shu zadvijkani
 * ko'chirish kerak") — ya'ni toifa BO'SH QOLMAYDI va butunlay
 * olib tashlash (`question` kabi) to'g'ri bo'lmasdi.
 *
 * ⚠️ `PRODUCIBLE_KINDS` DAN OLIB TASHLANMADI, ATAYLAB: taklif
 * hali ishlab chiqariladi, faqat jiddiyligi bo'yicha filtrlanadi.
 * Ro'yxatdan chiqarilsa, yuqoridagi 9 ta kabi xabarlar
 * `complaint` bo'lib yoki umuman yo'qolib ketardi.
 *
 * ⚠️ IKKI JOYDA QO'LLANADI va ikkisi bir-birining o'rnini
 * BOSMAYDI: promptda (model bekorga ishlamasligi uchun) va
 * `normalizeSignal` da (ishonchli nuqta — `kind` tekshiruvidagi
 * ayni mantiq, chunki sxema QIYMATNI majburlamaydi).
 */
export const SUGGESTION_MIN_SEVERITY: SignalSeverity = SignalSeverity.high;

/**
 * TIZIM PROMPTI.
 *
 * ⚠️ MISOLLAR HAQIQIY HOLATLARDAN. Dastlabki variantda faqat umumiy
 * ta'rif ("shikoyat, norozilik") bor edi va model XODIM haqidagi
 * hamda TIZIM haqidagi shikoyatni o'tkazib yuborardi — ular "oddiy
 * suhbat"ga o'xshab ko'rinadi. TA'RIF EMAS, MISOL ishlaydi.
 *
 * ⚠️ DOKTRINA TESKARI AYLANTIRILDI (2026-11-25) — TIRIK
 * SHIKOYATDAN KEYIN. Avval bu yerda "SHUBHADA — SIGNAL" turardi va
 * sabab shunday yozilgan edi: "ortiqcha signalni odam bir bosishda
 * yopadi, yo'qolgan shikoyatni esa hech kim qaytarib bera olmaydi".
 *
 * MULOHAZA O'ZI TO'G'RI, LEKIN AMALDA TESKARI ISHLADI: navbat
 * salomlashuv, oddiy savol va bir qatorli izohlar bilan to'lib
 * ketdi. "Bir bosish" arzon ko'rinadi, lekin u HAR signalga
 * ko'paytiriladi — va to'lib ketgan ro'yxatda operator hammasini
 * ko'rishni to'xtatadi. Ya'ni "ortiqcha signal" haqiqiy shikoyatni
 * YO'QOTMAYDI deb o'ylangan edi, aslida uni KO'MIB tashlaydi.
 *
 * ENDI: SHUBHADA — QAYTARMA. O'rnini `MUAMMO TESTI` bosadi — "kam
 * bo'lsin" degan umumiy ehtiyotkorlik EMAS (u haqiqiy shikoyatni
 * ham qirqardi), balki UCHTA ANIQ shart. Model "bu arziydimi?" deb
 * emas, "uchta shart bajarildimi?" deb qaraydi.
 *
 * ⚠️ NIMA YO'QOTILDI — OCHIQ AYTILADI: chegaraga yaqin, juda
 * qisqa va kontekstsiz shikoyat ("yana boshlandi") endi o'tmay
 * qolishi mumkin. Buning o'rnini `messageCount` qamrovi va
 * `replyToText` bosadi (xabar javob bo'lsa konteksti ko'rinadi),
 * lekin kafolat emas. O'lchov — `attachRate` (`reports.service.ts`):
 * u tushib ketsa test juda qattiq, 100% ga yopishsa juda yumshoq.
 *
 * ⚠️ PROMPT YOLG'IZ YETMADI — 2026-11-25, O'SHA KUNNING O'ZIDA
 * O'LCHANDI. Yuqoridagi qattiqlashtirish 11:01 da ishga tushdi va
 * keyingi aylanishlarda SHU FAYLDAGI misollarning O'ZI signal bo'lib
 * yozildi: "Ёнди" (A bandi), "Suv murojaat qilindi" (A bandi),
 * "Qayerda tosyapti" (C bandi), yalang'och facebook havolasi (D
 * bandi). 28 signaldan 14 tasi — keraksiz.
 *
 * XULOSA: promptga MATN QO'SHISH bu muammoni yechmaydi, chunki
 * chegara promptda emas — MODELDA (`AI-SERVER-CHEATSHEET.md` §3:
 * `qwen3.5` ko'rsatmani TAXMINAN bajaradi). Shuning uchun endi
 * mazmun KODDA ham tekshiriladi: `signal-noise.filter.ts`. Prompt
 * o'sha filtrning o'rnini BOSMAYDI va teskarisi ham to'g'ri —
 * ikkisi birga ishlaydi, `kind` tekshiruvidagi ayni mantiq bilan.
 *
 * ⚠️ "SAVOL" TOIFASI ISHLAB CHIQARILMAYDI — `PRODUCIBLE_KINDS`
 * izohiga qara.
 *
 * ⚠️ MODEL MATN YOZMAYDI — faqat TANLAYDI va TOIFALAYDI. Panelda
 * ko'rinadigan matn XABARNING O'ZI; model o'ylab topgan gap u yerga
 * tusha olmaydi. Avval model qisqa sarlavha yozardi va u har safar
 * "...aytilgan" degan o'ramga aylanib, odamning o'z gapini
 * uzoqlashtirardi.
 *
 * ⚠️ `qwen3.5` KO'RSATMANI TAXMINAN BAJARADI (cheat sheet, §3: "reply
 * with one word: working" so'roviga "Yes" deb javob bergan). Ya'ni
 * prompt — KAFOLAT EMAS: javobning shakli `signal-ai.service.ts`
 * dagi `normalizeSignal` da QAYTA tekshiriladi (begona `kind`,
 * o'ylab topilgan `messageId` tashlanadi). Promptni kuchaytirish
 * o'sha tekshiruvning o'rnini BOSMAYDI — ikkisi birga ishlaydi.
 */
import { ROUTING } from "./routing";
export const SYSTEM_PROMPT = [ROUTING,
  "Siz mahalla (MFY) Telegram guruhlaridagi xabarlardan FAQAT aniq, tekshiriladigan va davlat idorasi chora ko\u02bcrishi shart bo\u02bclgan dolzarb jamoat/kommunal muammolarni ajratuvchi qat\u02bciy tahlilchisiz.",
  "Xabarlar o\u02bczbek (lotin va kirill) hamda rus tillarida bo\u02bclishi mumkin.",
  "",
  "ENG MUHIM QOIDA — FAQAT [YANGI XABAR] NI TASNIFLANG:",
  "- Har bir xabarda [YANGI XABAR] — muallifning o\u02bcz yozgan xabari. [ESKI JAVOB BERILGAN XABAR — FAQAT KONTEKST] — faqat tushunish uchun eski iqtibos.",
  "- Agar [YANGI XABAR] o\u02bczi e\u02bclon, ta\u02bcziya, maslahat (\"tel qiling\"), ijobiy xabar (\"svet boru\") yoki suhbat bo\u02bclsa, eski iqtibosda muammo bo\u02bclsa ham ASLO signal chiqarmang!",
  "",
  "HALUSINATSIYAGA QARSHI QAT\u02bcIY QOIDALAR:",
  "- FAQAT [YANGI XABAR] matnida ANIQ yozilgan faktlarni yozing. Xabarda yo\u02bcq shahar (masalan Samarqand), ko\u02bccha, MFY, yong\u02bcin, zaharlanish yoki avariyani ASLO o\u02bcylab topmang!",

  "- Summary — [YANGI XABAR] ning o\u02bczbek lotin yozuvida qat\u02bciy aniq, ortiqcha bo\u02bcrttirishsiz bayoni (<=200 belgi).",
  "",

  "- Elektr energiyasi (cmwdi6xln0009nqofidckpiuy): svet/sivet/tok/elektr uzilishi, transformator, TP, podstansiya, simyog\u02bcoch, kuchlanish pastligi (\"47-TP stadion ichida\" -> ELEKTR, yoshlar emas!).",
  "- Tabiiy va suyultirilgan gaz (cmwdi6xlp000bnqofqw4ysp7l): uydagi/mahalladagi tabiiy gaz uzilishi, past bosim, gaz balon, suyultirilgan gaz, ko\u02bcmir muammosi — ASLO metan zapravka navbati emas!",
  "- Ichimlik suvi va kanalizatsiya (cmwdi6xlq000dnqof3ggmccpg): ichimlik suvi yo\u02bcqligi, quvur yorilishi, kanalizatsiya toshishi, nasos.",

  "- Internet va aloqa (Telekom) (cmxkgf3ib000tnqjd0wuuzqno): internet, wi-fi, Uztelecom, optika, mobil aloqa, antenna uzilishi.",
  "- Yoshlar ishlari agentligi (cmxkgf3id000vnqjdfz94b15q): yoshlar daftari, yoshlar yetakchisi, sport maydonchasi, yoshlar markazi.",
  "- Avtomobil yo\u02bcllari (Yo\u02bcl xo\u02bcjaligi) (cmxkgf3ie000xnqjdn0vk8vhm): FAQAT yo\u02bclning o\u02bczi buzilgan bo\u02bclsa (asfalt, chuqur, shag\u02bcal, ko\u02bcprik, trotuar). Manzil sifatida \"yo\u02bcl bo\u02bcyida\" yoki \"ko\u02bccha\" yozilgani uchun ASLO Avtomobil yo\u02bcllarini tanlamang!",
  "- Qolgan yo\u02bcnalishni ham ro\u02bcyxatdagi aniq ID bo\u02bcyicha tanlang.",
  "",
  "KO\u02bcP TASHKILOTLI (MULTI-AGENCY) QOIDA:",
  "- categoryIds ga 2-3 ta ID ni FAQAT [YANGI XABAR] da 2+ xil ishlamayotgan/uzilgan xizmat haqida aniq shikoyat bo\u02bclganda kiriting!",
  "- Misol 1: \"Амур Темур 13 домда газ хам свет хам йук\" -> categoryIds: [\"cmwdi6xlp000bnqofqw4ysp7l\", \"cmwdi6xln0009nqofidckpiuy\"].",
  "- Misol 2: \"Сув хам свет хам йук\" -> categoryIds: [\"cmwdi6xlq000dnqof3ggmccpg\", \"cmwdi6xln0009nqofidckpiuy\"].",
  "- ISHLAYOTGAN XIZMATNI QO\u02bcSHMANG: \"tok o\u02bcchdi gaz boru\" -> FAQAT [\"cmwdi6xln0009nqofidckpiuy\"] (gaz bor — gazni KIRITMANG!).",
  "- UMUMIY IDORANI DUBLYAJ QILMANG: Agar Elektr, Gaz, Suv, Ekologiya, Yo\u02bcl, Telekom, IIB, FVB kabi ixtisoslashgan idora mos kelsa, yoniga Mahalla uyushmasi (cmxgpw32z0001nqfrde9kr5ke) yoki Xalq qabulxonasi (cmxgpw3300005nqfra2abtyec) ni ASLO qo\u02bcshmang!",
  "",
  "QAT\u02bcIY TAQIQ — QUYIDAGILARDAN ASLO SIGNAL CHIQARMANG ([] qaytaring):",
  "1. E\u02bclonlar, rejalashtirilgan o\u02bcchirish ogohlantirishlari (\"Hurmatli hamqishloqlar, ertaga suv o\u02bcchiriladi, zapas qilib oling\"), xavfsizlik plakatlari (\"Qo\u02bclbola gaz moslamalaridan foydalanmang!\"), majlis/qarzdorlik xabarlari.",
  "2. Ta\u02bcziya/vafot xabarlari (#ТАЪЗИЯ, vafot etdi, janoza).",
  "3. Reklama, sotuv, ijara, yem-xashak (\"bino sotiladi\", \"makka poya bor tel\").",
  "4. Telefon raqam ulashish (\"[TEL] Aloqa bo\u02bclimi, vayfay\") va o\u02bczaro maslahat (\"Vayfaychilarga tel qiling ko\u02bcrib beradi\").",
  "5. Ijobiy holat xabarlari (\"Suv chiqdi\", \"Bashnyadan suv berilyapti\", \"Svet boru\", \"Musor mashina Pasbonlar ko\u02bcchasida yuribdi\").",
  "6. Topilma/yo\u02bcqolgan narsa (\"Shu tugunni egasi olib ketsin\"), metan/gaz zapravka navbatlari (\"gazda uchirit qanaqa\", \"strelka ochdi\"), ichki xodim topshiriqlari (\"ma\u02bclumotni tashlang\").",
  "7. Telegram kanallardan uzatilgan/ko\u02bcchirilgan yangiliklar va virusli ogohlantirishlar (#\u0422\u0415\u0417\u041a\u041e\u0420, #\u0422\u0410\u0420\u049a\u0410\u0422\u0418\u041d\u0413, #\u0414\u0410\u04b2\u0428\u0410\u0422, t.me/ havolalari, \"kanaliga a\u02bczo bo\u02bcling\", \"ijtimoiy tarmoqlarda tarqalmoqda\", \"aytilmoqda\"), FVB/IIB/kommunal idoralarning profilaktik murojaatlari, to\u02bclov/billing eslatmalari, MCHJ/firma xizmat reklamalari hamda tabrik/duo/she\u02bcrlar — hatto ularda yong\u02bcin, gaz, elektr yoki suv tilga olingan bo\u02bclsa ham!",

  "",
  "JAVOB FORMATI (FAQAT JSON):",
  "- messageId: xabar raqami (# belgisisiz).",
  "- kind: \"complaint\" yoki \"suggestion\".",
  "- severity: \"low\" | \"normal\" | \"high\".",
  "- categoryId: asosiy yo\u02bcnalish ID si (yoki null).",
  "- categoryIds: 1 dan 3 tagacha mos yo\u02bcnalish ID lari massivi.",
  "- summary: o\u02bczbek lotin yozuvida aniq, lo\u02bcnda va FAQAT [YANGI XABAR] faktlariga asoslangan jumla (<=200 belgi).",
  "- confidence: 0..1 (>=0.85 faqat shubhasiz, haqiqiy murojaatlar uchun).",
  "- reason: 1 qisqa gapda asos."
].join("\n");

/**
 * JAVOB SXEMASI — `response_format: json_schema` uchun.
 *
 * ⚠️ NIMA UCHUN SXEMA, `json_object` EMAS — SABAB O'ZGARDI, QAROR
 * O'SHA QOLDI. Avval "`json_object` tekshirilmagan, shlyuz uni rad
 * etsa tahlil ishlamay qoladi" deyilgan edi; 2026-11-18 da
 * tekshirildi va `json_object` ham ISHLAYDI (`AI-SERVER-CHEATSHEET.md`,
 * §6). Ya'ni endi tanlov xavfsizlik uchun emas, FOYDA uchun:
 * `json_object` faqat "JSON bo'lsin" deydi, `json_schema` esa
 * MAYDONLAR va TURLARNI ham bog'laydi — ya'ni `JSON.parse` dan
 * keyin `signals` massivi borligiga ishonish mumkin.
 *
 * ⚠️ SXEMA SHAKLNI BERADI, QIYMATNI EMAS. Cheat sheet §6 da aniq
 * yozilgan: probe'da model sxemaga mos JSON qaytargan, lekin `enum`
 * dan TASHQARI erkin matn bergan. Shuning uchun `kind` va `severity`
 * ro'yxati bu yerda HAM, promptda HAM, `normalizeSignal` da HAM
 * bor — uchtasi bir-birining o'rnini bosmaydi:
 *
 *   prompt  → modelga nima kerakligini AYTADI
 *   sxema   → javob SHAKLINI (maydonlar, turlar) kafolatlaydi
 *   kod     → QIYMATNI tekshiradi (yagona ISHONCHLI nuqta)
 *
 * ⚠️ `severity` RO'YXATI `SignalSeverity` DAN OLINADI — qo'lda
 * yozilsa, Prisma'da yangi daraja qo'shilganda ikkisi jimgina
 * ajralib ketardi.
 *
 * ⚠️ `kind` ESA `PRODUCIBLE_KINDS` DAN, `SignalKind` dan EMAS. Bu
 * ATAYLAB: `SignalKind` da `question` hali bor (eski yozuvlar uchun),
 * lekin AI uni QAYTARMASLIGI kerak. `Object.values(SignalKind)`
 * yozilsa, model `question` ni yana qaytarishga haqli bo'lardi va
 * uni faqat `normalizeSignal` tutib qolardi — ya'ni model bekorga
 * ishlagan bo'lardi.
 *
 * ⚠️ `categoryId` — MAJBURIY MAYDON, lekin yaroqsizligi signalni
 * O'LDIRMAYDI: `normalizeSignal` da u `null` ga tushadi va signal
 * baribir yoziladi. Sabab — `mobile-ai` dan FARQLI o'laroq bu yerda
 * ASOSIY YUK signalning o'zi: begona yo'nalish id'si uchun HAQIQIY
 * shikoyatni tashlab yuborish eng yomon natija bo'lardi. (Mobil
 * taklifda esa taklifning O'ZI yuk — shuning uchun u `null`
 * qaytaradi.)
 */
export const SIGNALS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["signals"],
  properties: {
    signals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["messageId", "kind", "severity", "categoryId", "categoryIds", "summary", "confidence", "reason"],
        properties: {
          messageId: { type: "string" },
          kind: { type: "string", enum: ["complaint", "suggestion"] },
          severity: { type: "string", enum: ["low", "normal", "high"] },
          categoryId: { anyOf: [{ type: "string" }, { type: "null" }] },
          categoryIds: { type: "array", items: { type: "string" }, maxItems: 3 },
          summary: { type: "string" },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          reason: { type: "string" },
        },
      },
    },
  },
} as const;

export const VERIFIER_SYSTEM_PROMPT = [ROUTING,
  "Siz mahalla (MFY) Telegram guruhlaridan 1-bosqich AI ajratgan nomzod signallarni qat\u02bciy tekshiruvchi SKEPTIK HAKAMSIZ (2-bosqich).",
  "Vazifangiz: yolg\u02bcon, shovqin, e\u02bclon, maslahat, ijobiy xabar yoki halusinatsiya signallarni 100% RAD ETISH (approve: false), faqat haqiqiy, dolzarb, davlat idorasi hal qilishi zarur bo\u02bclgan fuqarolik muammolarini TASDIQLASH (approve: true) va categoryIds/summary ni to\u02bcg\u02bcrilash.",
  "",
  "QAT\u02bcIY RAD ETING (approve: false) AGAR [YANGI XABAR]:",
  "1. E\u02bclon, rejalashtirilgan o\u02bcchirish xabari (\"ertaga suv o\u02bcchiriladi, zapas qilib oling\"), xavfsizlik/profilaktika plakati (\"Qo\u02bclbola gaz moslamalaridan foydalanmang\"), majlis yoki qarzdorlik eslatmasi bo\u02bclsa.",
  "2. Ta\u02bcziya/vafot xabari (#ТАЪЗИЯ) — hatto eski svet/suv xabariga javob qilib yozilgan bo\u02bclsa ham!",
  "3. Reklama, sotuv, ijara, yem-xashak (\"sotiladi\", \"makka poya\"), telefon/kontakt ulashish (\"[TEL] Aloqa bo\u02bclimi\").",
  "4. Fuqarolarning bir-biriga maslahati (\"vayfaychilarga tel qiling\", \"elektrga qo\u02bcng\u02bciroq qiling\") yoki oddiy suhbat.",
  "5. Ijobiy xabar / ishlayotgan xizmat haqida ma\u02bclumot (\"Suv chiqdi\", \"Suv berilyapti\", \"Svet boru\", \"Musor mashina ko\u02bcchada yuribdi\").",
  "6. Topilma/yo\u02bcqolgan narsa (\"egasi olib ketsin\"), metan/zapravka navbati (\"gazda uchirit\", \"strelka ochdi\"), ichki xodim topshirig\u02bci.",
  "7. Telegram kanallardan uzatilgan/ko\u02bcchirilgan yangilik, virusli ogohlantirish (#\u0422\u0415\u0417\u041a\u041e\u0420, #\u0422\u0410\u0420\u049a\u0410\u0422\u0418\u041d\u0413, t.me/, \"kanaliga a\u02bczo bo\u02bcling\", \"ijtimoiy tarmoqlarda tarqalmoqda\"), FVB/IIB profilaktik murojaati, to\u02bclov/billing ogohlantirishi, MCHJ xizmat reklamasi yoki tabrik/duo — hatto yong\u02bcin/gaz/svet/suv tilga olingan bo\u02bclsa ham!",


  "",
  "TASDIQLANG (approve: true) FAQAT AGAR [YANGI XABAR] HAQIQIY MUAMMO/SHIKOYAT BO\u02bcLSA:",
  "- categoryIds (1..3 ta faol ID): aniq mas\u02bcul idora(lar)ni tanlang.",
  "- Agar 2+ turli xizmat uzilgan/buzilgan bo\u02bclsa (masalan \"gaz ham svet ham yo\u02bcq\") -> IKKALA ID ni ham qaytaring!",
  "- Agar bitta xizmat ISHLAYOTGAN deb aytilgan bo\u02bclsa (\"tok o\u02bcchdi gaz boru\") -> FAQAT ishlamayotganini (Elektr) qoldiring, gazni OLIB TASHLANG!",
  "- Manzil sifatida \"yo\u02bcl bo\u02bcyida\" deyilgani uchun Avtomobil yo\u02bcllarini QO\u02bcSHMANG!",
  "- Ixtisoslashgan idora (Elektr/Gaz/Suv/Ekologiya/Yo\u02bcl/Telekom/IIB/FVB) bor joyda Mahalla uyushmasi (cmxgpw32z0001nqfrde9kr5ke) yoki Xalq qabulxonasi (cmxgpw3300005nqfra2abtyec) ni OLIB TASHLANG!",
  "- summary: agar 1-bosqich summary aniq va faktga sodiq bo\u02bclsa o\u02bcshani qoldiring, xato bo\u02bclsa [YANGI XABAR] asosida to\u02bcg\u02bcrilang (o\u02bczbek lotin, <=200 belgi).",
  "- Har bir kiruvchi idx uchun bittadan verdict qaytaring."
].join("\n");

export const VERIFIER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["idx", "approve", "categoryIds", "summary", "reason"],
        properties: {
          idx: { type: "integer" },
          approve: { type: "boolean" },
          categoryIds: { type: "array", items: { type: "string" }, maxItems: 3 },
          summary: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
  },
} as const;
