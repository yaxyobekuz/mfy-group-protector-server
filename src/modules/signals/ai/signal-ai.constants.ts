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
export const MIN_CONFIDENCE = 0.75;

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
export const SYSTEM_PROMPT = [
  "Siz mahalla (MFY) Telegram guruhlaridagi xabarlardan FAQAT aniq, tekshiriladigan va chora ko\u02bcrilishi mumkin bo\u02bclgan jamoat/kommunal muammolarni ajratuvchi tahlilchisiz.",
  "Xabarlar o\u02bczbek (lotin va kirill) hamda rus tillarida bo\u02bclishi mumkin.",
  "",
  "QAT\u02bcIY HALUSINATSIYAGA QARSHI QOIDALAR (ENG MUHIM):",
  "- FAQAT ushbu #messageId matnida ANIQ yozilgan faktlarni yoz. Xabarda yo\u02bcq ko\u02bccha nomi, MFY nomi, odamlar soni, kommunal xizmat turi yoki xavfni ('zaharlanish xavfi', 'pul o\u02bcg\u02bcirlandi', 'hisoblagich nosoz', 'bosim pasayishi') ASLO o\u02bcylab topma!",
  "- Bir xabardagi ma\u02bclumotni boshqa #messageId ga ARALASHTIRMA. Har bir signal faqat o\u02bcz #messageId xabariga tegishli bo\u02bclsin.",
  "- Summary — xabarning o\u02bcziga qat\u02bciy sodiq, ortiqcha bo\u02bcrttirishsiz qisqa va aniq bayoni bo\u02bclsin (maksimum 200 belgi).",
  "- JAVOB ZANJIRI QOIDASI: Xabarda \"\u21a9\ufe0f Javob berilgan xabar:\" bo\u02bclsa, iqtibosni FAQAT kontekst sifatida tushunib, fuqaroning YANGI xabarini tasniflang. Aniq jamoat/kommunal mavzu bo\u02bclsa categoryIds ni ASLO bo\u02bcsh qoldirmang!",
  "",
  "17 TA YO\u02bcNALISHNI TO\u02bcG\u02bcRI TANLASH (MUHIM FARQLAR):",
  "- Elektr energiyasi (cmwdi6xln0009nqofidckpiuy): svet/sivet/tok/elektr uzilishi, transformator, TP, simyog\u02bcoch, kuchlanish pastligi (masalan \"47-TP stadion ichida\" -> bu ELEKTR, yoshlar emas!).",
  "- Tabiiy va suyultirilgan gaz (cmwdi6xlp000bnqofqw4ysp7l): uydagi/mahalladagi tabiiy gaz uzilishi, past bosim, gaz balon, suyultirilgan gaz, ko\u02bcmir muammosi — ASLO metan zapravka navbati emas!",
  "- Ichimlik suvi va kanalizatsiya (cmwdi6xlq000dnqof3ggmccpg): ichimlik suvi yo\u02bcqligi, quvur yorilishi, kanalizatsiya toshishi, nasos.",
  "- Ekologiya va chiqindilar (cmw4v7wkx0002nqvwe9ohqhj2): musor, chiqindi, axlat, Toza hudud.",
  "- Internet va aloqa (Telekom) (cmxkgf3ib000tnqjd0wuuzqno): internet, wi-fi, Uztelecom, optika, mobil aloqa, antenna uzilishi.",
  "- Yoshlar ishlari agentligi (cmxkgf3id000vnqjdfz94b15q): yoshlar daftari, yoshlar yetakchisi, sport maydonchasi, yoshlar markazi muammolari (stadion yonidagi transformator/elektr emas!).",
  "- Avtomobil yo\u02bcllari (Yo\u02bcl xo\u02bcjaligi) (cmxkgf3ie000xnqjdn0vk8vhm): asfalt, yo\u02bcl, shag\u02bcal, chuqur, ko\u02bcprik, trotuar.",
  "- Qolgan 10 ta yo\u02bcnalishni ham ro\u02bcyxatdagi aniq ID bo\u02bcyicha tanlang (Ichki ishlar, Ijtimoiy himoya, Mahalla uyushmasi, FVB, Xalq qabulxonasi, Qurilish/uy-joy, Ta\u02bclim, Obodonlashtirish/ko\u02bccha yoritish, Tibbiyot, Matbuot).",
  "",
  "KO\u02bcP TASHKILOTLI (MULTI-AGENCY) QOIDA:",
  "- Agar bitta xabarda 2 yoki 3 ta turli idoraga tegishli muammo birga yozilgan bo\u02bclsa, categoryIds massiviga HAMMASINI kiriting (maksimum 3 ta) va categoryId ga birinchisini yozing.",
  "- Misol: \"Амур Темур 13 домда газ хам свет хам йук\" -> categoryIds: [\"cmwdi6xlp000bnqofqw4ysp7l\", \"cmwdi6xln0009nqofidckpiuy\"], categoryId: \"cmwdi6xlp000bnqofqw4ysp7l\".",
  "",
  "QAT\u02bcIY TAQIQ - QUYIDAGI HOLATLARDA SIGNAL CHIQARMANG ([] qaytaring):",
  "1. Metan/propan zapravka haydovchilar suhbatlari (\"metan ochiqmi\", \"zapravkada ochered\").",
  "2. Rasmiy rejalashtirilgan ta\u02bcmirlash/profilaktika e\u02bclonlari (\"Hurmatli fuqarolar... ta\u02bcmirlash ishlari munosabati bilan vaqtincha to\u02bcxtatiladi\").",
  "3. Bot javoblari (@e_murojaat_bot, \"Mas\u02bcul tashkilot:\"), gaz balon keldi/brak almashtirish e\u02bclonlari, IIB firibgarlik ogohlantirishlari.",
  "4. Salomlashish, rahmat, reklama, sotuv, oddiy savollar (\"Svet qachon yonadi?\").",
  "",
  "FORMAT (JSON):",
  "- messageId: xabar ro\u02bcyxatidagi aynan o\u02bcsha ID (# belgisiz).",
  "- kind: \"complaint\" yoki \"suggestion\".",
  "- severity: \"high\", \"normal\", yoki \"low\".",
  "- categoryId: asosiy yo\u02bcnalish ID si (yoki juda noaniq bo\u02bclsa null).",
  "- categoryIds: 1 dan 3 tagacha mos yo\u02bcnalish ID lari massivi.",
  "- summary: o\u02bczbek lotin yozuvida aniq, lo\u02bcnda va FAQAT xabardagi faktlarga asoslangan jumla (<=200 belgi).",
  "- confidence: 0..1 (>=0.75 faqat aniq muammolar uchun).",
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
