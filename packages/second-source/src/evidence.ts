import { parseCharge, type FactName, type FactValue } from "@opencampingdb/feedback";
import { pageShowsContact } from "@opencampingdb/apply/contact-checks";
import { decodeEntities, visibleText, withoutHidden, withoutTags } from "@opencampingdb/apply/pages";
import { factChoices, factWords, nationalDigits, pageConfirmsValue, pageTextOf, type PageText } from "@opencampingdb/apply/source-link";
import type { Answer } from "./types.js";

/**
 * What code, not the model, decides. Phones, emails, links, prices, operators
 * and addresses are compared here and never put to the model. For everything
 * else the model points to words, and `quoted` and `quoteSettles` check that
 * the words are on the page and are about that detail.
 */

/** A page that was read. */
export interface Page {
  url: string;
  html: string;
  /** What a visitor reads. */
  text: string;
  /** For the exact comparisons. */
  lower: PageText;
  /** What a visitor reads, with a line break for each tag, so numbers side by side stay apart. */
  parts: string;
  /** Every digit of `text`, those with only spacing or brackets between them together. */
  digits: string;
}

export function pageOf(url: string, html: string): Page {
  const text = visibleText(html);
  return { url, html, text, lower: { text: text.toLowerCase(), html: html.toLowerCase() }, parts: decodeEntities(withoutTags(withoutHidden(html), "\n")), digits: text.replace(/(\d)[\s().-]+(?=\d)/g, "$1") };
}

const EXACT: ReadonlySet<string> = new Set(["phone", "phone_2", "email", "website", "facebook", "instagram", "tiktok", "x", "charge", "charge_powered", "charge_conditional", "operator", "address", "brand"]);

/** Whether code alone compares this detail. */
export const comparedByCode = (fact: string) => EXACT.has(fact);

/** Words near a price that make it one for camping, and ones that make it for something else. */
const CAMPING_PRICE = /\b(camp(ing|er|ers|site|sites|ground)?|sites?|caravans?|tents?|motorhomes?|per night|nightly|a night|overnight|powered|unpowered)\b/;
const OTHER_PRICE = /\b(hire|rental|kayaks?|canoes?|bikes?|laundry|washing|dryer|firewood|ice|deposit|bond|key|wi-?fi|showers?|tours?|tickets?|entry|admission|day use|parking|breakfast|lunch|dinner|meals?|cabins?|villas?|units?|rooms?|extra|additional|child(ren)?|fine|penalt(y|ies)|late|cancellation|dump|week(ly|s)?|month(ly|s)?|fortnight|off|discount\w*|save|voucher\w*|gift|worth|million|billion|grant\w*|upgrade\w*|funding)\b/;

const UNPOWERED = /\b(unpowered|non[- ]powered)\b/;

/** Whether a page gives this price for camping: the amount, with camping words near it and none that make it for something else. */
function priceShown(value: string, powered: boolean, text: string): boolean {
  const charge = parseCharge(value);
  if (charge === null || charge.currency !== "AUD") return false;
  const amount = Number.isInteger(charge.amount) ? `${charge.amount}(?:\\.00)?` : charge.amount.toFixed(2).replace(".", "\\.");
  for (const m of text.matchAll(new RegExp(`\\$\\s?${amount}(?![\\d,]|\\.\\d)`, "g"))) {
    // The price's own words: back to the price or sentence before it, and on to the next.
    const before = text.slice(Math.max(0, m.index - 80), m.index).split(/[.;!?|]\s|\$\s?\d[\d.,]*/).at(-1)!;
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 60).split(/[.;!?|]\s|\$\s?\d/)[0]!;
    const near = `${before} ${after}`;
    if (!CAMPING_PRICE.test(near) || OTHER_PRICE.test(near)) continue;
    const saysPowered = /(?<!non[- ])\bpowered\b/.test(near);
    // Words for both kinds of site don't say which one the price is for.
    if (powered ? saysPowered && !UNPOWERED.test(near) : !saysPowered) return true;
  }
  return false;
}

/** The kind of a phone number as dialled in Australia, or null for text that is not one. */
function phoneClass(digits: string): "landline" | "mobile" | "national" | null {
  if (/^0[2378]\d{8}$/.test(digits)) return "landline";
  if (/^04\d{8}$/.test(digits)) return "mobile";
  if (/^(1[38]00\d{6}|13\d{4})$/.test(digits)) return "national";
  return null;
}

/** A number written the way Australian phones are. A 13 number is taken only as a link or in pairs, since six digits can be a date or a price. */
const PHONE =
  /(?<![\d$]|\d\.)(?:(?:\+61|\b61|\+61 ?\(0\))[ .-]?[23478](?:[ .-]?\d){8}|\(?0[2378]\)?[ .-]?\d{4}[ .-]?\d{4}|04\d\d[ .-]?\d{3}[ .-]?\d{3}|1[38]00[ .-]?\d{3}[ .-]?\d{3}|13 \d\d \d\d)(?![\d.]?\d)/g;

/** Every Australian phone number on the pages, but those labelled as a fax. */
export function phonesOn(pages: readonly Page[]): Set<string> {
  const out = new Set<string>();
  const faxes = new Set<string>();
  const add = (text: string, to = out) => {
    const digits = nationalDigits(text.replace(/\(0\)/, "").replace(/^61/, "+61"));
    if (phoneClass(digits)) to.add(digits);
  };
  for (const { html, parts } of pages) {
    for (const m of parts.matchAll(PHONE)) {
      const before = /\b(fax|facsimile|f)( (number|no|us))?\b[^a-z0-9]{0,8}$/i.test(parts.slice(Math.max(0, m.index - 30), m.index));
      const after = /^\s{0,3}\((fax|facsimile|f)\)/i.test(parts.slice(m.index + m[0].length, m.index + m[0].length + 15));
      add(m[0], before || after ? faxes : out);
    }
    for (const m of html.matchAll(/["']tel:([+\d\s().-]{6,24})["']/gi)) add(m[1]!);
  }
  // A fax number can also be a link to dial.
  for (const fax of faxes) out.delete(fax);
  return out;
}

/** Whether any page shows the number at all, even without its area code or labelled as something else. */
const showsDigits = (pages: readonly Page[], digits: string) => pages.some((p) => p.digits.includes(digits.slice(-8)));

/** A place's own site with this many numbers of a kind, or fewer, is taken to show its number. */
const OWN_NUMBERS = 2;

/** What `pages` say about a detail code compares, and the page that says it. `own` is true for the place's own website. */
export function compare(fact: FactName, value: FactValue, pages: readonly Page[], own: boolean): { answer: Answer; url?: string } {
  for (const page of pages) {
    const shown =
      fact === "charge" || fact === "charge_powered"
        ? typeof value === "string" && priceShown(value, fact === "charge_powered", page.lower.text)
        : fact === "phone" || fact === "phone_2"
          ? // A 13 number is short enough to be part of another, so it is matched whole.
            nationalDigits(String(value)).length >= 8 ? pageShowsContact(page.html, fact, String(value)) : pageConfirmsValue(fact, value, page.lower)
          : pageConfirmsValue(fact, value, page.lower);
    if (shown) return { answer: "confirmed", url: page.url };
  }
  if (own && fact === "phone") {
    const kind = phoneClass(nationalDigits(String(value)));
    const others = [...phonesOn(pages)].filter((d) => phoneClass(d) === kind);
    if (kind !== null && !showsDigits(pages, nationalDigits(String(value))) && others.length > 0 && others.length <= OWN_NUMBERS) {
      const page = pages.find((p) => [...phonesOn([p])].some((d) => others.includes(d)))!;
      return { answer: "contradicted", url: page.url };
    }
  }
  return { answer: "not_mentioned" };
}

const fold = (text: string) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** Longest passage taken as pointing to words, and the most of it that is kept. */
const MAX_QUOTE = 400;
export const KEPT_QUOTE = 200;

/** Most uses of one quote on a page that are looked at. */
const MAX_USES = 20;

/** Where `quote` is a passage of `text`, folded: the same words in the same order, starting and ending on whole words. */
function usesOf(quote: string, text: string): [number, number][] {
  const wanted = fold(quote);
  if (wanted.length < 3 || wanted.length > MAX_QUOTE || !/[a-z]/.test(wanted)) return [];
  const page = fold(text);
  const out: [number, number][] = [];
  for (let at = page.indexOf(wanted); at >= 0 && out.length < MAX_USES; at = page.indexOf(wanted, at + 1)) {
    const before = page[at - 1] ?? " ";
    const after = page[at + wanted.length] ?? " ";
    if (!(/[a-z0-9]/.test(before) && /[a-z0-9]/.test(wanted[0]!)) && !(/[a-z0-9]/.test(after) && /[a-z0-9]/.test(wanted.at(-1)!))) out.push([at, at + wanted.length]);
  }
  return out;
}

export const quoted = (quote: string, text: string) => usesOf(quote, text).length > 0;

/** The shortest passage of `text` that holds every quote, or null when it is longer than `most`. */
export function passageWith(quotes: readonly string[], text: string, most: number): string | null {
  const [first, ...rest] = quotes.map((q) => usesOf(q, text));
  let best: [number, number] | null = null;
  for (const use of first ?? []) {
    let [from, to] = use;
    for (const uses of rest) {
      let nearest: [number, number] | null = null;
      for (const [a, b] of uses) {
        const span: [number, number] = [Math.min(from, a), Math.max(to, b)];
        if (nearest === null || span[1] - span[0] < nearest[1] - nearest[0]) nearest = span;
      }
      if (nearest === null) return null;
      [from, to] = nearest;
    }
    if (best === null || to - from < best[1] - best[0]) best = [from, to];
  }
  return best !== null && best[1] - best[0] <= most ? text.replace(/\s+/g, " ").trim().slice(...best) : null;
}

const CLOUDED = /\b(closed|unavailable|never|must not|bring your own|byo|nearby|km away|kilomet(re|er)s away|minutes? away|in town|next door|formerly|removed|planned|proposed|coming soon|prohibited|dangerous|none|aren't|isn't|don't)\b|: ?no\b/;
const DAYS: Record<string, number> = { d: 1, w: 7 };

/** Whether a stay is written as `value`, in any unit: `7d` is 7 days, 7 nights or 1 week. */
function sameStay(value: string, text: string): boolean {
  const own = /^(\d+)([hdw])$/.exec(value);
  if (!own) return false;
  const hours = Number(own[1]) * (own[2] === "h" ? 1 : 24 * DAYS[own[2]!]!);
  return [...text.matchAll(/\b(\d+)[\s-]*(hours?|hrs?|days?|nights?|weeks?)\b/g)].some(([, n, u]) => Number(n) * (u![0] === "h" ? 1 : u![0] === "w" ? 168 : 24) === hours);
}

/**
 * The answer a quote that is on the page supports. Where the engine knows the
 * words for a detail (source-link.ts), the quote has to use them, and words
 * that say the opposite of the answer turn it down. A detail it has no words
 * for can be confirmed but never contradicted, since nothing here could tell a
 * wrong answer from a right one.
 */
export function quoteSettles(fact: FactName, value: FactValue, answer: Answer, quote: string): Answer {
  if (answer === "not_mentioned") return answer;
  const page = pageTextOf(fold(quote).replace(/</g, " "));
  const shows = (v: FactValue) => pageConfirmsValue(fact, v, page);
  if (fact === "max_stay") {
    const same = sameStay(String(value), page.text);
    if (answer === "confirmed") return same ? "confirmed" : "not_mentioned";
    return !same && /\b(stay|stays|max|maximum|limit|limited|up to)\b/.test(page.text) && /\b\d+[\s-]*(hours?|hrs?|days?|nights?|weeks?)\b/.test(page.text) ? "contradicted" : "not_mentioned";
  }
  const words = factWords(fact);
  if (words === null) return answer === "confirmed" && !CLOUDED.test(page.text) ? answer : "not_mentioned";
  if (!words.test(page.text)) return "not_mentioned";
  const others: FactValue[] = typeof value === "boolean" && factChoices(fact) === null ? [!value] : (factChoices(fact) ?? []).filter((c) => c !== String(value)).map(choiceValue);
  const showsOther = others.some(shows);
  if (answer === "confirmed") return showsOther || !shows(value) || CLOUDED.test(page.text) ? "not_mentioned" : "confirmed";
  return showsOther && !shows(value) ? "contradicted" : "not_mentioned";
}

const choiceValue = (choice: string): FactValue => (choice === "true" ? true : choice === "false" ? false : (choice as FactValue));

const STAY = /\b(camp|camps|camping|campers?|campgrounds?|campsites?|caravans?|caravanning|caravanners|overnight|motorhomes?|rvs?|tents?|swags?|powered sites?|cabins?|accommodation|glamping|bunkhouse)\b/;
const DUMP = /\b(dump[- ]?(point|station|ezy)s?|sullage|black ?water|waste (water )?(disposal|dump)|chemical toilet)\b/i;
const WATER = /\b(drinking|potable|fresh|town)[- ]water\b|\bwater (point|refill|fill|tap|station|bubbler)s?\b/i;
const REFUSED =
  /\b(no|not|never|without|prohibited|banned|closed|forbidden|illegal|ceased|ends|ended|former(ly)?|unavailable|removed|decommissioned|fines?|fined|penalt(y|ies)|offence|until|planned|proposed|isn't|aren't|can't|cannot|don't|mustn't|won't|isnt|arent|cant|dont)\b/;

/** What a page has to say a traveller can do at a place of this kind, or null for a kind no page confirms. */
export function serviceOf(kind: string, group: string): { words: string; said: (quote: string) => boolean } | null {
  const said = (pattern: RegExp) => (quote: string) => {
    const words = fold(quote);
    return pattern.test(words) && !REFUSED.test(words.replace(/\bno (bookings?|fees?|charge|cost)\b/g, ""));
  };
  if (group === "overnight") return { words: "camp or stay overnight", said: said(STAY) };
  if (kind === "dump_point") return { words: "empty a toilet or waste water tank at a dump point", said: said(DUMP) };
  if (kind === "drinking_water_point") return { words: "fill up with drinking water", said: said(WATER) };
  return null;
}
