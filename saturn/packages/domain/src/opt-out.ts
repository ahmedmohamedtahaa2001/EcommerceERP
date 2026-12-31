/** What customers write back, and whether they ask us to stop writing. Pure. */

/**
 * Normalizes how Egyptian customers type: Arabic letter variants (أ/إ/آ→ا,
 * ة→ه, ى→ي), diacritics and tatweel removed, Arabic-Indic digits to 0-9,
 * lowercase, collapsed spaces.
 */
export function normalizeReply(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .toLowerCase()
    .replace(/[!.,،؟?]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const set = (words: string) => new Set(words.split(/\s+/).filter(Boolean));

/** Messages and offers, or a subscription to them. */
const NEWS = set(`رسايل رسائل رسايلكم رسائلكم اشتراك اشتراكي اعلانات اعلاناتكم عروض عروضكم
  message messages msg msgs text texts promotion promotions promo promos offer offers ads subscription`);
/** Words that may stand between "stop" and what is to stop. */
const LINK = set(`ارسال استقبال بعت تبعتوا تبعتولي اي كل في
  sending receiving getting to receive get send me any more your my the these this all of from`);
/** Words that change nothing. */
const POLITE = set(`من فضلك لو سمحت سمحتم سمحتوا رجاء ارجوكم يا جماعه شكرا تاني خالص بقي لي ليا علي عليا منكم عندكم دي كلها نهائي نهائيا مره اخري انا و ولا
  please pls plz now anymore any more again thanks thank you me to from at all it i want would like your these the`);
const SENDS = set("متبعتوش ماتبعتوش متبعتوليش ماتبعتوليش متبعتليش ماتبعتليش متبعتش ماتبعتش ترسل ترسلوا ترسلوا ترسلولي تراسلوني تراسلني");
const WRITES_ME = set("text message spam contact");
const AGAIN = set("تاني اخري again anymore");

/** Two or three words that mean one thing, written as one. */
const JOINED = new Map(Object.entries({
  "opt out": "unsubscribe", "opt-out": "unsubscribe", optout: "unsubscribe", unsub: "unsubscribe", "ستوب": "stop",
  "do not": "dont", "don't": "dont", "no more": "nomore",
  "مش عايز": "notwant", "مش عاوز": "notwant", "مش عايزه": "notwant", "مش عاوزه": "notwant", "مش عايزين": "notwant", "مش عاوزين": "notwant",
  "مش محتاج": "notwant", "مش محتاجه": "notwant", "لا اريد": "notwant", "لا ارغب": "notwant",
}));
const HALT = set("الغاء الغي الغوا الغيلي وقف وقفوا اوقف اوقفوا ايقاف بلاش كفايه بطلوا بطل notwant nomore cancel");
const STOPS = new Set([...HALT, "dont", "stop", "unsubscribe"]);
/** Nobody unsubscribes in more words than this; a longer text is read by a person. */
const MOST_CHARACTERS = 120;

const bare = (word: string) => (word.startsWith("ال") ? word.slice(2) : word);
const isNews = (word: string | undefined) => word !== undefined && (NEWS.has(word) || NEWS.has(bare(word)));

function wordsOf(normalized: string): string[] {
  const out: string[] = [];
  const words = normalized.replace(/’/g, "'").split(" ");
  for (let i = 0; i < words.length; i++) {
    const pair = JOINED.get(`${words[i]} ${words[i + 1]}`);
    if (pair) { out.push(pair); i++; } else out.push(JOINED.get(words[i]!) ?? words[i]!);
  }
  return out;
}

/** Whether normalized words are about our messages, or about sending, so "no" in them is not a clear "no" to an order. */
export function aboutMessages(normalized: string): boolean {
  return wordsOf(normalized).some((w) => isNews(w) || w === "unsubscribe" || w === "nomore" || SENDS.has(w)
    || /رسال|ترسل|تراسل|تبعت|ارسال/.test(w) || /^(send|sending|messaging|texting|contact|contacting|writing)$/.test(w));
}

/**
 * "Unsubscribe", "الغاء الاشتراك", "مش عايز رسايل": no more offers to this
 * number. Only a short message that says nothing else counts, every word of
 * it: "cancel it, I found better offers" is about the order, "لسه متبعتوش" is
 * a complaint, "don't stop" is the opposite. What is not clear is left for a
 * person. Read word by word, so no message can take long to read.
 */
export function asksToStop(text: string): boolean {
  if (text.length > MOST_CHARACTERS) return false;
  const words = wordsOf(normalizeReply(text));
  // "No, stop messaging me."
  if (words.length > 1 && (words[0] === "no" || (words[0] === "لا" && !words[1]!.startsWith("ترسل") && !words[1]!.startsWith("تراسل")))) words.shift();
  const asks = words.filter((w) => STOPS.has(w) || SENDS.has(w));
  // Two of them can cancel each other out: "don't stop", "مش عايز الغي الاشتراك".
  if (asks.length !== 1) return false;
  const [ask] = asks as [string];
  const at = words.indexOf(ask);
  const before = words.slice(0, at);
  const after = words.slice(at + 1);
  const known = (w: string) => POLITE.has(w) || isNews(w);
  const again = after.some((w) => AGAIN.has(w) || isNews(w));

  if (SENDS.has(ask)) {
    // "لا ترسلوا" needs its "لا"; on their own these words say what did or didn't come.
    const forbids = ask.startsWith("تر") ? before.at(-1) === "لا" : true;
    const clear = ask.startsWith("تراسل") || again;
    return forbids && clear && before.every((w) => POLITE.has(w) || w === "لا") && after.every((w) => known(w) || LINK.has(w));
  }
  if (!before.every((w) => POLITE.has(w))) return false;
  if (ask === "unsubscribe") return after.every(known);
  if (ask === "stop") return after.every((w) => known(w) || LINK.has(w) || /^(texting|messaging|spamming|contacting)$/.test(w));
  if (ask === "dont" && (WRITES_ME.has(after[0]!) || (after[0] === "write" && after[1] === "to")) && after.includes("me")) {
    return after.slice(1).every((w) => POLITE.has(w));
  }
  // The others only with what is to stop, close by: "cancel your messages".
  const news = after.findIndex((w) => isNews(w));
  return news >= 0 && after.slice(0, news).every((w) => LINK.has(w) || (ask === "dont" && w === "want")) && after.slice(news).every(known);
}
