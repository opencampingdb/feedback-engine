import type { StoredFeedback } from "@opencampingdb/feedback";
import { sameValue } from "@opencampingdb/apply/decide";
import { independentOf } from "@opencampingdb/apply/trust";
import type { Place } from "@opencampingdb/apply/types";
import type { Area } from "./area.js";
import { nearbyTravellers, wouldConfirm } from "./check.js";
import { valueSent } from "./due.js";
import type { DetailAnswer, ListingAnswer, PlaceRecord } from "./types.js";

/**
 * The checks a person can settle by opening a listing: places one
 * confirmation short, and changed details no source backed up. The engine
 * makes the links and never opens them.
 */

/** Days a change waits for a second traveller before a person is asked. */
export const WAIT_DAYS = 7;
const DAY_MS = 86_400_000;

export interface Stuck {
  place: Place;
  /** `place`, or the name of a detail. */
  question: string;
  why: string;
}

/** What a person's answers since a check say together: a no sends it to a person whatever else says, and can't tell settles nothing. An answer from before it was about an earlier value. */
function answered(answers: readonly ListingAnswer[], question: string, since: string): "yes" | "no" | null {
  const about = answers.filter((a) => a.question === question && a.date >= since.slice(0, 10)).map((a) => a.answer);
  return about.includes("no") ? "no" : about.includes("yes") ? "yes" : null;
}

/** The newest answer kept for each detail. */
function latestDetails(record: PlaceRecord): (DetailAnswer & { at: string })[] {
  const out = new Map<string, DetailAnswer & { at: string }>();
  for (const check of record.checks) for (const d of check.details) out.set(d.fact, { ...d, at: check.at });
  return [...out.values()];
}

export function stuckChecks(
  records: ReadonlyMap<string, PlaceRecord>,
  places: ReadonlyMap<string, Place>,
  answers: ReadonlyMap<string, ListingAnswer[]>,
  history: readonly StoredFeedback[],
  now: string,
): Stuck[] {
  const out: Stuck[] = [];
  for (const [id, record] of [...records].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const place = places.get(id);
    if (!place || place.status === "merged" || place.standing === "held" || place.standing === "hidden") continue;
    const given = answers.get(id) ?? [];
    const last = record.checks.flatMap((c) => (c.place ? [{ ...c.place, at: c.at }] : [])).at(-1);
    const added = last && history.find((h) => h.id === last.feedback);
    if (last && added) {
      const publicMatch = last.public_match.length > 0;
      const confirmed = wouldConfirm(place, added, history, last.official !== null, publicMatch, now);
      const listing = answered(given, "place", last.at);
      if (listing === "no") out.push({ place, question: "place", why: "a listing says it is not there, so it needs a decision" });
      else if (!confirmed && !publicMatch && listing === null && nearbyTravellers(added, history, id) === 1) {
        out.push({ place, question: "place", why: "one nearby traveller found it there, and no public source shows it yet" });
      }
    }
    for (const d of latestDetails(record)) {
      const held = (place.facts as Record<string, unknown>)[d.fact];
      const sent = history.find((h) => h.id === d.feedback);
      // Taken down, or replaced since, so the question is gone.
      if (held === undefined || !sent || !sameValue(valueSent(sent, d.fact), held)) continue;
      const agreed = history.some((h) => h.type === "report" && h.report.kind === "fact" && independentOf(sent, h) && Date.parse(h.received) >= Date.parse(sent.received) && sameValue(valueSent(h, d.fact), held));
      const listing = answered(given, d.fact, d.at);
      const waited = Date.parse(now) - Date.parse(d.at) >= WAIT_DAYS * DAY_MS;
      if (listing === "no") out.push({ place, question: d.fact, why: "a listing gives something else, so it needs a decision" });
      else if (listing === "yes") continue;
      else if (d.would === "person") out.push({ place, question: d.fact, why: "it changes something the owner set" });
      else if (d.would === "hold_for_person" || d.would === "take_down") out.push({ place, question: d.fact, why: `the ${d.source === "official" ? "official page" : d.source === "listing" ? "listing on record" : "place's website"} gives something else` });
      else if (d.would === "wait_for_second" && waited && !agreed) out.push({ place, question: d.fact, why: `no source or second traveller has backed up the change in ${WAIT_DAYS} days` });
    }
  }
  return out;
}

/** Text from a record made safe inside a Markdown table and link text. */
const cell = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)
    .replace(/[\\`*_{}[\]()#+!|~@:.]/g, (c) => `&#${c.charCodeAt(0)};`)
    .slice(0, 300);

const search = (query: string) => `https://www.google.com/search?q=${encodeURIComponent(query).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;

/** The three links a person opens for a place. */
export function listingLinks(place: Place, area: Area): { google: string; wikicamps: string; hipcamp: string } {
  const name = (place.name ?? "").replace(/"/g, " ").trim();
  const town = area.towns[0] ?? "";
  const maps = `${name} ${town}`.trim() || `${place.location.lat},${place.location.lon}`;
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(maps).replace(/[()']/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    wikicamps: search(`site:wikicamps.com.au ${name} ${town}`.trim()),
    hipcamp: search(`site:hipcamp.com ${name} ${town}`.trim()),
  };
}

const VALUE = (value: unknown) => (value === true ? "yes" : value === false ? "no" : typeof value === "string" ? value : JSON.stringify(value));

/** `stuck.md`: what is stuck, with the links to open and how to answer. */
export function stuckPage(stuck: readonly Stuck[], areaOf: (place: Place) => Area): string {
  const intro = `# Checks a person can settle

Written by the second source check, which records what it finds and changes nothing. These are still open after Overture Maps, the place's own website and an official page.

Open a link, then answer **yes** (the listing shows it, and it is the same place), **no** (it shows something else) or **can't tell** in the Actions tab, under "Answer a second source check". Only the question, your answer, the site's name and the date are kept.
`;
  if (stuck.length === 0) return `${intro}\nNothing is stuck.\n`;
  const rows = stuck.map(({ place, question, why }) => {
    const links = listingLinks(place, areaOf(place));
    const ask = question === "place" ? `Is it there, at ${place.location.lat}, ${place.location.lon}?` : `Is ${cell(question)} "${cell(VALUE((place.facts as Record<string, unknown>)[question]))}"?`;
    return `| ${cell(place.name ?? "(no name)")}<br>\`${place.id}\` | ${ask}<br>\`${question}\` | ${why} | [Google](${links.google}) - [WikiCamps](${links.wikicamps}) - [Hipcamp](${links.hipcamp}) |`;
  });
  return `${intro}\n| Place | Question | Why it is open | Open |\n|---|---|---|---|\n${rows.join("\n")}\n`;
}
