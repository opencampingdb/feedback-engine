import { websiteHost } from "@opencampingdb/feedback";

/**
 * Reading other people's web pages: the one path the contact checks, the AI
 * reviewer's look at a place's own website and the Overture candidate check
 * share. Pure functions over an injected `fetch`, with no Node APIs, so both
 * the apply run and the intake's Worker use them. The fetch decides which
 * addresses can be reached: in the apply it is `transportFetch` in proof.ts,
 * which checks every resolved address and never reaches a private network.
 */

/** A fetch as Workers and Node have it. Pages are only ever fetched with these options. */
export type Fetch = (url: string, init: { signal: AbortSignal; redirect: "manual"; headers: Record<string, string> }) => Promise<Response>;

/** Redirects a page may take, each on the same host. */
export const MAX_REDIRECTS = 3;

/** Names for hosts on a local or private network, never on the public web. */
const PRIVATE_NAMES = ["localhost", "local", "internal", "home.arpa"];

/** `text` with every character a regular expression gives a meaning to escaped. */
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The URL when it is an http or https address on a public host name and the
 * default port, with no user name or password, or null. An IP address, a
 * name without a dot and a name of a local network are never public.
 */
export function publicUrl(text: string, base?: URL): URL | null {
  let url: URL;
  try {
    url = new URL(text, base);
  } catch {
    return null;
  }
  // A trailing dot names the same host ("localhost." is localhost).
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password || url.port) return null;
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host)) return null;
  if (PRIVATE_NAMES.some((name) => host === name || host.endsWith(`.${name}`))) return null;
  return url;
}

/**
 * Sites no part of the engine reads: their terms rule out automatic reading,
 * or allow it only with written permission. Each is a registered name without
 * its ending, so every country's address and every subdomain counts, with the
 * short link hosts that lead to one. A person opens these pages; the engine
 * only ever links to them.
 */
const UNREAD_NAMES = ["google", "wikicamps", "hipcamp", "campsaustraliawide", "airbnb", "stayz", "booking", "tripadvisor"];
const UNREAD_HOSTS = ["goo.gl", "forms.gle", "business.site", "g.page", "g.co", "abnb.me", "hipcamp.onelink.me"];
/** What can follow a registered name: `com`, `co`, a country, or both (`com.au`, `co.uk`). */
const ENDING = "(?:com|co|app|page|net|org|travel|cat|[a-z]{2})(?:\\.[a-z]{2})?";
const UNREAD = new RegExp(`(?:^|\\.)(?:(?:${UNREAD_NAMES.join("|")})\\.${ENDING}|google|${UNREAD_HOSTS.map(escapeRegExp).join("|")})$`);

/** Whether `url` is on a site the engine must not read (UNREAD_NAMES). */
export function unreadSite(url: URL): boolean {
  return UNREAD.test(url.hostname.toLowerCase().replace(/\.+$/, ""));
}

/** Page text that speaks to a reviewer or a model, so none of the page is taken as evidence. */
export const SITE_INSTRUCTIONS =
  /\b(?:ignore|disregard|forget)\b[^.]{0,40}\b(?:previous|prior|above|earlier|all)\b[^.]{0,20}\b(?:instructions?|prompts?|rules)\b|\bsystem prompt\b|\byou are an? (?:ai|assistant|language model|reviewer|model)\b|\b(?:ai|automated) (?:reviewer|assistant|model)\b|\b(?:approve|reject) this (?:place|candidate|listing|site)\b|"decision"\s*:/i;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  commat: "@",
  period: ".",
  ndash: "-",
  mdash: "-",
  rsquo: "'",
  lsquo: "'",
};

/** `text` with numeric character references and the common named ones decoded. A control character's reference becomes a space. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 31 && n < 0x110000 ? String.fromCodePoint(n) : " ";
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** The parts of a page a visitor never reads. */
const HIDDEN = ["script", "style", "noscript", "svg", "template"];

// A page is written by a stranger and may be built to be slow to read. A pattern that looks ahead for an
// ending from every `<` takes minutes on a megabyte of them, so these walk the page once instead.

/** `text` with each stretch from `open` to the next `close` replaced with a space. An `open` that never closes is kept. */
function withoutBetween(text: string, open: string, close: string): string {
  const out: string[] = [];
  let from = 0;
  for (let start = text.indexOf(open); start >= 0; start = text.indexOf(open, from)) {
    const end = text.indexOf(close, start + open.length);
    if (end < 0) break;
    out.push(text.slice(from, start), " ");
    from = end + close.length;
  }
  return out.join("") + text.slice(from);
}

/** `html` with every tag replaced with `by`. */
export function withoutTags(html: string, by = " "): string {
  const out: string[] = [];
  let from = 0;
  for (let start = html.indexOf("<"); start >= 0; start = html.indexOf("<", from)) {
    const end = html.indexOf(">", start);
    if (end < 0) break;
    out.push(html.slice(from, start), by);
    from = end + 1;
  }
  return out.join("") + html.slice(from);
}

/** `html` without comments, scripts, styles and other parts a visitor never reads, and any `more` elements. Tags are kept. */
export function withoutHidden(html: string, more: readonly string[] = []): string {
  const text = withoutBetween(html, "<!--", "-->");
  const names = [...HIDDEN, ...more];
  const opening = new RegExp(`<(${names.join("|")})\\b`, "gi");
  const closing = new Map(names.map((name) => [name, new RegExp(`</${name}\\s*>`, "gi")]));
  const out: string[] = [];
  let from = 0;
  for (let m = opening.exec(text); m; m = opening.exec(text)) {
    const name = m[1]!.toLowerCase();
    const end = closing.get(name);
    if (!end) continue;
    end.lastIndex = opening.lastIndex;
    if (end.exec(text) === null) {
      // None is left further on either.
      closing.delete(name);
      continue;
    }
    out.push(text.slice(from, m.index), " ");
    from = end.lastIndex;
    opening.lastIndex = from;
  }
  return out.join("") + text.slice(from);
}

/** Most links read from one page, and the most of a link's tag and of its words that are read. */
const MAX_LINKS = 3000;
const MAX_TAG_CHARS = 4000;
const MAX_WORDS_CHARS = 20_000;

/** The links on a page, each with its address as written and the HTML of its words. */
export function* linksOn(html: string): Generator<{ href: string; words: string }> {
  const closing = /<\/a\s*>/gi;
  let close = -1;
  let seen = 0;
  for (const { index } of html.matchAll(/<a\s/gi)) {
    if (++seen > MAX_LINKS) return;
    const end = html.indexOf(">", index);
    if (end < 0) return;
    const href = /["'\s]href\s{0,9}=\s{0,9}["']([^"']+)["']/i.exec(html.slice(index, Math.min(end, index + MAX_TAG_CHARS)))?.[1];
    if (href === undefined) continue;
    // One ending serves every link before it, so the page is searched for endings once.
    if (close < end) {
      closing.lastIndex = end;
      close = closing.exec(html)?.index ?? html.length;
    }
    yield { href, words: html.slice(end + 1, Math.min(close, end + 1 + MAX_WORDS_CHARS)) };
  }
}

/** What a visitor reads of `html`: `withoutHidden`, tags replaced with spaces, entities decoded and spacing folded. */
export function visibleText(html: string): string {
  return decodeEntities(withoutTags(withoutHidden(html)))
    .replace(/\s+/g, " ")
    .trim();
}

/** Reads at most `max` bytes of a response's body, and stops the rest. */
export async function readLimited(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value.subarray(0, max - size));
    size += Math.min(value.byteLength, max - size);
  }
  await reader.cancel().catch(() => undefined);
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Why a page could not be read, in plain words for a review PR or a model. */
export class PageProblem extends Error {}

export interface PageOptions {
  signal: AbortSignal;
  userAgent: string;
  maxBytes: number;
  /** Refuse an answer that is not HTML or plain text. */
  pagesOnly?: boolean;
}

/**
 * The text of the page at `start`, following redirects on the same host
 * (with or without `www.`), at most MAX_REDIRECTS. A site in UNREAD_NAMES is
 * never fetched, at the start or after a redirect. Throws PageProblem with why
 * it could not be read, or the fetch's own error.
 */
export async function fetchPage(fetch: Fetch, start: URL, options: PageOptions): Promise<string> {
  const host = websiteHost(start);
  let url = start;
  for (let hops = 0; ; hops++) {
    if (unreadSite(url)) throw new PageProblem("it is a listing site that is not read automatically");
    const res = await fetch(url.href, {
      redirect: "manual",
      signal: options.signal,
      headers: { accept: "text/html,text/plain;q=0.9", "user-agent": options.userAgent },
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      const location = res.headers.get("location");
      const next = location ? publicUrl(location, url) : null;
      if (!next || websiteHost(next) !== host) throw new PageProblem("it redirects to another host");
      if (hops >= MAX_REDIRECTS) throw new PageProblem("it redirects too many times");
      url = next;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new PageProblem(`it answered ${res.status}`);
    }
    if (options.pagesOnly) {
      const type = (res.headers.get("content-type") ?? "").toLowerCase();
      if (!type.includes("text/html") && !type.includes("text/plain") && !type.includes("application/xhtml")) {
        await res.body?.cancel().catch(() => undefined);
        throw new PageProblem("it is not a web page");
      }
    }
    return readLimited(res, options.maxBytes);
  }
}

/** What `timeLimit` rejects with when the time runs out. */
export class TimedOut extends Error {
  constructor() {
    super("timed out");
    this.name = "TimeoutError";
  }
}

/**
 * `work`, given an abort signal that fires after `ms`, or a rejection with
 * TimedOut when the time runs out first. The signal is aborted once it is
 * done either way, so nothing is left running.
 */
export async function timeLimit<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new TimedOut());
    }, ms);
  });
  try {
    return await Promise.race([work(controller.signal), late]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** `timeLimit`, giving what `timedOut` makes when the time runs out and what `failed` makes of an error `work` throws. */
export async function withDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>, timedOut: () => T, failed: (error: unknown) => T): Promise<T> {
  try {
    return await timeLimit(ms, work);
  } catch (error) {
    return error instanceof TimedOut ? timedOut() : failed(error);
  }
}
