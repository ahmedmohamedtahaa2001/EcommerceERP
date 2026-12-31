import { asksToStop } from "@saturn/domain";
import { describe, expect, it } from "vitest";

import { flowWords } from "../src/operations/flow-ports";
import { parseConfirmationReply } from "../src/contexts/sales/risk/service";

const STOP = [
  "الغاء الاشتراك", "إلغاء الاشتراك!", "الغي الاشتراك من فضلك", "مش عايز رسايل", "مش عاوزة رسائل تاني", "بلاش رسايل", "وقفوا الرسايل", "ايقاف الرسائل",
  "متبعتوش تاني", "ماتبعتوش رسايل", "لا ترسلوا رسائل", "لا اريد رسائل", "STOP", "stop.", "unsubscribe", "Unsubscribe me please", "No more messages", "stop sending me offers",
  "please stop", "stop spamming", "مش عايزين رسايل", "ماتبعتليش تاني", "I don't want your messages", "مش عايز رسايل ولا عروض تاني",
  "don't send me messages", "opt out", "ستوب", "كفاية رسايل", "كفايه اعلانات",
  "لا ترسلوا لي مرة اخرى", "لا تراسلوني", "لا، متبعتوليش تاني", "no, stop messaging me", "dont text me", "i want to unsubscribe",
];
/** About an order: never an unsubscribe. */
const CANCEL = ["الغاء", "إلغاء الطلب", "الغي الاوردر", "2", "لا", "cancel", "cancel my order", "مش عايز", "مش عايز الاوردر",
  "لا شكرا", "لا مش عايزه", "لا خلاص", "الغي الطلب لو سمحت", "cancel it please", "no thanks"];
/** Both at once, or not clear: a person reads it. */
const PERSON = [
  "الغي عشان مجاليش رسالة", "cancel it, I found better offers", "I don't want it, the offers are better elsewhere",
  "لسه متبعتوش", "ليه متبعتوش؟", "التيشيرت متبعتوش", "مش عايز رسالة، كلموني", "مش عايز المقاس ده عايز اللي في العروض", "No, I got no message from the courier",
  "الغي الاوردر ومتبعتوش رسايل", "stop my order", "وقف الطلب", "no more messages about my order", "الرسايل مش بتوصل",
  "لا ترسلوا", "لا متبعتوش", "لا ترسلوا لي", "مش عايز تبعتولي تاني", "no more", "don't stop sending me offers", "don't unsubscribe me", "مش عايز الغي الاشتراك", "بلاش الغاء الاشتراك",
  "cancel it all, offers", "i want messages", "الغي دي عروض بقي",
  "مفيش مشكلة", "لا مشكلة", "لا مانع", "no problem", "no worries", "لا تقلق انا موافق", "مش مشكلة ابعته", "مش فاهم", "مش عارف", "مش دلوقتي", "مش هكون موجود النهارده", "لا عايز الاوردر",
  "لا تتصلوا بيا", "لا تكلموني تاني", "no calls please", "لا متلغيش", "no don't cancel", "2 قطعة", "ok but cancel it", "تمام بس مش عايزه", "تمام بس الغي الاوردر", "ok but no more messages",
  "no, cancel it", "no cancel", "لا الغي", "مش عايز الغي", "مش عايز الغي الاوردر", "ايوه الغوا الاوردر", "تمام الغيها", "ok كنسل", "تمام بلاش", "yes cancelled", "ok never mind", "تمام مبقتش عايزه", "ok i don’t want it",
  "ايوه مين معايا", "نعم؟", "ok wait", "تمام بس استنى", "sure tomorrow", "اه بس العنوان غلط", "ok but change the address", "تمام ابعتلي رسالة لما يخرج",
  "اه مفيش", "تمام مفيش اوردر", "لا ده طلبي", "please cancel",
  "غير مهتم", "غير موافق", "غيرت رايي", "changed my mind",
  "constructor", "ok constructor?".slice(3), "__proto__", "toString valueOf"];

describe("a customer who wants no more messages", () => {
  it.each(STOP)("%s: is asking us to stop, and never cancels an order", (text) => {
    expect(asksToStop(text)).toBe(true);
    expect(parseConfirmationReply(text)).toBeNull();
    expect(flowWords.yesOrNo(text)).toBeNull();
  });
  it.each(CANCEL)("%s: still cancels", (text) => {
    expect(asksToStop(text)).toBe(false);
    expect(parseConfirmationReply(text)).toBe("cancelled");
  });
  it.each(PERSON)("%s: is left to a person", (text) => {
    expect(asksToStop(text)).toBe(false);
    expect(parseConfirmationReply(text)).toBeNull();
  });
  it("reads any message at once, however it repeats itself", () => {
    const started = performance.now();
    for (const words of [["stop", " any more", " x"], ["متبعتوش", " لي", " x"], ["", "please ", "stop x"], ["الغاء", " رسايل", " x"], ["", "ال", " "], ["", "رسا", ""]]) {
      for (const n of [10, 14, 5000]) { const text = words[0]! + words[1]!.repeat(n) + words[2]!; asksToStop(text); parseConfirmationReply(text); }
    }
    expect(performance.now() - started).toBeLessThan(200);
  });
  it("leaves the other answers as they were", () => {
    expect(parseConfirmationReply("تمام يا فندم")).toBe("confirmed");
    expect(parseConfirmationReply("غير العنوان")).toBe("changed");
    for (const yes of ["تمام ابعتوه", "ايوه تمام شكرا", "ان شاء الله تمام".split(" ").reverse().join(" "), "اه أكيد", "ok thanks", "yes please send it", "تمام مفيش مشكلة"]) expect([yes, parseConfirmationReply(yes)]).toEqual([yes, "confirmed"]);
    expect(asksToStop("تمام")).toBe(false);
    expect(asksToStop("")).toBe(false);
  });
});
