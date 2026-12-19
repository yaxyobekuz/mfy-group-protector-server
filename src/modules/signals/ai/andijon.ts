import { SignalKind, SignalSeverity } from "@prisma/client";
import type { AnalyzableMessage, AnalyzableCategory, AnalyzedSignal } from "./signal-ai.service";
import { isBroadcastOrPromo, splitQuotedReply } from "./signal-noise.filter";

export const HOURS = { power: 1, gas: 1, water: 2, waste: 5 } as const;
export type Domain = keyof typeof HOURS;
const names: Record<Domain, RegExp> = {
  power: /^elektr energiya/i,
  gas: /^tabiiy va suyultirilgan gaz/i,
  water: /^ichimlik suv/i,
  waste: /^toza hudud/i,
};
const domains = Object.keys(HOURS) as Domain[];
export function domainOf(name: string) {
  return domains.find((d) => names[d].test(name));
}
export const LOCAL_GUIDE = [
  "Andijon yozuvi: svet, сивет, свeт, tok, ток, elektr, liniya, фаза, 30тп, ТП-30, трансформатор. «ТП учган» elektr ta’minoti uzilganini bildiradi. «Учди», «ўчти», «очди», «йук», «йўқ», «келмаяпти» ni xizmat va suhbat kontekstida tushun.",
  "Bir muallifning yaqin xabarlarini birga o‘qi. «Свет йокиш керак мактаб олдида тасраб кетибди ... 30тп учган» — elektr tarmog‘i. Maktab mo‘ljal. Chiroq tushgani aytilmagan. «Ko‘cha fonari singan» — Obodonlashtirish. Tashxis yoki manzil to‘qima.",
  "Газ балон yetkazish va tabiiy gaz uzilishi, suv bosimi va kanalizatsiya, chiqindini olib ketish va hisob-kitob alohida muammolar. Xavf xabarlarini alohida chiqar.",
  "Elektr, tabiiy gaz, ichimlik suvi uzilishi yoki maishiy chiqindi olib ketilmagani bo‘yicha takror shikoyatlarni ham o‘z messageId si bilan chiqar. Mualliflarni server sanaydi. Bir xabarda mustaqil so‘rovlar bo‘lsa barcha tegishli yo‘nalishlarni saqla.",
  "«Sizlar yondi dedingiz, bizda hali yo‘q» — avvalgi javobga e’tiroz. «Yondi, keyin yana o‘chdi» — yangi hodisa. «Rahmat, yondi» — shikoyat emas.",
].join("\n");

const chars: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "yo",
  ж: "j",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "x",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sh",
  ъ: "",
  ы: "i",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
  ў: "o",
  қ: "q",
  ғ: "g",
  ҳ: "h",
};
export function fold(s: string) {
  return s
    .toLowerCase()
    .replace(/[а-яёўқғҳ]/g, (ch) => chars[ch] ?? ch)
    .replace(/[’‘ʻʼ'\x60]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
const tp = /\b(?:\d+\s*tp|tp\s*\d*|transformator[a-z]*|transfarmator[a-z]*|transformatr[a-z]*)\b/;
const lights =
  /\b(?:kocha|kucha|yol|ulitsa|ulichn[a-z]*)\s+(?:chiro[qk]|yorit|fonar|lampa)|\b(?:fonar|projektor|lampa|yoritish)\w*/;
const words: Record<Domain, RegExp> = {
  power:
    /\b(?:(?:si?v[ei]t|sivet|sved|elek?tr|elektir|faza|liniya|napryajeni)[a-z]*|tok(?:ni|ka|i|da|imiz|dan|di)?|[0-9]*tp[0-9]*|transformator\w*)\b/,
  gas: /\b(?:gaz(?:i|ni|imiz|dan|da|ga|di|lar|imizni)?|gaza|gazosnab\w*)\b/,
  water: /\b(?:su[vw](?:ni|i|imiz|imizni|dan|ga|di|da|lar|lari)?|vod[auyi]|vodosnab\w*)\b/,
  waste: /\b(?:chi[qk]indi\w*|axlat\w*|ahlat\w*|mus[oi]?r\w*|toza hudud|otxod\w*)\b/,
};
const exclusions: Record<Domain, RegExp> = {
  power: /hisoblagich|schyot|schetchik|shyotchik|kvitansiya|tarif|qarz|tolov|podklyuch|svetofor|leva tok|noqonuniy (?:tok|ulan)|(?:grafik|jadval|cheklov vaqt)\w* .{0,25}(?:ozgartir|kochiri|almashtir)/,
  gas: /ball?on|metan|zapravka|propan|suyultirilgan|gazball?on|hisoblagich|qarz|tolov|tarif/,
  water:
    /suv (?:mashin|moshin|yetkazib ber)|kanalizats|oqova|ar[iy][qk]|sugor|issiq suv|issik suv|otoplen|loyqa|iflos|zaharl|zaxarl|hisoblagich|qarz|tolov|tarif/,
  waste: /noqonuniy|nokonuniy|yoqish|yoqya|yoqil|sv[aо]lk|szhiga|tarif|hisob kitob|qarzdor|ortiqcha pul/,
};
const outage =
  /\b(?:y[ou][kq](?:mi|ku|da|ligi\w*|lar|u)?|[uo]ch(?:di|ti|gan|ib|yap\w*|iril\w*|vott\w*|vor\w*|dimi)|[uo]z[ui]l\w*|kelm\w*|kemay\w*|kemiy\w*|yonm\w*|yo[qk]ilm\w*|berilma\w*|pas[t]?(?:ay\w*)?|kuchsiz\w*|net|otklyuch\w*|propal\w*|ne rabotaet|qachon|kachon|qacon|qachonki|qaytadimi|yo[qk]ib ber\w*)\b/;
const missed =
  /olib (?:ketm|chi[qk]m|ketilma|chi[qk]ilma|keting|ketsin|ketishm|ketgani|ketadimi|keling)|opket\w*|obket\w*|omayap|olmadi|olmay|ketmadi|kelmay|kemay|kemiy|kelmadi|kelmap|kelgani|keladimi|kelishadi|kelsin|olib ketilm\w*|olib ketishmay|t[ou]lib|[qk]achon|ne (?:vyvo|zabir|prie)|yigil\w* [qk]ol/;
const confirm =
  /\b(?:rahmat|raxmat|spasibo|tashakkur|muammo yoq|muammo yuq|muammo yuk|hal boldi|bartaraf etildi|tiklandi|olib ketildi|yonibdi|yondi|keldi|berildi)\b/;
const exclude =
  /\b(?:elon|ogohlantirish|profilaktika|reklama|sotiladi|ob[y]?avlenie|ertaga .*ochiriladi|zap[aо]s|rasmiy murojaat yuborish|e murojaat bot)\b/;
export function hazardous(text: string) {
  if (isBroadcastOrPromo(text)) return false;
  return /gaz(?:i|dan)? (?:hid|xid|siz|chiqay|chikay)|(?:is|tabiiy) gazi siz|zapax gaza|utechka|yongin|yon[gk]in|portla|pojar|avariya xavf|(?:(?<!\bbo)sim|kabel|provod)\w* .{0,30}(?:uzil|tush|osil|yerda|erda|yotib)|tok ur|uchqun|iskrit|elektr toki ur|transformator\w* (?:yonay|portla|tutun)/.test(
    fold(text),
  );
}
export function disputed(text: string) {
  const s = fold(text);
  return (
    (/\b(?:hali(?!gi\b)\w*|xali(?!gi\b)\w*|hanuz|xanuz|hamon|xamon|haligacha|baribir|avvalgidek|aytdi\w*|yolg[oa]n\w*|dedin\w*|dedilar|deyapsiz\w*|do six por|po prezhnemu|tak i)\b/.test(
      s,
    ) &&
      /\b(?:y[ou][kq](?:mi|ku|da|ligi\w*|lar|u)?\b|kelma|kemay|kemiy|ishlama|yonma|yo[qk]ilma|berilma|yechilma|ketma|ketilma|olinma|qilinma|bolma|tiklanma|net\b|ne (?:dali|zabral|rabota)|yolg[oa]n)/.test(
        s,
      )) ||
    /\b(?:hal (?:bolma|qilinma|kilinma)|bartaraf (?:etilma|qilinma)|muammo davom|yolg[oa]n javob|reshena ne byla|ne reshena)/.test(
      s,
    )
  );
}
export function freshOutage(t: string) {
  return /(?:yondi|yonib|keldi|berildi|tiklandi|poyavil\w*|byl[ao]?).{0,45}(?:yana|qayta|kayta|snova|opyat).{0,18}(?:[ou]ch|uzil|otklyuch|propal|y[ou][kq])/.test(
    fold(t),
  );
}
export function resolvedOnly(t: string) {
  const s = fold(t);
  const negative = s.replace(/\bmuammo y[ou][kq]\b/g, "");
  if (/\b(?:y[ou][kq]|kelma\w*|yonma\w*|ishlama\w*|[ou]chdi|ketilma\w*|net)\b/.test(negative)) return false;
  return (
    (confirm.test(s) || /\b(?:bor ekan|ishlayapti|yaxshi boldi)\b/.test(s)) &&
    !disputed(t) &&
    !freshOutage(t) &&
    !/(?:lekin|ammo|biroq|yana|bizda|bizlarda|hali|xali|boshqa).{0,45}(?:y[ou][kq]|[ou]ch|ishlam|kelm|yonm|uzil)/.test(
      s,
    )
  );
}
export function affected(text: string, quote?: string | null): Domain[] {
  if (isBroadcastOrPromo(text)) return [];
  const s = fold(text);
  if (!s || exclude.test(s) || resolvedOnly(text) || /https?:\/\//i.test(text)) return [];
  const follow =
    /^(?:bizda|bizayam|bizdayam|bizani|bizning|menda|bizlarda|bizda[y]?am|u nas) (?:ham|xam|yam|am|toq?zhe)\b/.test(
      s,
    ) || disputed(text);
  const context = quote && follow && !domains.some((k) => words[k].test(s)) ? fold(quote) : "";
  const result = domains.filter((k) => {
    if (!words[k].test(s + " " + context) || exclusions[k].test(s + " " + context)) return false;
    if (k === "power" && lights.test(s + " " + context) && !tp.test(s + " " + context)) return false;
    if (context)
      return !hazardous(context) && !domains.some((other) => other !== k && words[other].test(context));
    if (domains.some((other) => other !== k && words[other].test(s))) {
      const tail = s.slice(s.search(words[k])).replace(words[k], "").trim();
      if (/^(?:bor|keldi|yondi|tiklandi|ishlayapti|kelgan|olib ketildi)\b/.test(tail)) return false;
    }
    if (k === "waste") return missed.test(s) || disputed(text);
    return outage.test(s) || disputed(text) || freshOutage(text);
  });
  return result;
}
export function utilityMatch(
  name: string,
  text: string,
  summary: string,
  quote?: string | null,
): Domain | undefined {
  const split = splitQuotedReply(text);
  text = split.newBody;
  quote = quote ?? split.quotedContext;
  if (isBroadcastOrPromo(text) || isBroadcastOrPromo(summary)) return;
  const k = domainOf(name);
  if (!k || hazardous(text + " " + summary) || resolvedOnly(text)) return;
  const n = fold(text);
  if (exclusions[k].test(n) || exclude.test(n) || (k === "power" && lights.test(n) && !tp.test(n))) return;
  if ((k === "power" || k === "water") && exclusions[k].test(fold(summary))) return;
  if (affected(text, quote).includes(k)) return k;
  if (words[k].test(n) && domains.some((other) => other !== k && words[other].test(n))) return;
  const desc = fold(summary);
  if (exclusions[k].test(desc)) return;
  if (
    k === "waste"
      ? /olib (?:ket|chiq)|yigib|mashina.*kelm|tashib ket/.test(desc)
      : /uzilish|uzilgan|ochgan|ochib|ochiril|toxtagan|toxtatil|kelmay|berilma|yoqligi|mavjud emas|bosim.*past|kuchlanish.*past|tikla|taminotida muammo/.test(
          desc,
        )
  )
    return k;
}
const descriptions: Record<Domain, string> = {
  power: "Elektr ta’minotida uzilish haqida xabar berildi.",
  water: "Ichimlik suvi ta’minotida muammo borligi aytilmoqda.",
  gas: "Tabiiy gaz ta’minotida muammo borligi aytilmoqda.",
  waste: "Maishiy chiqindilar o‘z vaqtida olib ketilmayotgani aytilmoqda.",
};
export function powerContext(text: string) {
  const s = fold(splitQuotedReply(text).newBody);
  return (
    (words.power.test(s) || tp.test(s)) && !lights.test(s) && !exclusions.power.test(s) && !exclude.test(s)
  );
}
export function reconcile(
  batch: AnalyzableMessage[],
  signals: AnalyzedSignal[],
  cats: AnalyzableCategory[],
  context: Pick<AnalyzableMessage, "senderTgId" | "chatId" | "sentAt" | "text">[] = batch,
) {
  const byId = new Map(signals.map((s) => [s.messageId, s]));
  const ids = new Map(domains.map((k) => [k, cats.find((c) => domainOf(c.name) === k)?.id]));
  const light = cats.find((c) => /^Obodonlashtirish/i.test(c.name))?.id;
  const result: AnalyzedSignal[] = [];
  let previous: { key: Domain; at: number } | undefined;
  for (const m of batch) {
    const item = byId.get(m.messageId);
    const { newBody: body, quotedContext } = splitQuotedReply(m.text);
    if (isBroadcastOrPromo(body) || (item && isBroadcastOrPromo(item.summary))) continue;
    const n = fold(body);
    const nearby = m.senderTgId
      ? context
          .filter(
            (other) =>
              other.senderTgId === m.senderTgId &&
              other.chatId === m.chatId &&
              Math.abs(+other.sentAt - +m.sentAt) <= 180000,
          )
          .map((o) => splitQuotedReply(o.text).newBody)
          .join(" ")
      : body;
    const transformer = tp.test(fold(nearby)) && outage.test(fold(nearby)) && powerContext(body);
    const danger = hazardous(body) && !exclude.test(n) && !resolvedOnly(body);
    let matches = affected(body, m.replyToText ?? quotedContext);
    if (danger)
      matches = domains.filter(
        (k) =>
          words[k].test(n) ||
          (k === "power" && /(?:(?<!\bbo)sim|kabel|provod)\w* .*(?:uzil|tush|osil|yerda|erda|yotib)/.test(n)),
      );
    if (
      !matches.length &&
      previous &&
      +m.sentAt - previous.at <= 120000 &&
      !m.replyToText &&
      /^(?:bizda|bizlarda|menda) (?:ham|xam|yam)(?: y[ou][kq])?$/.test(n)
    )
      matches = [previous.key];
    if (transformer && !matches.includes("power") && !resolvedOnly(body)) matches.push("power");
    if (!danger && matches.length === 1) previous = { key: matches[0], at: +m.sentAt };
    else previous = undefined;
    if (!item && !matches.length && !danger) continue;
    if (
      resolvedOnly(body) &&
      !danger &&
      !matches.length &&
      (!item || domainOf(cats.find((c) => c.id === item.categoryId)?.name ?? "")) &&
      !/(ammo|lekin|biroq|no )/.test(n)
    )
      continue;
    let chosen = item?.categoryIds?.length
      ? [...item.categoryIds]
      : item?.categoryId
        ? [item.categoryId]
        : [];
    const required = matches.map((k) => ids.get(k)).filter((x): x is string => !!x);
    if (danger && !required.length && !chosen.length) {
      const emergency = cats.find((c) => /^Favqulodda/.test(c.name));
      if (emergency) chosen.push(emergency.id);
    } else if (required.length) {
      if (transformer || (matches.includes("power") && !lights.test(n)))
        chosen = chosen.filter((c) => c !== light);
      chosen = [...new Set([...required, ...chosen])].slice(0, 3);
    } else if (
      item &&
      light &&
      lights.test(n) &&
      !tp.test(n) &&
      !hazardous(body) &&
      !matches.includes("power")
    ) {
      chosen = [...new Set([light, ...chosen.filter((c) => c !== ids.get("power"))])].slice(0, 3);
    } else if (!item) continue;
    if (!item && !chosen.length) continue;
    const summary = danger
      ? body
      : transformer && matches.includes("power")
        ? "Transformator punkti (TP) bilan bog‘liq elektr uzilishi haqida xabar berildi."
        : !item && matches.length
          ? descriptions[matches[0]]
          : (item?.summary ?? body);
    result.push({
      kind: SignalKind.complaint,
      severity: SignalSeverity.normal,
      confidence: 0.93,
      ...item,
      ...(danger ? { severity: SignalSeverity.high } : {}),
      chatId: m.chatId,
      messageId: m.messageId,
      senderTgId: m.senderTgId,
      senderName: m.senderName,
      sentAt: m.sentAt,
      categoryIds: chosen,
      categoryId: chosen[0] ?? null,
      summary,
    });
  }
  return result;
}
