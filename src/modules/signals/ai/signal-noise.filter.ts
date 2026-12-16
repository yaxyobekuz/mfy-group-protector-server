/**
 * SHOVQIN FILTRI — PROMPTDAN KEYINGI, KOD DARAJASIDAGI TO'SIQ.
 *
 * ⚠️ NIMA UCHUN UMUMAN KERAK — PROMPT ISHLAMADI. 2026-11-25 da
 * prompt qattiqlashtirildi ("SHUBHADA — QAYTARMA", `MUAMMO TESTI`,
 * uchta qo'shimcha holat) va 11:01 da ishga tushdi. Keyingi
 * aylanishlarda PROMPTDA OCHIQ TAQIQLANGAN signallar BARIBIR
 * o'tib ketdi:
 *
 *   "Ёнди"                          → 1-holat: "javobning o'zi"
 *   "...5да худо хохласа йокиб берамиз" → MFY ning javobi
 *   "Амур Темур 2 ... свет 20 минутга учади" → MFY ning e'loni (2 marta)
 *   "Svet xammada o'chdimi"         → A-xil (ma'lumot so'rash)
 *   "9 да хам йук", "3 нчи кучадаям йук" → "aniq narsasi yo'q"
 *   "Qayerda tosyapti"              → 2-holat: aniqlashtiruvchi savol
 *   "https://www.facebook.com/..."  → 3-holat: matni yo'q xabar
 *
 * Ya'ni promptga matn QO'SHISH bu muammoni yechmaydi — bir marta
 * sinab ko'rilgan. `AI-SERVER-CHEATSHEET.md` §3 ning o'zi ham
 * `qwen3.5` ko'rsatmani TAXMINAN bajarishini yozib qo'ygan.
 *
 * ⚠️ O'LCHOV — NEGA BU SHOSHILINCH. 18–25 noyabr: 4586 signal
 * yozilgan, ulardan MUAMMOGA AYLANGANI — 16 ta (0.35%), tegilmagani
 * 4374 ta. `signal-ai.constants.ts` dagi doktrina izohi aynan shundan
 * ogohlantirgan edi ("to'lib ketgan ro'yxatda operator hammasini
 * ko'rishni to'xtatadi") — va u ALLAQACHON sodir bo'lgan.
 *
 * ⚠️ BU FILTR PROMPTNING O'RNINI BOSMAYDI, USTIGA QO'SHILADI —
 * `signal-ai.constants.ts` dagi "prompt / sxema / kod" uchligi bilan
 * ayni mantiq:
 *
 *   prompt → modelga nima kerakligini AYTADI (lekin kafolat emas)
 *   sxema  → javob SHAKLINI bog'laydi
 *   kod    → QIYMATNI tekshiradi (yagona ISHONCHLI nuqta)
 *
 * Bu fayl — uchinchisining MAZMUN tomoni: `normalizeSignal` faqat
 * shaklni (`kind`, `messageId`) tekshirardi, mazmunga esa HECH KIM
 * qaramasdi.
 *
 * ⚠️ QASDDAN QATTIQ — VA NIMA YO'QOLISHI OCHIQ AYTILADI.
 * `aniqNarsaYoq` qoidasi qisqa va ob'ektsiz xabarni to'sadi, ya'ni
 * "yana boshlandi" kabi HAQIQIY, lekin kontekstsiz shikoyat ham
 * qirqiladi. Bu ATAYLAB tanlangan: 0.35% foydali chiqadigan
 * ro'yxatda bitta yo'qolgan shikoyatning zarari, ko'milib ketgan
 * 4374 signaldan kam. O'lchov — `reports.service.ts#attachRate`:
 * u o'smasa filtr foyda bermayapti, 100% ga yopishsa juda qattiq.
 *
 * ⚠️ NIMA TO'SILMAYDI: ob'ekti bor qisqa shikoyat ("suv yo'q" — 8
 * belgi) O'TADI. Qattiqlik UZUNLIKKA emas, ANIQLIKKA qaraydi —
 * promptdagi "RASMIY TIL TALAB QILMA" qoidasi bilan ayni mantiq.
 */

/** Nega to'sildi — logga va `dismissedReason` ga tushadi. */
export type NoiseReason =
  | "matn-yo'q"
  | "faqat-havola"
  | "qisqa-rozilik"
  | "hal-qilingan"
  | "e'lon-ogohlantirish"
  | "aniq-narsa-yo'q"
  | "telefon-sorov"
  | "reklama-elon"
  | "oddiy-savol";

/**
 * Ob'ektsiz xabar shu uzunlikdan QISQA bo'lsa — to'siladi.
 *
 * ⚠️ 30 BELGI — HAQIQIY MA'LUMOTDAN OLINGAN (2026-11-25 kesimi).
 * Bundan qisqa va ob'ektsiz xabarlarning deyarli hammasi
 * "pile-on" (boshqa odamning gapini tasdiqlash): "9 да хам йук",
 * "Бизда вопшем йук", "Sh battar", "Йук кирмайди". Uzunroq xabarda
 * esa ob'ekt ro'yxatga tushmagan so'z bilan atalgan bo'lishi
 * mumkin — shuning uchun u O'TADI.
 */
const MIN_LENGTH_WITHOUT_OBJECT = 30;

/**
 * MATN NORMALLASHTIRISH.
 *
 * ⚠️ `NFKD` MAJBURIY — bezatilgan harflar uchun. Guruhlarda
 * matematik Unicode bilan yozish keng tarqalgan va u filtrdan
 * JIMGINA o'tib ketardi:
 *   "𝙎𝙪𝙫 𝙢𝙪𝙧𝙤𝙟𝙖𝙩 𝙦𝙞𝙡𝙞𝙣𝙙𝙞" → "Suv murojaat qilindi"
 * Aynan shu xabar 2026-11-25 da signal bo'lib yozilgan, holbuki u
 * promptdagi 1-holatning (javobning o'zi) SO'ZMA-SO'Z misoli.
 *
 * ⚠️ APOSTROFLAR BIRLASHTIRILADI: o'zbek matnida `ʻ ʼ ' ' ` ´` —
 * hammasi ishlatiladi va "yo'q" bilan "yoʻq" bir xil so'z.
 */
function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[ʻʼ‘’`´']/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Harflar soni — emoji, raqam va tinish belgilarisiz. */
function letterCount(text: string): number {
  return (text.match(/[a-zЀ-ӿ]/g) ?? []).length;
}

/**
 * SO'Z CHEGARASI BILAN IZLASH.
 *
 * ⚠️ `\b` ISHLATILMAYDI: u ASCII ga qurilgan va kirill matnida
 * noto'g'ri ishlaydi. Qo'lda chegara qo'yiladi, aks holda qisqa
 * ob'ektlar begona so'z ichidan topilardi — "it" (hayvon) "ketdi",
 * "bitta", "ichida" ichida; "tok" esa "tokcha" ichida.
 */
function hasWord(text: string, words: readonly string[]): boolean {
  const edge = "[^a-z\\u0400-\\u04ff]";
  const flat = text.replace(/'/g, "");
  return words.some((word) =>
    new RegExp(`(?:^|${edge})${word}(?:${edge}|$)`, "u").test(flat),
  );
}

/**
 * NAQSHNI MATN BILAN AYNI QOLIPGA SOLISH.
 *
 * ⚠️ BUSIZ KIRILL NAQSHLARI HECH QACHON MOS KELMAYDI — va bu
 * JIMGINA ishlamaydigan xato edi. `normalize` dagi `NFKD` kirill
 * harflarini AJRATADI, keyin diakritik olib tashlanadi va natijada:
 *
 *   "Ёнди" → "енди"      ("ё" → "е")
 *   "йук"  → "иук"       ("й" → "и")
 *   "йўл"  → "иул"       ("й" → "и", "ў" → "у")
 *   "тўлов" → "тулов"
 *
 * Ya'ni matn "енди" ga aylanadi, ro'yxatdagi naqsh esa "ёнди"
 * bo'lib qolardi va `includes` HAR DOIM `false` qaytarardi. Aynan
 * shu sabab "Ёнди" `hal-qilingan` emas, `aniq-narsa-yo'q` bo'lib
 * to'silgan — natija tasodifan to'g'ri, mexanizm esa buzuq edi.
 * `й`/`ё`/`ў` bor ob'ektlar ("йул", "ёрдам", "рўйхат") esa UMUMAN
 * topilmay, haqiqiy shikoyatni "aniq narsasi yo'q" deb qirqardi.
 *
 * ⚠️ YECHIM — IKKI TOMONNI AYNI FUNKSIYADAN O'TKAZISH, naqshlarni
 * qo'lda "to'g'ri" yozish EMAS: qo'lda yozilsa, `normalize`
 * o'zgarganda ro'yxat jimgina ajralib ketardi.
 *
 * ⚠️ YON FOYDA: "ў" va "у" birlashadi, ya'ni "йўл" va "йул" bitta
 * naqsh bo'lib qoladi — o'zbek matnidagi eng keng tarqalgan
 * yozilish farqi o'zi yopiladi.
 *
 * ⚠️ APOSTROF HAM OLIB TASHLANADI: u TASODIFIY qo'yiladi, "gaz"
 * ham, "g'az" ham yoziladi. Tirik ma'lumotda tutilgan: "G'az
 * umuman yonmayapti" — MUAMMOGA AYLANGAN haqiqiy signal — apostrof
 * sababli ob'ekt testidan o'tmay to'silib qolgan edi.
 */
function prep(words: readonly string[]): readonly string[] {
  return words.map((word) => normalize(word).replace(/'/g, ""));
}

/** Qism sifatida izlash — uzun va xatosi ko'p so'zlar uchun. */
function hasPart(text: string, parts: readonly string[]): boolean {
  const flat = text.replace(/'/g, "");
  return parts.some((part) => flat.includes(part));
}

/**
 * MUAMMO OB'EKTLARI — "ANIQ NARSA BORMI?" TESTINING KOD SHAKLI.
 *
 * ⚠️ IKKI ALIFBO VA XATO YOZILISHLAR BILAN: guruhda lotin ham,
 * kirill ham, "сивет", "муср", "болон" kabi xato yozilishlar ham
 * uchraydi. Ro'yxatdan tushib qolgan shakl — signal YO'QOLISHI
 * degani, shuning uchun keng olinadi.
 *
 * ⚠️ JOY NOMLARI (ko'cha, mahalla, uy) ATAYLAB YO'Q: ular
 * muammoning O'ZI emas, o'rni. "3 нчи кучадаям йук" da "куча" bor,
 * lekin NIMA yo'qligi aytilmagan — aynan shu xabarlar to'silishi
 * kerak.
 */
const RAW_OBJECT_PARTS: readonly string[] = [
  // Kommunal
  "suv", "сув", "gaz", "газ", "svet", "свет", "сивет", "сивэт",
  "elektr", "электр", "chiroq", "чирок", "чироқ", "fonar", "фонар",
  "yoritish", "ёритиш", "kanalizatsiya", "канализация", "issiq suv",
  "isitish", "иситиш", "otopleniye", "отоплени", "nasos", "насос",
  "transformator", "трансформатор", "quvur", "кувур", "труба",
  "schyotchik", "счетчик", "hisoblagich", "ҳисоблагич", "хисоблагич",
  // ⚠️ "liniya" — elektr liniyasi. Tirik ma'lumotdan: "Tolko'chadayam
  // 1 liniya yo'q" MUAMMOGA AYLANGAN, lekin ro'yxatda bu so'z
  // bo'lmagani uchun to'silib qolar edi.
  "liniya", "линия", "lineya", "линя", "faza", "фаза",
  "balon", "балон", "болон", "plita", "плита",
  // Tozalik
  "axlat", "ахлат", "musor", "мусор", "musr", "муср", "мусир",
  "chiqindi", "чикинди", "чиқинди", "ariq", "арик", "ариқ",
  "zaxkash", "захкаш", "kanal", "канал",
  // Yo'l va infratuzilma
  "yo'l", "йул", "йўл", "koprik", "ko'prik", "куприк", "кўприк",
  "asfalt", "асфальт", "trotuar", "тротуар", "quduq", "кудук",
  "қудуқ", "lyuk", "люк", "bekat", "бекат", "avtobus", "автобус",
  "marshrut", "маршрут", "transport", "транспорт",
  // Ijtimoiy
  "nafaqa", "нафака", "нафақа", "pensiya", "пенсия", "subsidiya",
  "субсидия", "yordam", "ёрдам", "ro'yxat", "руйхат", "рўйхат",
  "kreditsiya", "ipoteka", "ипотека",
  // Hujjat va xizmat
  "ma'lumotnoma", "маълумотнома", "hujjat", "хужжат", "ҳужжат",
  "spravka", "справка", "ariza", "ариза", "navbat", "навбат",
  "santexnik", "сантехник", "elektrik", "электрик", "usta", "уста",
  "brigada", "бригада",
  // Muassasa
  "maktab", "мактаб", "bog'cha", "богча", "боғча", "bogcha",
  "shifoxona", "шифохона", "poliklinika", "поликлиника",
  "fap", "фап", "dorixona", "дорихона",
  // Xavfsizlik va atrof
  "daraxt", "дарахт", "maydoncha", "майдонча", "qabriston",
  "кабристон", "mol", "мол", "kuchuk", "кучук",
  // Pul
  "to'lov", "тулов", "тўлов", "qarz", "карз", "қарз", "jarima",
  "жарима", "soliq", "солик", "солиқ", "tarif", "тариф",
  // Odam (xodim ustidan shikoyat)
  "rais", "раис", "xodim", "ходим", "ходими", "nozir", "нозир",
  "inspektor", "инспектор", "mirshab", "миршаб", "prorab", "прораб",
  /**
   * ⚠️ ALOQA — JAVOBSIZLIK SHIKOYATI UCHUN. Promptda "raisimiz
   * telefonni ko'tarmaydi" OCHIQ signal deb sanalgan, lekin
   * ro'yxatda telefon bo'lmagani uchun "Тел килсам олмадиз" va
   * "телефони учик олмади" kabi xabarlar "aniq-narsa-yo'q" deb
   * to'silardi — ya'ni kod promptning O'ZI signal deb atagan
   * toifani qirqardi. Tirik audit izidan topildi (2026-11-25).
   */
  "telefon", "телефон", "qo'ngiroq", "qo'ng'iroq", "конгирок",
  "қўнғироқ", "aloqa", "алока", "алоқа",
  /**
   * ⚠️ RUSCHA SHAKLLAR: guruhda ruscha so'z aralash ishlatiladi va
   * "очередь" (navbat) kabi so'zlar o'zbekcha ro'yxatga tushmay
   * qolardi.
   */
  "очередь", "ochered", "svetka", "света",
  /**
   * ⚠️ KENG TARQALGAN XATO YOZILISHLAR — tirik ma'lumotdan:
   * "су" (сув), "совет"/"сивот" (свет), "тук" (ток). Bular
   * qisqa, shuning uchun `OBJECT_WORDS` da CHEGARA bilan
   * izlanadi, bu yerda emas.
   */
  "sovet", "совет", "сивот", "suw", "сувв",
  "internet", "интернет", "wifi", "wi-fi", "вайфай", "uztelecom", "optika", "оптика",
  "yoshlar", "ёшлар", "shagal", "шагал", "шағал", "chuqur", "чуқур", "чукур",
];

/** Qisqa, chegara bilan izlanadigan ob'ektlar. */
/**
 * QISQA OB'EKTLAR — FAQAT CHEGARA BILAN.
 *
 * ⚠️ QISM SIFATIDA IZLASA BO'LMAYDI: "су" — "суд", "сумка",
 * "сурат" ichida; "тел" — "телевизор", "телпак" ichida; "it" —
 * "ketdi", "bitta" ichida. Chegara bilan esa ular yolg'iz so'z
 * bo'lganda topiladi.
 *
 * ⚠️ "су" VA "тук" TIRIK AUDITDAN QO'SHILDI: "Ассолому алейкум су
 * качон чикад" (= suv qachon chiqadi) HAQIQIY shikoyat edi va
 * "сув" ro'yxatda bo'lsa ham "су" yo'qligi uchun to'silgan.
 */
const RAW_OBJECT_WORDS: readonly string[] = [
  "it", "ит", "tok", "ток", "gaz", "газ",
  "су", "su", "тук", "тел", "tel", "свт", "свет",
];

/**
 * HAL QILINGANI / JAVOBNING O'ZI.
 *
 * ⚠️ PROMPTDAGI 1-HOLATNING KOD SHAKLI. "Suv murojaat qilindi,
 * nazoratga kirdi" — ichida "suv" bor, ya'ni ob'ekt testidan
 * O'TADI, lekin u shikoyat EMAS. Shuning uchun bu tekshiruv ob'ekt
 * tekshiruvidan OLDIN turadi.
 */
const RAW_RESOLVED_PARTS: readonly string[] = [
  "murojaat qilindi", "murojat qilindi", "мурожат килинди",
  "мурожаат килинди", "мурожаат қилинди", "murojat qilingan",
  "мурожат килинган", "nazoratga", "назоратга", "назоратда",
  "hal qilindi", "hal etildi", "хал килинди", "хал этилди",
  "ҳал этилди", "ҳал қилинди", "bartaraf", "бартараф",
  "tuzatildi", "тузатилди", "ta'mirlandi", "таъмирланди",
  "qabul qilindi", "кабул килинди", "қабул қилинди",
  "ariza qabul", "ариза кабул", "yo'lga chiqdi", "йулга чикди",
  "йўлга чиқди", "yoqib berdik", "yoqib beramiz", "йокиб берамиз",
  "ёқиб берамиз", "ёкиб берилди", "yondi", "ёнди", "ёнди",
  "ishga tushdi", "ишга тушди", "ta'minlandi", "таъминланди",
  "ko'rib chiqildi", "куриб чикилди", "кўриб чиқилди",
  "javob berildi", "жавоб берилди", "siqilmang", "сикилманг",
  "сиқилманг", "хавотир олманг", "havotir olmang",
];

/**
 * E'LON, OGOHLANTIRISH VA UZATILGAN XABAR.
 *
 * ⚠️ 2026-11-25 DA O'LCHANGAN: "Мана шу аёл болаларни ўғирлаяпти
 * экан" SAKKIZ guruhda SAKKIZ signal bo'lib yozilgan — bu uzatilgan
 * (forward) ogohlantirish, MFY chora ko'radigan masala EMAS
 * (`MUAMMO TESTI` ning 3-sharti).
 *
 * ⚠️ "FIRIBGAR" TO'SILADI, LEKIN "PUL YIG'IB KETDI" YO'Q: birinchisi
 * — aholining bir-birini ogohlantirishi, ikkinchisi — sodir bo'lgan
 * voqea. Farqni so'z emas, SHAKL beradi: ogohlantirish har doim
 * "ogoh bo'ling", "diqqat", "tarqating" bilan keladi.
 */
const RAW_BROADCAST_PARTS: readonly string[] = [
  "ogoh bo'ling", "ogoh buling", "огох булинг", "огоҳ бўлинг",
  "ehtiyot bo'ling", "эхтиёт булинг", "эҳтиёт бўлинг",
  "diqqat", "диққат", "диккат", "tarqating", "тарқатинг",
  "таркатинг", "tarqalmoqda", "тарқалмоқда", "таркалмокда",
  "ulashing", "улашинг", "virus", "вирус", "firibgar", "фирибгар",
  "прибгар", "пормани кийволип", "scam", "aldamoqda", "алдамокда",
  "e'lon qilinadi", "эълон килинади", "эълон қилинади",
  "ma'lum qilamiz", "маълум киламиз", "маълум қиламиз",
  "eslatma", "эслатма", "tadbir", "тадбир", "yig'ilish bo'ladi",
  "йигилиш булади", "йиғилиш бўлади", "tabriklaymiz", "табриклаймиз",
  "огох булин", "огоҳ бўлин", "огох бўлин", "фиробгар",
  "киберфиробгар", "киберфирибгар", "kiberfiribgar", "kiberfirobgar",
  "gaz balon keldi", "газбалон келди", "газ балон келди",
  "газбалонга тайергарлик", "газ балонга тайёргарлик", "gaz balonga tayyorgarlik",
  "tarqatilmoqda", "тарқатилмоқда", "таркатилмокда",
  "hurmatli fuqarolar", "хурматли фукаролар", "ҳурматли фуқаролар",
];

/**
 * QISQA ROZILIK VA SUHBAT — AYNAN TENG KELSA to'siladi.
 *
 * ⚠️ `includes` EMAS, TENGLIK: "ha" ni qism sifatida izlash
 * "hammada", "haqida" kabi o'nlab so'zni tutib, haqiqiy shikoyatni
 * o'ldirardi.
 */
const RAW_SHORT_NOISE: readonly string[] = [
  "ha", "ҳа", "ха", "yo'q", "йук", "йўк", "ok", "ок", "okey",
  "rahmat", "рахмат", "раҳмат", "tashakkur", "ташаккур",
  "zo'r", "зур", "зўр", "barakalla", "баракалла", "to'g'ri",
  "тугри", "тўғри", "shunday", "шунday", "шундай", "xo'p", "хуп",
  "хўп", "mayli", "майли", "assalomu alaykum", "ассалому алайкум",
  "salom", "салом", "xayr", "хайр", "omin", "омин", " omin",
  "yondi", "ёнди", "keldi", "келди", "bo'ldi", "булди", "бўлди",
];

/**
 * ⚠️ RO'YXATLAR MODUL YUKLANGANDA BIR MARTA NORMALLASHTIRILADI —
 * har chaqiruvda emas: `detectNoise` har signal uchun ishlaydi va
 * yuzlab so'zni qayta-qayta qolipga solish bekor yuk bo'lardi.
 */
const OBJECT_PARTS = prep(RAW_OBJECT_PARTS);
const OBJECT_WORDS = prep(RAW_OBJECT_WORDS);
const RESOLVED_PARTS = prep(RAW_RESOLVED_PARTS);
const BROADCAST_PARTS = prep(RAW_BROADCAST_PARTS);
const SHORT_NOISE = prep(RAW_SHORT_NOISE);

/**
 * BITTA XABARNI TEKSHIRADI.
 *
 * @returns To'silsa — SABABI, o'tsa — `null`.
 */

const LOOKUP_REQUEST_PATTERNS = [
  /(?:nomeri|raqami|tel(?:efon)?i?)\s*(?:kimda|bormi|kerak|bering|tashlang|\u043a\u0438\u043c\u0434\u0430|\u0431\u043e\u0440\u043c\u0438|\u043a\u0435\u0440\u0430\u043a)/i,
  /(?:\u043d\u043e\u043c\u0435\u0440\u0438|\u0440\u0430\u049b\u0430\u043c\u0438|\u0442\u0435\u043b\u0435\u0444\u043e\u043d\u0438)\s*(?:\u043a\u0438\u043c\u0434\u0430|\u0431\u043e\u0440\u043c\u0438|\u043a\u0435\u0440\u0430\u043a|\u0431\u0435\u0440\u0438\u043d\u0433|\u0442\u0430\u0448\u043b\u0430\u043d\u0433)/i,
  /(?:silka(?:si|sini)?|ssilka(?:si|sini)?|havola(?:si|sini)?|link(?:i|ini)?)\s*(?:tashla|yubor|ber|kimda|\u0442\u0430\u0448\u043b\u0430|\u044e\u0431\u043e\u0440|\u0431\u0435\u0440|\u043a\u0438\u043c\u0434\u0430)/i,
  /(?:\u0441\u0438\u043b\u043a\u0430\u0441\u0438\u043d\u0438|\u0441\u0441\u044b\u043b\u043a\u0430\u0441\u0438\u043d\u0438|\u0441\u0441\u0438\u043b\u043a\u0430\u0441\u0438\u043d\u0438)\s*(?:\u0442\u0430\u0448\u043b\u0430|\u044e\u0431\u043e\u0440|\u0431\u0435\u0440|\u043a\u0438\u043c\u0434\u0430)/i,
  /(?:guruhga|gruppaga|guruppaga|gurripani|\u0433\u0440\u0443\u043f\u043f\u0430\u0433\u0430|\u0433\u0443\u0440\u0440\u0438\u043f\u0430\u043d\u0438)\s*(?:qo['\u02bc]?sh|\u049b\u045e\u0448|\u043a\u0443\u0448|\u043a\u043e\u0448)/i,
];

const CIVIC_EMERGENCY_HINT = /(?:avariya|\u0430\u0432\u0430\u0440\u0438\u044f|yoril|\u0451\u0440\u0438\u043b|uzil|\u0443\u0437\u0438\u043b|yonib|\u0451\u043d\u0438\u0431|singan|\u0441\u0438\u043d\u0433\u0430\u043d|oqib|\u043e\u049b\u0438\u0431|ishlamay|\u0438\u0448\u043b\u0430\u043c\u0430\u0439|transformator|\u0442\u0440\u0430\u043d\u0441\u0444\u043e\u0440\u043c\u0430\u0442\u043e\u0440|kanalizatsiya|\u043a\u0430\u043d\u0430\u043b\u0438\u0437\u0430\u0446\u0438\u044f|quvur|\u049b\u0443\u0432\u0443\u0440|svetsiz|\u0441\u0432\u0435\u0442\u0441\u0438\u0437|suvsiz|\u0441\u0443\u0432\u0441\u0438\u0437|gazsiz|\u0433\u0430\u0437\u0441\u0438\u0437|kundan beri|\u043a\u0443\u043d\u0434\u0430\u043d \u0431\u0435\u0440\u0438|soatdan beri|\u0441\u043e\u0430\u0442\u0434\u0430\u043d \u0431\u0435\u0440\u0438)/i;

/**
 * IQTIBOS (REPLY) VA YANGI XABARNI AJRATISH.
 *
 * `signals.service.ts` javob xabarini `↩️ Javob berilgan xabar: ...\n\n<yangi>`
 * shaklida biriktiradi. Shovqin filtri va domen tekshiruvi FAQAT `newBody`
 * ustida ishlaydi — aks holda ta'ziya/e'lon/maslahat xabari eski iqtibos
 * ("241 da svet o'chdi") tufayli yolg'on signalga aylanardi.
 */
export function splitQuotedReply(raw: string): {
  newBody: string;
  quotedContext: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { newBody: "", quotedContext: null };

  const prefixRe = /^(?:\u21a9\ufe0f?|\u21a9)\s*Javob berilgan xabar:\s*/iu;
  if (prefixRe.test(trimmed)) {
    const rest = trimmed.replace(prefixRe, "");
    const botFooterMatch = /@e_murojaat_bot[^\n]*\n\n([\s\S]+)$/i.exec(rest);
    if (botFooterMatch) {
      const body = botFooterMatch[1].trim();
      const quoted = rest.slice(0, rest.length - botFooterMatch[1].length).trim();
      return { newBody: body, quotedContext: quoted || null };
    }
    const threadStartMatch = /\n\n(\[\d{2}:\d{2}\]\s[\s\S]+)$/.exec(rest);
    if (threadStartMatch) {
      const body = threadStartMatch[1].trim();
      const quoted = rest.slice(0, threadStartMatch.index).trim();
      return { newBody: body, quotedContext: quoted || null };
    }
    const dblIdx = rest.lastIndexOf("\n\n");
    if (dblIdx >= 0) {
      const quoted = rest.slice(0, dblIdx).trim();
      const body = rest.slice(dblIdx + 2).trim();
      return { newBody: body, quotedContext: quoted || null };
    }
    const nlIdx = rest.indexOf("\n");
    if (nlIdx >= 0) {
      const quoted = rest.slice(0, nlIdx).trim();
      const body = rest.slice(nlIdx + 1).trim();
      return { newBody: body, quotedContext: quoted || null };
    }
    const tsMatch = /\s+(\[\d{2}:\d{2}\]\s*[\s\S]+)$/.exec(rest);
    if (tsMatch && tsMatch.index > 0) {
      return {
        newBody: tsMatch[1].trim(),
        quotedContext: rest.slice(0, tsMatch.index).trim() || null,
      };
    }
    return { newBody: rest.trim(), quotedContext: null };
  }

  return { newBody: trimmed, quotedContext: null };
}

const AD_PROMO_PATTERNS = [
  /@[a-z0-9_]{4,}/i,
  /(?:^|\s)(?:taksi|ish bor|\u0442\u0430\u043a\u0441\u0438|\u0438\u0448 \u0431\u043e\u0440)(?:$|\s|[.,!?])/i,
];

const HARD_AD_PROMO_RE =
  /(?:сотилади|сотаман|sotiladi|sotaman|ижарага|ijaraga|ишга\s+таклиф|ishga\s+taklif|ма[к]+а\s*поя|makka\s*poya|ем-?хашак|ажри[қк]\s*[ўу]т|ajriq\s*o'?t|реклама(?!\s+таш)|reklama(?!\s+tash)|арзон\s+нархда|arzon\s+narxda|буюртма\s+беринг|buyurtma\s+bering|умра\s+(?:зиёрат\w*|сафар\w*)|umra\s+(?:ziyorat\w*|safar\w*)|элликбоши\w*|ellikboshi\w*|заказ\s+ош(?:лар)?\s+бор|zakaz\s+osh(?:lar)?\s+bor|(?:даставка|достафка|доставка|dastavka|dostavka)(?:си|si)?\s+(?:бор|ичида|текин|bepul|ichida)|[қк]изи[қк]{1,2}анлар(?:га)?\s*[:\-]?\s*\+?\d[\d\s\-()]{6,}\d|qiziqqanlar(?:ga)?\s*[:\-]?\s*\+?\d[\d\s\-()]{6,}\d)/iu;

const OBITUARY_RE =
  /(?:та[ъ']?зия|taziya|ta'ziya|вафот\s+(?:этди|қилди|килди)|vafot\s+(?:etdi|qildi)|инна\s+лилла[ҳх]|inna\s+lillahi|жаноза|janoza|охирати\s+обод|oxirati\s+obod)/iu;

const HURMATLI_ADDR_RE =
  /(?:(?:[ҳх]урматли[кқ]?|[hx]urmatli[kq]?)\s+(?:[^\n.!?]{0,40}\s+)?(?:фу[қк][ао]ролар\w*|а[ҳх]оли\w*|[ҳх]ам[қк]ишло[қк]лар\w*|ма[ҳх]алладошлар\w*|исте[ъ']?молчилар\w*|юртдошлар\w*|опа[\s\-]*акалар\w*|fuq[ao]rolar\w*|aholi\w*|hamqishloqlar\w*|ma[hx]alladoshlar\w*|iste'?molchilar\w*|yurtdoshlar\w*|opa[\s\-]*akalar\w*)|(?:фу[қк][ао]ролар|а[ҳх]оли|ма[ҳх]алладошлар|исте[ъ']?молчилар|fuq[ao]rolar|aholi|ma[hx]alladoshlar|iste'?molchilar)\s+ди[қк]{1,2}атига|(?:fuq[ao]rolar|aholi|ma[hx]alladoshlar|iste'?molchilar)\s+diqqatiga)/iu;

const OFFICIAL_NOTICE_CUE_RE =
  /(?:мажлис|йи[ғг]илиш|majlis|yig'?ilish|запас\s+[қк]илиб|zapas\s+qilib|эртага.{0,45}(?:[ўу]чирилади|т[ўу]хтатилади)|ertaga.{0,45}(?:o'?chiriladi|to'?xtatiladi)|та[ъ']?мирлаш\s+ишлари|ta'?mirlash\s+ishlari|профилактика|profilaktika|ва[қк]тинча\s+(?:т[ўу]хтатилади|[ўу]чирилади)|vaqtincha\s+(?:to'?xtatiladi|o'?chiriladi)|ого[ҳх]лантириш|ogohlantirish|фойдаланманг|foydalanmang|э[ъ']?лон|e'?lon|[қк]ари?здорли[кги]|qari?zdorli[kg]i?|соли[қк]\s+(?:[қк]арздорлиги|т[ўу]ловлари|мажбурият)|soliq\s+(?:qarzdorligi|to'?lovlari|majburiyat)|коммунал\s+т[ўу]ловларни\s+амалга\s+ошир|kommunal\s+to'?lovlarni\s+amalga\s+oshir|биллинг|billing|[кқ][ўу]мир\s+(?:захираси|омбори|нархи|тар[қк]атиш)|[kq]o'?mir\s+(?:zaxirasi|ombori|narxi|tarqatish)|ажратилган\s+[кқ][ўу]мир|ajratilgan\s+[kq]o'?mir|ё[қк]ил[ғг]и\s+захираси|yoqilg'?i\s+zaxirasi|имтиёзли\s+нархларда|imtiyozli\s+narxlarda|[ҳх]ушёр\s+б[ўу]линг|hushyor\s+bo'?ling|э[ҳх]тиёт\s+б[ўу]линг|ehtiyot\s+bo'?ling|э[ҳх]тиёткорлик\s+билан|ehtiyotkorlik\s+bilan|этиборли\s+б[ўу]линг|e'?tiborli\s+bo'?ling|мавсумда\s+[ҳх]ар\s+\d+\s+кунда|mavsumda\s+har\s+\d+\s+kunda|[қк]ис[қк]а\s+ра[қк]амига|qisqa\s+raqamiga|ишонч\s+телефони|ishonch\s+telefoni|муносабати\s+билан|munosabati\s+bilan|тавсия\s+этамиз|tavsiya\s+etamiz)/iu;

const SAFETY_POSTER_RE =
  /(?:[қк][ўу]лбола[\s\S]{0,45}фойдаланманг|qo'?lbola[\s\S]{0,45}foydalanmang|ис\s+газидан\s+(?:э[ҳх]тиёт|за[ҳх]арланиш[\s\S]{0,80}(?:олдини\s+олиш|мурожаат|[қк]оида))|is\s+gazidan\s+(?:ehtiyot|zaharlanish[\s\S]{0,80}(?:oldini\s+olish|murojaat|qoida))|ис\s+гази\s+[ҳх]идсиз\s+ва\s+рангсиз|is\s+gazi\s+hidsiz\s+va\s+rangsiz|ис\s+гази\s*[—–\-:]\s*к[ўу]ринмас\s+[қк]отил|is\s+gazi\s*[—–\-:]\s*k[oö']rinmas\s+qotil|хонани\s+(?:[ҳх]ар\s+куни\s+)?шамоллатинг|xonani\s+(?:har\s+kuni\s+)?shamollating|газ\s+плитаси\s+ва\s+духовка\s+билан\s+уйни\s+иситманг|хавфсизлик\s+эслатмаси|xavfsizlik\s+eslatmasi|хавфсизлик\s+[қк]оидаларига\s+риоя\s+[қк]илинг|xavfsizlik\s+qoidalariga\s+rioya\s+qiling|бош[қк]армаси\s+ого[ҳх]лантиради|boshqarmasi\s+ogohlantiradi|ён[ғг]ин\s+хавфсизлиги\s+[қк]оидалари|yong'?in\s+xavfsizligi\s+qoidalari|ён[ғг]ин\s+[ҳх]одисаларининг\s+олдини\s+олиш|yong'?in\s+hodisalarining\s+oldini\s+olish|бош[қк]армаси\s+бошли[ғг]и(?:нинг\s+[ўу]ринбосари)?[\s\S]{0,140}мурожаати|boshqarmasi\s+boshlig'?i(?:ning\s+o'?rinbosari)?[\s\S]{0,140}murojaati|мен\s+профилактика\s+инспектори[\s\S]{0,140}(?:[ҳх]ушёр|ого[ҳх]|э[ҳх]тиёт|эго[ҳх])|men\s+profilaktika\s+inspektori[\s\S]{0,140}(?:hushyor|ogoh|ehtiyot)|мажбурий\s+тарзда\s+пул\s+йи[ғг]илмайди|majburiy\s+tarzda\s+pul\s+yig'?ilmaydi|мажбурий\s+коммунал\s+т[ўу]ловларга\s+[қк]уйидагилар|majburiy\s+kommunal\s+to'?lovlarga\s+quyidagilar|шуб[ҳх]али\s+[ҳх]олатларда[\s\S]{0,25}102|shubhali\s+holatlarda[\s\S]{0,25}102)/iu;

const VIRAL_CHANNEL_REPOST_RE =
  /(?:(?:^|\s)#(?:тезкор|tezkor|тар[қк]атинг|tarqating|да[ҳх]шат|dahshat|ди[қк]{1,2}ат|diqqat|ого[ҳх](?:_?б[ўу]линг)?|ogoh(?:_?bo'?ling)?|расмий|rasmiy|янгилик(?:лар)?|yangilik(?:lar)?|э[ъ']?лон|elon|реклама|reklama|долзарб|dolzarb|ана_?б[ўу]лмаса|ana_?bo'?lmasa|шошилинч|shoshilinch|касб_?хангома\w*|litsenziya\w*)|тезкор\s+хабар|tezkor\s+xabar|каналига\s+а[ъ']?зо\s+б[ўу]линг|kanaliga\s+a'?zo\s+bo'?ling|каналга\s+(?:а[ъ']?зо|обуна)\s+б[ўу]линг|kanalga\s+(?:a'?zo|obuna)\s+bo'?ling|обуна\s+б[ўу]линг|obuna\s+bo'?ling|уланиш\s+учун\s*[:👉👇➡️\-]*\s*(?:https?:\/\/|t\.me\/|@)|ulanish\s+uchun\s*[:👉👇➡️\-]*\s*(?:https?:\/\/|t\.me\/|@)|ижтимоий\s+тармо[қк]ларда\s+кузатинг|ijtimoiy\s+tarmoqlarda\s+kuzating|каналимизга\s+э[ъ']?лон\s+жойлаш|kanalimizga\s+e'?lon\s+joylash|@[a-z0-9_]{3,}\s+admini?\b|t\.me\/[a-z0-9_]*(?:official|reklama|ish_bor|news|kanal)|ма[ҳх]алла\s+гуру[ҳх]ларига\s+тар[қк]атиб|mahalla\s+guruhlariga\s+tarqatib|гуру[ҳх]ларга\s+тар[қк]атинг|guruhlarga\s+tarqating|я[қк]инларингизга\s+(?:юборинг|тар[қк]атинг|улашинг)|yaqinlaringizga\s+(?:yuboring|tarqating|ulashing)|ота-?онангизга\s+(?:юбориб|тар[қк]атиб)|ota-?onangizga\s+(?:yuborib|tarqatib)|ижтимоий\s+тармо[қк]ларда\s+тар[қк]алмо[қк]да|ijtimoiy\s+tarmoqlarda\s+tarqalmoqda)/iu;

const NEWS_HEARSAY_RE = /(?:айтилмо[қк]да|aytilmoqda|хабар\s+берилмо[қк]да|xabar\s+berilmoqda)/iu;
const NEWS_MEDIA_CUE_RE =
  /(?:#|\(видео\)|\(video\)|[ҳх]ушёрлик|hushyorlik|ого[ҳх]\s+б[ўу]линг|ogoh\s+bo'?ling|@[a-z0-9_]{4,}|t\.me\/|https?:\/\/)/iu;

const COMMERCIAL_SERVICE_AD_RE =
  /(?:(?:\bmchj\b|\bмчж\b|\booo\b|\bооо\b)[\s\S]{0,140}(?:хизмат\s+[қк]илади|xizmat\s+qiladi|бизга\s+мурожаат\s+[қк]илинг|bizga\s+murojaat\s+qiling|сифатли\s+хизмат|sifatli\s+xizmat)|(?:бизга\s+мурожаат\s+[қк]илинг|bizga\s+murojaat\s+qiling)[\s\S]{0,45}(?:\+?\d[\d\s\-()]{6,}\d|📞|☎️))/iu;

const OFFICIAL_DISPATCH_RE =
  /(?:(?:а[ҳх]оли\s+гуруп+алари|aholi\s+guruhlari|туман\s+гуруп+алари|tuman\s+guruhlari)[\s\S]{0,60}(?:етказ|хабардор|ого[ҳх]лантир|та[ъ']?кидла)|(?:магистрал\s+газ\s+[қк]увурларида|грс\s*ларда[нг]и?)[\s\S]{0,100}(?:узилишлар\s+б[ўу]лиши\s+мумкин|чоралари\s+к[ўу]рилмо[қк]да|магистрал\s+босими[\s\S]{0,40}тушиб|босимлар\s+жойига\s+туш))/iu;

const STAFF_POLL_RE =
  /(?:[ҳх]урматли|[hx]urmatli)\s+(?:фу[қк][ао]ролар|а[ҳх]оли|ма[ҳх]алладошлар|fuq[ao]rolar|aholi|ma[hx]alladoshlar)\s*[!,.:]?\s*[қк]айси\s+(?:дом|к[ўу]ча|уй|ма[ҳх]алла)ларда\s+(?:газ|свет|сув)\s+й[ўу][қк]\??$/iu;

const BLESSING_POEM_RE =
  /(?:дугонажонлар|dugonajonlar|дуо\s+[қк]иламан|duo\s+qilaman|юртга\s+тинчлик\s+с[ўу]раб|отам,?\s*онамни.{0,30}жигарларим|жума\s+(?:айёмингиз|муборак)|juma\s+(?:ayyomingiz|muborak)|хайрли\s+тонг\s+азизларим|xayrli\s+tong\s+azizlarim)/iu;

const SOCIAL_REEL_SHARE_RE = /(?:instagram\.com\/(?:reel|p)\/|tiktok\.com\/@|vm\.tiktok\.com\/)/i;

const MULTI_PHONE_RE = /(?:\+998[\d\s\-()]{7,13}|\b9[0-9][\s\-]?\d{3}[\s\-]?\d{2}[\s\-]?\d{2}\b)/g;

const STAFF_INTERNAL_RE =
  /(?:ма[ъ']?лумотини\s+ташайлар|ma'?lumotini\s+tashaylar|р[ўу]йхатни\s+ташланг|ro'?yxatni\s+tashlang)/iu;

const LOST_AND_FOUND_RE =
  /(?:эгаси.{0,40}олиб\s+кет|egasi.{0,40}olib\s+ket|топиб\s+олинди|topib\s+olindi|й[ўу][қк]олган.{0,40}топилди|yo'?qolgan.{0,40}topildi)/iu;

const PHONE_CONTACT_RE = /(?:\+?\d[\d\s\-()]{6,}\d|\[TEL\])/i;
const AGENCY_CONTACT_WORD_RE =
  /(?:ало[қк]а\s*б[ўу]лими|aloqa\s*bo'?limi|вайфай|wi-?fi|диспетчер|dispetcher|электрик|elektrik|газчи|gazchi|сувчи|suvchi)/iu;
const OWN_PROBLEM_VERB_RE =
  /(?:й[ўу][қк]|йок|yo'?q|yuq|[ўу]чди|o'?chdi|uchdi|ёрилди|yorildi|узилди|uzildi|ишламаяпти|ишламайди|ishlamayapti|ishlamaydi|о[қк]япти|о[қк]иб|oqyapti|oqib|келмаяпти|kelmayapti|чи[қк]маяпти|chiqmayapti|авария|avariya|т[ўу]либ|to'?lib|бузилган|buzilgan)/iu;

const PEER_CALL_ADVICE_RE =
  /(?:(?:тел(?:ефон)?|tel(?:efon)?)\s*(?:[қк]илинг|[қк]инг|[қк]илилар|qiling|kiling|qing|king|qililar|kililar)|[қк][ўу]н[ғг]иро[қк]\s*[қк]илинг|qo'?ng'?iroq\s*qiling|номери\s*борми|ра[қк]амини\s*беринг|nomeri\s*bormi|raqamini\s*bering)/iu;
const OWN_OUTAGE_CLAIM_RE =
  /(?:(?:бизда|bizda|к[ўу]чамизда|ko'?chamizda|уйимизда|uyimizda).{0,35}(?:й[ўу][қк]|йок|yo'?q|yuq|[ўу]чди|o'?chdi|ишламаяпти|ishlamayapti|чи[қк]маяпти|chiqmayapti))/iu;

const POSITIVE_STATUS_RE =
  /(?:сув\s+(?:чи[қк]ди|келди|бериляпти|берилябди|уланди)|suv\s+(?:chiqdi|keldi|berilyapti|berilyabdi|ulandi)|свет\s+(?:ёнди|енди|келди|бор-?у|бору)|светни\s+[ўу]чиришгани\s+й[ўу][қк]|svet\s+(?:yondi|keldi|bor-?u|boru)|svetni\s+o'?chirishkani\s+yo'?q?|газ\s+(?:келди|яхши|бор-?у|бору)|gaz\s+(?:keldi|yaxshi|bor-?u|boru)|(?:мусур|мусор|ахлат)\s*машина.{0,45}(?:юрибди|келди|кирди)|(?:musur|musor|axlat)\s*mashina.{0,45}(?:yuribdi|keldi|kirdi))/iu;
const OTHER_OUTAGE_NEGATION_RE =
  /(?:[ҳх]али\s*[ҳх]ам\s*й[ўу][қк]|hali\s*ham\s*yo'?q|(?:лекин\s+)?бизда\s+(?:й[ўу][қк]|[ўу]чди|чи[қк]маяпти)|(?:lekin\s+)?bizda\s+(?:yo'?q|o'?chdi|chiqmayapti)|(?:ток|свет)\s+(?:й[ўу][қк]|[ўу]чди)|(?:tok|svet)\s+(?:yo'?q|o'?chdi|uchdi)|сув\s+(?:й[ўу][қк]|чи[қк]маяпти)|suv\s+(?:yo'?q|chiqmayapti)|газ\s+(?:й[ўу][қк]|йук)|gaz\s+(?:yo'?q|yuq))/iu;

const DETAIL_ANCHOR_RE =
  /(?:\d+|к[ўу]ча|ko'?cha|дом|dom|уй|uy|мфй|mfy|ма[ҳх]алла|mahalla|тп|tp|соат|soat|кун|kun|[ҳх]афта|hafta|ой|oy|бола|bola|мактаб|maktab|бо[ғг]ча|bog'?cha|ён[ғг]ин|yong'?in|авария|avariya|ёрил|yoril|портла|portla|тошди|toshdi|о[қк]япти|oqyapti)/iu;

const FAILURE_DETAIL_HINT = /(?:kundan beri|\u043a\u0443\u043d\u0434\u0430\u043d \u0431\u0435\u0440\u0438|soatdan beri|\u0441\u043e\u0430\u0442\u0434\u0430\u043d \u0431\u0435\u0440\u0438|haftadan beri|\u04b3\u0430\u0444\u0442\u0430\u0434\u0430\u043d \u0431\u0435\u0440\u0438|yorildi|\u0451\u0440\u0438\u043b\u0434\u0438|uzildi|\u0443\u0437\u0438\u043b\u0434\u0438|yonib|\u0451\u043d\u0438\u0431|singan|\u0441\u0438\u043d\u0433\u0430\u043d|oqib|\u043e\u049b\u0438\u0431|avariya|\u0430\u0432\u0430\u0440\u0438\u044f|ishlamayapti|\u0438\u0448\u043b\u0430\u043c\u0430\u044f\u043f\u0442\u0438|to['\u02bc]?lib|\u0442\u045e\u043b\u0438\u0431|bosdi|\u0431\u043e\u0441\u0434\u0438|yomon|\u0451\u043c\u043e\u043d|buzilgan|\u0431\u0443\u0437\u0438\u043b\u0433\u0430\u043d)/i;

const PURE_INQUIRY_PATTERNS = [
  /(?:o['\u02bc]?chadimi|\u045e\u0447\u0430\u0434\u0438\u043c\u0438|o['\u02bc]?chdimi|o['\u02bc]?chtimi|o['\u02bc]?chganmi|\u045e\u0447\u0434\u0438\u043c\u0438|\u045e\u0447\u0442\u0438\u043c\u0438|\u0443\u0447\u0442\u0438\u043c\u0438|\u045e\u0447\u0433\u0430\u043d\u043c\u0438|\u0443\u0447\u0433\u0430\u043d\u043c\u0438|yonamikin|\u0451\u043d\u0430\u043c\u0438\u043a\u0438\u043d|yonadimi|\u0451\u043d\u0430\u0434\u0438\u043c\u0438|qachon keladi|kchon keladi|\u049b\u0430\u0447\u043e\u043d \u043a\u0435\u043b\u0430\u0434\u0438|\u043a\u0447\u043e\u043d \u043a\u0435\u043b\u0430\u0434\u0438|xabar yo['\u02bc]?qmi|\u0445\u0430\u0431\u0430\u0440 \u0439\u045e\u049b\u043c\u0438|nma boldi|nima bo['\u02bc]?ldi|\u043d\u0438\u043c\u0430 \u0431\u045e\u043b\u0434\u0438|keladimi|\u043a\u0435\u043b\u0430\u0434\u0438\u043c\u0438|beriladimi|\u0431\u0435\u0440\u0438\u043b\u0430\u0434\u0438\u043c\u0438|yoqildimi|\u0451\u049b\u0438\u043b\u0434\u0438\u043c\u0438|ishlayaptimi|\u0438\u0448\u043b\u0430\u044f\u043f\u0442\u0438\u043c\u0438)/i,
];

const AWARENESS_OR_DELIVERY_PATTERNS: readonly RegExp[] = [
  /(?:diqqat|диққат|диккат|ogoh\s+bo'?ling?|ого[ҳх]\s+б[ўу]лин[г]?).*(?:firibgar|фирибгар|фиробгар|kiber|кибер|apk|карта|karta)/i,
  /(?:kiberfiribgar|kiberfirobgar|киберфирибгар|киберфиробгар)/i,
  /(?:kiberjinoyat|кибержиноят)[\s\S]{0,80}(?:oltin\s+qoida|олтин\s+[қк]оида|himoyalan|[ҳх]имоялан)/iu,
  /(?:gaz\s*balon|газ\s*балон|газбалон).*(?:keldi|келди|kelarkan|келаркан|tarqatil|тар[қк]атил|o'?tadi|[ўу]тади|tayyorgarlik|тай[ёе]ргарлик)/i,
  /(?:brak|брак).*(?:almashtir|алиштир|алмаштир)/i,
  /(?:kecha\s+gaz\s+o|кеча\s+газ\s+о).*(?:tekshir|текшир|brak|брак|alishtir|алиштир|almashtir|алмаштир)/i,
];

const BOT_REPLY_ECHO_RE = /(?:@e_murojaat_bot|mas['\u02bb\u02bc\u2018\u2019]?ul\s+tashkilot\s*:)/iu;
const METAN_DRIVER_RE =
  /(?:метан|metan|заправка|zapravka|метанчи|учирит|очрид|очеред|ochered|ochrid|uchirit|стрелка\s*оч|strelka\s*och|газ\s*[қк]уйиш|газда\s*ким\s*бор|gazda\s*kim\s*bor)/iu;
const HOUSEHOLD_CONTEXT_RE =
  /(?:домда|уйда|хонадон|к[ўу]чада|газ\s*бал?лон|газбалон|uyimizda|domda|xonadon|ko'?chada|gaz\s*balon|gazbalon)/iu;
const PLANNED_OUTAGE_NOTICE_RE =
  /(?:та[ъ']?мирлаш\s+ишлари\s+муносабати|ta'?mirlash\s+ishlari\s+munosabati|профилактика\s+ишлари|ва[қк]тинча\s+т[ўу]хтатилади|vaqtincha\s+to'?xtatiladi|сувни\s+запас\s+[қк]илиб|suvni\s+zapas\s+qilib|(?:хабарнома|xabarnoma)\s*[!:]{1,3}[\s\S]{0,140}(?:соат|soat|та[ъ']?мирлаш|ta'?mirlash|т[ўу]хтатил|to'?xtatil|[ўу]чирил|o'?chiril))/iu;

/**
 * QAT'IY E'LON, REPOST VA REKLAMA DETEKTORI.
 *
 * ⚠️ `hazardous()`, `affected()`, `serviceFailure()` va `reconcile()` BU
 * NATIJANI BEKOR QILA OLMAYDI. Sabab: "Ёнғин хавфсизлиги ходими..." kabi
 * virusli postlarda "ёнғин", "пожар", "электр", "газ", "сув" so'zlari bor
 * va avval `hazardous()` shovqin filtrini bosib o'tib, bitta repostdan 3-4
 * ta `high` signal yaratib yuborardi.
 *
 * ⚠️ FAQAT SHUBHASIZ E'LON / REPOST / REKLAMA UCHUN: oddiy "diqqat" yoki
 * "ehtiyot bo'ling" so'zi bu yerga KIRITILMAYDI — aks holda "Diqqat, sim
 * uzilib tushdi, ehtiyot bo'linglar!" degan haqiqiy xavf xabari kesilardi.
 */
export function detectBroadcastOrPromo(rawText: string): "e'lon-ogohlantirish" | "reklama-elon" | null {
  const { newBody } = splitQuotedReply(rawText);
  const trimmed = newBody.trim().replace(/[\u2018\u2019\u02bb\u02bc`]/g, "'");
  if (!trimmed) return null;

  if (BOT_REPLY_ECHO_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (OBITUARY_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (VIRAL_CHANNEL_REPOST_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (NEWS_HEARSAY_RE.test(trimmed) && NEWS_MEDIA_CUE_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (SAFETY_POSTER_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (PLANNED_OUTAGE_NOTICE_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (OFFICIAL_DISPATCH_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (HURMATLI_ADDR_RE.test(trimmed) && OFFICIAL_NOTICE_CUE_RE.test(trimmed)) {
    return "e'lon-ogohlantirish";
  }
  if (STAFF_POLL_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (STAFF_INTERNAL_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (LOST_AND_FOUND_RE.test(trimmed)) return "e'lon-ogohlantirish";
  if (AWARENESS_OR_DELIVERY_PATTERNS.some((re) => re.test(trimmed))) {
    return "e'lon-ogohlantirish";
  }
  if (HARD_AD_PROMO_RE.test(trimmed)) return "reklama-elon";
  if (COMMERCIAL_SERVICE_AD_RE.test(trimmed)) return "reklama-elon";
  if (
    trimmed.length < 130 &&
    !OWN_PROBLEM_VERB_RE.test(trimmed) &&
    !CIVIC_EMERGENCY_HINT.test(trimmed) &&
    (trimmed.match(MULTI_PHONE_RE)?.length ?? 0) >= 2
  ) {
    return "reklama-elon";
  }
  if (
    SOCIAL_REEL_SHARE_RE.test(trimmed) &&
    trimmed.length < 180 &&
    !OWN_PROBLEM_VERB_RE.test(trimmed) &&
    !CIVIC_EMERGENCY_HINT.test(trimmed)
  ) {
    return "e'lon-ogohlantirish";
  }
  if (
    BLESSING_POEM_RE.test(trimmed) &&
    !CIVIC_EMERGENCY_HINT.test(trimmed) &&
    !/(?:свет|сивет|ток|газ|сув|ахлат|мусор|чи[қк]инди|svet|tok|gaz|suv|axlat|musor|chiqindi)\s+(?:й[ўу][қк]|йок|yo'?q|yuq|[ўу]чди|o'?chdi|келмаяпти|kelmayapti|чи[қк]маяпти|chiqmayapti)/iu.test(
      trimmed,
    )
  ) {
    return "e'lon-ogohlantirish";
  }
  return null;
}

export function isBroadcastOrPromo(rawText: string): boolean {
  return detectBroadcastOrPromo(rawText) !== null;
}

function detectHeuristicNoise(rawBody: string): NoiseReason | null {
  const trimmed = rawBody.trim().replace(/[\u2018\u2019\u02bb\u02bc`]/g, "'");
  if (!trimmed) return "matn-yo'q";
  const broadcast = detectBroadcastOrPromo(trimmed);
  if (broadcast) return broadcast;
  if (METAN_DRIVER_RE.test(trimmed) && !HOUSEHOLD_CONTEXT_RE.test(trimmed)) {
    return "reklama-elon";
  }
  if (
    trimmed.length < 90 &&
    PHONE_CONTACT_RE.test(trimmed) &&
    AGENCY_CONTACT_WORD_RE.test(trimmed) &&
    !OWN_PROBLEM_VERB_RE.test(trimmed)
  ) {
    return "telefon-sorov";
  }
  if (
    trimmed.length < 120 &&
    PEER_CALL_ADVICE_RE.test(trimmed) &&
    !OWN_OUTAGE_CLAIM_RE.test(trimmed)
  ) {
    return "telefon-sorov";
  }
  if (LOOKUP_REQUEST_PATTERNS.some((re) => re.test(trimmed))) return "telefon-sorov";
  if (POSITIVE_STATUS_RE.test(trimmed) && !OTHER_OUTAGE_NEGATION_RE.test(trimmed)) {
    return "hal-qilingan";
  }
  if (!CIVIC_EMERGENCY_HINT.test(trimmed) && AD_PROMO_PATTERNS.some((re) => re.test(trimmed))) {
    return "reklama-elon";
  }
  const bodyNoTs = trimmed.replace(/\[\d{2}:\d{2}\]\s*/g, "").trim();
  if (bodyNoTs.length < 18 && !DETAIL_ANCHOR_RE.test(bodyNoTs)) {
    return "qisqa-rozilik";
  }
  if (
    bodyNoTs.length <= 80 &&
    !FAILURE_DETAIL_HINT.test(bodyNoTs) &&
    PURE_INQUIRY_PATTERNS.some((re) => re.test(bodyNoTs))
  ) {
    return "oddiy-savol";
  }
  return null;
}

// Keep explicit service failures even if the message is only two words.
export function serviceFailure(raw: string): "power" | "gas" | "water" | "waste" | null {
  if (isBroadcastOrPromo(raw)) return null;
  const text = raw.toLowerCase().replace(/[’‘ʻʼ'ʼ‛\x60]/g, "").replace(/\s+/g, " ").trim();
  if (/rahmat|рахмат|раҳмат|спасибо|muammo yoq|муаммо й[ўу][қк]|hal (?:bo|qi)l|bartaraf etildi|ertaga|эртага|завтра|@e_murojaat_bot|e[’']?lon|sotiladi|сотилади|reklama|объявление|https?:/.test(text)) return null;
  if (/(?:мус[ои]р|чи[қк]инди|ахлат|mus[oi]r|chiqindi|axlat|toza hudud|тоза [ҳх]удуд)/.test(text) &&
      /олиб (?:кетм|кетилм|кетишм|кетинг|кетсин)|ва[қк]тида келсин|келмади|келмаяп|олмаяп|не (?:вывоз|вывез|забира)|olib (?:ketm|ketilm|ketishm|keting|ketsin)|vaqtida kelsin|kelmadi|kelmayap|kelmaydi|olmayap/.test(text) &&
      !/ноқонуний|но[қк]онуний|ё[қк]иш|yoqish|noqonuniy|сжига|свалк/.test(text)) return "waste";
  const m=text.match(/^(?:(?:бизда|маҳаллада|яна|bizda|yana|kechadan beri|кечадан бери|у нас|опять) )*(свет|сивет|ток|электр|svet|tok|elektr|газ|gaz|сув|suv|suw|вода) (?:[яy](?:на|ana) )?(?:й[ўу][қк]|yo[qk]|[ўу]чди|ochdi|uzildi|келмаяпти|kelmayapti|отключили|пропала?)[.! ]*$/u);
  if (!m) return null;
  return /газ|gaz/.test(m[1]) ? "gas" : /сув|suv|suw|вода/.test(m[1]) ? "water" : "power";
}

export function isNoiseSignal(raw: string): boolean {
  return detectNoise(raw) !== null;
}

export function detectNoise(rawText: string): NoiseReason | null {
  const { newBody } = splitQuotedReply(rawText);
  const text = normalize(newBody);

  // ── 1. MATN YO'QMI ──────────────────────────────────────────────
  // ⚠️ Emoji, stiker izohi, faqat raqam — promptdagi 3-holat.
  if (letterCount(text) < 2) return "matn-yo'q";
  const heuristic = detectHeuristicNoise(newBody);
  if (heuristic && !["qisqa-rozilik","oddiy-savol","hal-qilingan"].includes(heuristic)) return heuristic;
  if (serviceFailure(newBody)) return null;
  if (heuristic) return heuristic;

  // ── 2. FAQAT HAVOLAMI ───────────────────────────────────────────
  // ⚠️ Havola OLIB TASHLANIB qolgan matn qaraladi: havola YONIDA
  // shikoyat yozilgan bo'lsa (promptdagi qoida) u O'TADI.
  //
  // ⚠️ QOIDA FAQAT HAVOLA BOR XABARGA TEGISHLI. Avval shu shart
  // yo'q edi va qoida HAMMA qisqa xabarni "faqat-havola" deb
  // to'sardi — ya'ni "suv yo'q" (6 harf, havolasiz) ham qirqilardi.
  // Tirik ma'lumotda tutilgan: 4611 signallik kesimda 189 xabar shu
  // sabab bilan to'silgan, holbuki ko'pida havola YO'Q edi.
  const links = /https?:\/\/\S+|t\.me\/\S+|www\.\S+/g;
  if (links.test(text)) {
    const withoutLinks = text.replace(links, " ");
    if (letterCount(withoutLinks) < 10) return "faqat-havola";
  }

  // ── 3. HAL QILINGANI / JAVOBNING O'ZI ───────────────────────────
  // ⚠️ OB'EKT TEKSHIRUVIDAN OLDIN: "suv murojaat qilindi" da ob'ekt
  // BOR, lekin u shikoyat emas.
  if (hasPart(text, RESOLVED_PARTS)) return "hal-qilingan";

  // ── 4. E'LON / OGOHLANTIRISH / FORWARD ──────────────────────────
  if (hasPart(text, BROADCAST_PARTS)) return "e'lon-ogohlantirish";

  // ── 5. QISQA ROZILIK ────────────────────────────────────────────
  const bare = text.replace(/[^a-zЀ-ӿ' ]/g, "").trim();
  if (SHORT_NOISE.includes(bare)) return "qisqa-rozilik";

  // ── 6. ANIQ NARSA BORMI ─────────────────────────────────────────
  // ⚠️ `MUAMMO TESTI` NING 1-SHARTI, KODDA. Uzun xabar O'TADI:
  // ob'ekti ro'yxatga tushmagan so'z bilan atalgan bo'lishi mumkin.
  if (letterCount(text) >= MIN_LENGTH_WITHOUT_OBJECT) return null;

  const hasObject =
    hasPart(text, OBJECT_PARTS) || hasWord(text, OBJECT_WORDS);

  return hasObject ? null : "aniq-narsa-yo'q";
}

/**
 * TAKRORNI ANIQLASH UCHUN BARMOQ IZI.
 *
 * ⚠️ MATNNING O'ZI EMAS, NORMALLASHTIRILGANI: ayni shikoyat turli
 * bezak, apostrof va bo'sh joy bilan yozilsa ham bitta iz beradi.
 * Harf va raqamdan boshqa hamma narsa tashlanadi — emoji va tinish
 * belgisi takrorni "boshqa matn" qilib ko'rsatmasligi kerak.
 */
export function fingerprint(rawText: string): string {
  return normalize(rawText).replace(/[^a-z0-9Ѐ-ӿ]/g, "");
}

/**
 * MAVZU OILALARI — TAKRORNI BIRLASHTIRISH UCHUN.
 *
 * ⚠️ NIMA UCHUN BARMOQ IZI YETARLI EMAS. `fingerprint` faqat AYNI
 * matnni tutadi, lekin eng katta shovqin manbai — AYNI VOQEANI
 * boshqa-boshqa so'z bilan yozish. 2026-11-25 kesimida bitta svet
 * uzilishi shunday ko'rinadi:
 *
 *   "Сиветга нима болди", "Свет хамада учдми", "Svet nmaga ochdi",
 *   "Svet xammada o'chdimi", "Hammada ochdimi svet", "Гулшанда свет
 *   учди", "Bo'stonda ham svet o'chib qoldi", "Свет келадими Бустон
 *   кучага", "Раис хабариз борми свет учганидан", "Svet qachon yonadi"
 *
 * Hammasining ob'ekti BOR, ya'ni `detectNoise` dan O'TADI va
 * barmoq izlari ham BOSHQA-BOSHQA. Promptdagi "bitta signalga
 * birlashtir" qoidasi esa faqat BITTA so'rov ichida ishlaydi:
 * guruhdan bir aylanishda 15 xabar olinadi, qolgani keyingisida —
 * ya'ni model o'zining avvalgi xulosasini KO'RMAYDI.
 *
 * ⚠️ RO'YXAT `OBJECT_PARTS` DAN AJRATIB YOZILADI, undan
 * HOSILA QILINMAYDI: ob'ekt ro'yxati "shikoyatmi?" degan savolga
 * ishlaydi, bu esa "AYNI MASALAMI?" degan BOSHQA savolga. Ikkisini
 * bitta ro'yxatga qo'shish birini o'zgartirganda ikkinchisini
 * jimgina buzardi.
 */
const RAW_TOPIC_FAMILIES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["elektr", ["svet", "свет", "сивет", "сивэт", "сивот", "sovet",
    "совет", "elektr", "электр",
    "chiroq", "чирок", "чироқ", "liniya", "линия", "lineya", "линя",
    "faza", "фаза", "tok", "ток", "transformator", "трансформатор",
    "fonar", "фонар", "yoritish", "ёритиш"]],
  // ⚠️ "су"/"su" MAVZU OILASIGA HAM: aks holda "су качон чикад"
  // ob'ekt testidan o'tib, lekin mavzusi topilmay, har safar
  // ALOHIDA signal bo'lardi (`topicKey` izohiga qara).
  ["suv", ["suv", "сув", "су ", " су", "nasos", "насос", "quvur",
    "кувур", "труба", "isitish", "иситиш", "otopleniye", "отоплени"]],
  ["gaz", ["gaz", "газ", "balon", "балон", "болон", "plita", "плита"]],
  ["axlat", ["axlat", "ахлат", "musor", "мусор", "musr", "муср",
    "мусир", "chiqindi", "чикинди", "чиқинди"]],
  ["kanalizatsiya", ["kanalizatsiya", "канализация", "ariq", "арик",
    "ариқ", "zaxkash", "захкаш"]],
  ["yo'l", ["yo'l", "йул", "йўл", "asfalt", "асфальт", "trotuar",
    "тротуар", "koprik", "ko'prik", "куприк", "кўприк", "quduq",
    "кудук", "қудуқ", "lyuk", "люк"]],
  ["transport", ["avtobus", "автобус", "bekat", "бекат", "marshrut",
    "маршрут", "transport", "транспорт"]],
  ["ijtimoiy", ["nafaqa", "нафака", "нафақа", "pensiya", "пенсия",
    "subsidiya", "субсидия", "yordam", "ёрдам", "ro'yxat", "руйхат",
    "рўйхат"]],
  ["hujjat", ["ma'lumotnoma", "маълумотнома", "hujjat", "хужжат",
    "ҳужжат", "spravka", "справка", "ariza", "ариза", "navbat",
    "навбат"]],
  ["muassasa", ["maktab", "мактаб", "bog'cha", "богча", "боғча",
    "bogcha", "shifoxona", "шифохона", "poliklinika", "поликлиника",
    "dorixona", "дорихона"]],
  ["xodim", ["rais", "раис", "xodim", "ходим", "nozir", "нозир",
    "inspektor", "инспектор", "mirshab", "миршаб", "prorab", "прораб"]],
  ["pul", ["to'lov", "тулов", "тўлов", "qarz", "карз", "қарз",
    "jarima", "жарима", "soliq", "солик", "солиқ", "tarif", "тариф",
    "schyotchik", "счетчик", "hisoblagich", "ҳисоблагич", "хисоблагич"]],
];

/** ⚠️ Naqshlar bir marta qolipga solinadi — `OBJECT_PARTS` dagi sabab. */
const TOPIC_FAMILIES: ReadonlyArray<readonly [string, readonly string[]]> =
  RAW_TOPIC_FAMILIES.map(([family, words]) => [family, prep(words)] as const);

/**
 * XABARNING MAVZU KALITI — `null` bo'lishi mumkin.
 *
 * ⚠️ `null` — BIRLASHTIRMASLIK degani, "mavzusi yo'q" degani EMAS.
 * Oila ro'yxatiga tushmagan shikoyat (masalan "it talayapti")
 * HAR DOIM alohida signal bo'lib qoladi. Bu ATAYLAB: tanimagan
 * narsani birlashtirish — shikoyatni YO'QOTISH, tanimagan narsani
 * o'tkazib yuborish esa faqat bitta ortiqcha signal.
 *
 * ⚠️ BIR NECHTA OILA TOPILSA HAMMASI OLINADI va ALIFBO TARTIBIDA
 * yoziladi: "svet ham yo'q, suv ham yo'q" degan xabar `elektr+suv`
 * kalitini oladi va u YOLG'IZ "svet" shikoyati bilan birlashmaydi —
 * ikkisi boshqa masala.
 */
export function topicKey(rawText: string): string | null {
  const flat = normalize(rawText).replace(/'/g, "");
  const found = TOPIC_FAMILIES.filter(([, words]) =>
    words.some((word) => flat.includes(word)),
  ).map(([family]) => family);

  return found.length > 0 ? found.sort().join("+") : null;
}
