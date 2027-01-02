import { newPlaceStanding, websiteHost, type AddressState, type FactName, type FactValue, type StoredFeedback } from "@opencampingdb/feedback";
import { contactChecker } from "@opencampingdb/apply/contact-checks";
import { sourceOf } from "@opencampingdb/apply/decide";
import { listingSite, publicUrl, type Fetch } from "@opencampingdb/apply/pages";
import type { Place } from "@opencampingdb/apply/types";
import { samePhone, type Area, type Surroundings } from "./area.js";
import type { DueDetail, DuePlace } from "./due.js";
import { compare, comparedByCode, KEPT_QUOTE, passageWith, quoted, quoteSettles, serviceOf, type Page } from "./evidence.js";
import { ModelUnavailable, OverBudget, PAGE_CHARS, type Model, type Pointed } from "./model.js";
import { namesPlace, otherTown, townNamed } from "./names.js";
import { readSite } from "./site.js";
import type { Answer, CheckRecord, DetailAnswer, DetailKind, PlaceAnswer, SourceKind, Would } from "./types.js";

/**
 * One check of one place: Overture Maps, then the place's own website, then an
 * official page when those leave something open. Of a listing site, only the
 * place's page on record is read. It only says what it found and what the rules would do with it. Nothing here
 * changes a place.
 */

/** What the rules would do with a detail. A listing's no only ever sends it to a person. */
export function wouldDo(kind: DetailKind, answer: Answer, source?: SourceKind): Would {
  if (kind === "owner") return "person";
  if (answer === "confirmed") return "live";
  if (answer === "contradicted") return kind === "blank" && source !== "listing" ? "take_down" : "hold_for_person";
  return kind === "change" ? "wait_for_second" : "live";
}

/** Travellers near the place, other than its adder, who found it there, each source once. */
export function nearbyTravellers(added: StoredFeedback, history: readonly StoredFeedback[], place: string): number {
  const against = new Set(history.filter((h) => h.type === "check" && h.place === place && !h.check.still_there).map(sourceOf));
  return new Set(
    history
      .filter((h) => h.type === "check" && h.place === place && h.check.still_there && h.check.nearby === true && h.device !== added.device && sourceOf(h) !== sourceOf(added))
      .map(sourceOf)
      .filter((s) => !against.has(s)),
  ).size;
}

/**
 * Whether the place would be confirmed: by an official page alone, or by two
 * confirmations of which every public match together makes one. The counting
 * is the shared rule's (`newPlaceStanding`), given one more nearby check for
 * the public match, so reports against the place still count.
 */
export function wouldConfirm(place: Place, added: StoredFeedback, history: readonly StoredFeedback[], official: boolean, publicMatch: boolean, now: string): boolean {
  if (place.standing === "confirmed") return true;
  const about = history.filter((h) => h.place === place.id);
  const checks = about.flatMap((h) => (h.type === "check" ? [{ device: h.device, source: sourceOf(h), stillThere: h.check.still_there, nearby: h.check.nearby === true, day: h.received }] : []));
  const reports = about.flatMap((h) =>
    h.type === "report" && h.report.kind === "remove" ? [{ device: h.device, source: sourceOf(h), reason: h.report.reason as never, day: h.received }] : [],
  );
  const extra = official ? 2 : publicMatch ? 1 : 0;
  // A "source" that no submission can have: every real one is a hash.
  for (let i = 0; i < extra; i++) checks.push({ device: `public match ${i}`, source: `public match ${i}`, stillThere: true, nearby: true, day: added.received });
  return (
    newPlaceStanding({
      added: added.received,
      contributor: { device: added.device, source: sourceOf(added), blocked: false, firstPlace: false },
      checks,
      reports,
      withdrawnAt: null,
      duplicateOf: null,
      moderator: null,
      now,
    }) === "confirmed"
  );
}

export interface CheckDeps {
  /** Fetches other people's pages: only public https addresses. */
  fetch: Fetch;
  model: Model;
  surroundings: Surroundings;
  history: readonly StoredFeedback[];
  now: () => number;
}

const STATE_DOMAINS: Record<AddressState, string> = {
  NSW: "nsw.gov.au", VIC: "vic.gov.au", QLD: "qld.gov.au", SA: "sa.gov.au", WA: "wa.gov.au", TAS: "tas.gov.au", NT: "nt.gov.au", ACT: "act.gov.au",
};
/** National bodies that run places to stay. */
const NATIONAL_DOMAINS = ["parksaustralia.gov.au"];
/** Official pages read in one check. */
const OFFICIAL_PAGES = 2;

const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** The longest passage, in characters, taken as one place's entry on an official page. */
const ENTRY_CHARS = 1200;

/** Whether a page is on a government host, and not one of a state the place isn't in. */
function officialHost(url: string, states: ReadonlySet<AddressState>): boolean {
  const host = publicUrl(url)?.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === undefined || !under(host, "gov.au")) return false;
  return !(Object.entries(STATE_DOMAINS) as [AddressState, string][]).some(([state, domain]) => under(host, domain) && !states.has(state));
}

/** A value in words for the model. */
const inWords = (value: FactValue) => (value === true ? "yes" : value === false ? "no" : typeof value === "string" ? value : JSON.stringify(value));

/** Words a page is found by, not the place's own name in quotes, since a council may spell it another way. */
const searchFor = (place: Place, area: Area) => [place.name, area.towns[0], [...area.states].join(" or "), "camping"].filter(Boolean).join(", ");

interface Settled {
  answer: Answer;
  source: SourceKind;
  url?: string;
  quote?: string;
}

/** Runs one check. Throws ModelUnavailable when the model can't be asked, so the place is checked again later. */
export async function checkPlace(due: DuePlace, deps: CheckDeps): Promise<CheckRecord> {
  const { place } = due;
  const { model, fetch } = deps;
  const problems: string[] = [];
  const area = deps.surroundings.area(place);
  const service = serviceOf(place.kind, place.group);
  const settled = new Map<string, Settled>();
  const publicMatch: PlaceAnswer["public_match"] = [];
  let official: PlaceAnswer["official"] = null;
  const added = due.added === undefined ? undefined : deps.history.find((h) => h.id === due.added);
  const site = (place.facts as { website?: unknown }).website;
  const open = () => due.details.filter((d) => !settled.has(d.fact));

  /** Everything `pages` settle: compared by code first, and the rest pointed to by the model and checked by code. */
  const study = async (pages: Page[], source: "website" | "listing" | "official"): Promise<{ page: Page; town: string | null; service: boolean; together: boolean; quotes: string[] } | null> => {
    // A page counts only when it names the place. A council's page, or a chain's, may be about somewhere else.
    if (place.name === null || !pages.some((p) => namesPlace(p.text, place.name!, area.towns))) {
      problems.push(`${source === "official" ? "the official page" : "the website"} does not name the place`);
      return null;
    }
    const usable = pages.filter((p) => namesPlace(p.text, place.name!, area.towns));
    const asked = open().filter((d) => !comparedByCode(d.fact));
    const shown = usable.map((p) => ({ url: p.url, text: p.text.slice(0, PAGE_CHARS) }));
    let pointed: Pointed | null = null;
    if (asked.length > 0 || due.added !== undefined || (source !== "official" && fromTraveller)) {
      pointed = await model.read(
        { name: place.name, service: service?.words ?? "visit it", towns: area.towns.slice(0, 5) },
        asked.map((d) => ({ fact: d.fact, value: inWords(d.value) })),
        shown,
      );
      if (pointed === null) problems.push("the model gave no answer that could be read");
    }

    let named: { page: Page; town: string | null; service: boolean; together: boolean; quotes: string[] } | null = null;
    const at = pointed?.place ? pointed.place.page - 1 : -1;
    const page = usable[at];
    if (pointed?.place && page) {
      const { name_quote, service_quote, town_quote } = pointed.place;
      const text = shown[at]!.text;
      if (quoted(name_quote, text) && namesPlace(name_quote, place.name, area.towns)) {
        const located = quoted(town_quote, text) && otherTown(town_quote, place.name, area.elsewhere) === null;
        const town = located ? townNamed(town_quote, place.name, area.towns, area.states) : null;
        const can = service !== null && quoted(service_quote, text) && service.said(service_quote);
        // On a page about several places, the words have to be about this one: close together, with no other town between.
        const passage = can && town ? passageWith([name_quote, service_quote, town_quote], text, ENTRY_CHARS) : null;
        const together = passage !== null && otherTown(passage, place.name, area.elsewhere) === null;
        named = { page, town, together, service: can, quotes: [name_quote, ...(can ? [service_quote] : []), ...(town ? [town_quote] : [])].map((q) => q.slice(0, KEPT_QUOTE)) };
      }
    }

    // A site a traveller gave is evidence for the other details only once it is shown to be this place's.
    if (source !== "official" && fromTraveller && !(named?.town && (await oldEnough()))) return named;
    for (const d of open()) {
      if (comparedByCode(d.fact)) {
        // The website itself is confirmed by being this place's own, or by an official page that links to it.
        if (d.fact === "website" && source !== "official") {
          if (named?.town) settled.set(d.fact, { answer: "confirmed", source, url: named.page.url });
          continue;
        }
        const found = compare(d.fact, d.value, usable, source === "website" && !onGovernment);
        if (found.answer !== "not_mentioned") settled.set(d.fact, { answer: found.answer, source, url: found.url! });
        continue;
      }
      const answer = pointed?.details.find((x) => x.fact === d.fact);
      const from = answer ? shown[answer.page - 1] : undefined;
      if (!answer || !from || (answer.answer !== "confirmed" && answer.answer !== "contradicted") || !quoted(answer.quote, from.text)) continue;
      // A listing's words are not kept, only that they are there.
      const checked = quoteSettles(d.fact as FactName, d.value, answer.answer, answer.quote);
      if (checked !== "not_mentioned") settled.set(d.fact, { answer: checked, source, url: from.url, ...(source === "listing" ? {} : { quote: answer.quote.slice(0, KEPT_QUOTE) }) });
    }
    return named;
  };

  const fromTraveller = place.fact_sources.website === "feedback";
  // A government page on record often shows the department's phone, so it never contradicts the place's.
  const onGovernment = typeof site === "string" && officialHost(site, area.states);
  let age: Promise<boolean> | undefined;
  /** Whether the website's domain passes the contact checks' 90 day test. */
  const oldEnough = () =>
    (age ??= contactChecker({ fetch, now: deps.now })
      .check("website", site as FactValue, place)
      .then((outcomes) => {
        const failed = outcomes.find((o) => !o.passed);
        if (failed) problems.push(failed.detail);
        return failed === undefined;
      }));

  try {
    // 1. Overture Maps.
    const overture = deps.surroundings.onOverture(place);
    if (overture.shown) publicMatch.push({ source: "overture" });
    for (const d of due.details) if ((d.fact === "phone" || d.fact === "phone_2") && samePhone(overture.phone, d.value)) settled.set(d.fact, { answer: "confirmed", source: "overture" });

    // 2. The place's own website.
    const undecided = () => open().length > 0 || (added !== undefined && official === null && place.standing !== "confirmed");
    if (site !== undefined && undecided()) {
      // A listing site's other pages are about other places.
      const home = typeof site === "string" ? publicUrl(site) : null;
      const source = home && listingSite(home) ? "listing" : "website";
      const { pages, problem } = await readSite(fetch, site, source === "website");
      if (problem !== undefined) problems.push(`the website: ${problem}`);
      if (pages.length > 0) {
        const named = await study(pages, source);
        if (named?.town && (await oldEnough())) publicMatch.push({ source, url: named.page.url });
        if (named?.together && onGovernment) official = { url: named.page.url, quotes: named.quotes };
      }
    }

    // 3. An official page, found by a web search.
    const settledPlace = () => added === undefined || official !== null || place.standing === "confirmed" || service === null;
    if (place.name !== null && area.states.size > 0 && (open().length > 0 || !settledPlace())) {
      const domains = [...[...area.states].map((s) => STATE_DOMAINS[s]), ...NATIONAL_DOMAINS];
      const results = (await model.search(searchFor(place, area), domains))
        .filter((r) => officialHost(r.url, area.states) && websiteHost(publicUrl(r.url)!) !== "")
        // A result whose title names the place is read before one that may only mention it.
        .sort((a, b) => Number(namesPlace(b.title, place.name!, area.towns)) - Number(namesPlace(a.title, place.name!, area.towns)));
      if (results.length === 0) problems.push("no official page was found");
      for (const result of results.slice(0, OFFICIAL_PAGES)) {
        if (open().length === 0 && settledPlace()) break;
        const { pages, problem } = await readSite(fetch, result.url, false);
        if (problem !== undefined) problems.push(`an official page: ${problem}`);
        if (pages.length === 0) continue;
        const named = await study(pages, "official");
        if (official === null && named?.together) official = { url: named.page.url, quotes: named.quotes };
      }
    }
  } catch (error) {
    if (!(error instanceof OverBudget)) throw error;
    problems.push("stopped at the limit on what one check may cost");
  }

  const at = new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const details = due.details.map((d): DetailAnswer => {
    const s = settled.get(d.fact);
    const answer = s?.answer ?? "not_mentioned";
    return {
      feedback: d.feedback,
      fact: d.fact,
      kind: d.kind,
      answer,
      would: wouldDo(d.kind, answer, s?.source),
      ...(s ? { source: s.source } : {}),
      ...(s?.url !== undefined ? { url: s.url } : {}),
      ...(s?.quote !== undefined ? { quote: s.quote } : {}),
    };
  });
  const answer: PlaceAnswer | undefined = added && {
    feedback: added.id,
    official,
    public_match: publicMatch,
    travellers: nearbyTravellers(added, deps.history, place.id),
    would: wouldConfirm(place, added, deps.history, official !== null, publicMatch.length > 0, at) ? "confirm" : "wait",
  };
  return { at, feedback: due.feedback, ...(answer ? { place: answer } : {}), details, problems: [...new Set(problems)], cost_usd: Math.round(model.cost / 1000) / 1e6 };
}

export { ModelUnavailable, type DueDetail };
