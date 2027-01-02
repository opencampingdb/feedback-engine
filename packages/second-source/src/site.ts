import { websiteHost } from "@opencampingdb/feedback";
import { decodeEntities, fetchPage, linksOn, PageProblem, publicUrl, SITE_INSTRUCTIONS, timeLimit, unreadSite, withoutTags, type Fetch } from "@opencampingdb/apply/pages";
import { pageOf, type Page } from "./evidence.js";

/** Reading a website the way a person would: its page on record, and a few pages it links to. */

/** Pages read besides the first. */
export const MORE_PAGES = 3;
const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 10_000;
const USER_AGENT = "OpenCampingDB/1.0 (+https://github.com/opencampingdb; second source check)";

/** What a link's address or words say it leads to, most useful first. */
const TOPICS = [/contact|find[ -]us|location|direction/i, /facilit|amenit|features|about/i, /rate|tariff|price|pricing|fees|cost/i, /camp|caravan|sites|stay|accommodation|pet|dog/i];

/** Links on a page to pages of the same site, one a topic first, then the rest, at most MORE_PAGES. */
function linksFrom(html: string, page: URL): URL[] {
  const byTopic: Map<string, URL>[] = TOPICS.map(() => new Map());
  for (const { href, words } of linksOn(html)) {
    const url = publicUrl(decodeEntities(href), page);
    if (!url || websiteHost(url) !== websiteHost(page) || /\.(pdf|jpe?g|png|gif|webp|zip|docx?)$/i.test(url.pathname)) continue;
    url.hash = "";
    if (url.href === page.href) continue;
    const topic = TOPICS.findIndex((t) => t.test(`${url.pathname} ${withoutTags(words)}`));
    if (topic >= 0) byTopic[topic]!.set(url.href, url);
  }
  const out = new Map<string, URL>();
  for (let round = 0; round < MORE_PAGES && out.size < MORE_PAGES; round++) {
    for (const links of byTopic) {
      const next = [...links.values()].find((l) => !out.has(l.href));
      if (next && out.size < MORE_PAGES) out.set(next.href, next);
    }
  }
  return [...out.values()];
}

/** One page. A page that speaks to a reviewer or a model is not evidence, so it counts as one that can't be read. */
async function readPage(fetch: Fetch, url: URL, signal: AbortSignal): Promise<Page> {
  const html = await fetchPage(fetch, url, { signal, userAgent: USER_AGENT, maxBytes: MAX_BYTES, pagesOnly: true });
  const page = pageOf(url.href, html);
  if (SITE_INSTRUCTIONS.test(page.text)) throw new PageProblem("its text speaks to a reviewer or an AI, so it is not used");
  return page;
}

const why = (error: unknown) => (error instanceof PageProblem ? error.message : error instanceof Error && error.name === "TimeoutError" ? "it did not answer in time" : "it could not be read");

/**
 * The page at `address` and, with `more`, up to MORE_PAGES it links to. No
 * pages, with the reason, when the first can't be read. If any page speaks to
 * a reviewer or an AI, none of the site is used. Never throws.
 */
export async function readSite(fetch: Fetch, address: unknown, more: boolean): Promise<{ pages: Page[]; problem?: string }> {
  const home = typeof address === "string" ? publicUrl(address.replace(/^http:/i, "https:")) : null;
  if (!home) return { pages: [], problem: "it is not a public web address" };
  if (unreadSite(home)) return { pages: [], problem: "it is a listing site that is not read automatically" };
  try {
    const first = await timeLimit(TIMEOUT_MS, (signal) => readPage(fetch, home, signal));
    const pages = [first];
    for (const link of more ? linksFrom(first.html, home) : []) {
      try {
        pages.push(await timeLimit(TIMEOUT_MS, (signal) => readPage(fetch, link, signal)));
      } catch (error) {
        if (error instanceof PageProblem && /speaks to a reviewer/.test(error.message)) throw error;
        // One page that can't be opened is no answer; the others still count.
      }
    }
    return { pages };
  } catch (error) {
    return { pages: [], problem: why(error) };
  }
}
