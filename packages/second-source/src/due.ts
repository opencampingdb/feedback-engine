import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { FactName, FactValue, StoredFeedback } from "@opencampingdb/feedback";
import { sameValue } from "@opencampingdb/apply/decide";
import { newPlaceIdOf } from "@opencampingdb/apply/rules";
import { placePath } from "@opencampingdb/apply/serialise";
import type { Place } from "@opencampingdb/apply/types";
import type { DetailKind, PlaceRecord } from "./types.js";

/**
 * Which submissions still need a check, grouped by place. Only what is in the
 * data now is checked: an item a person has yet to let through is picked up
 * once it is there, and one whose value has since been replaced is left alone.
 */

type ReportItem = Extract<StoredFeedback, { type: "report" }>;
type Decided = ReportItem & { outcome?: { result?: string; reason?: string; run?: string } };

/** One detail to check. */
export interface DueDetail {
  feedback: string;
  fact: FactName;
  value: FactValue;
  kind: DetailKind;
}

export interface DuePlace {
  place: Place;
  feedback: string[];
  /** The report that added the place, when it is one of those to check. */
  added?: string;
  details: DueDetail[];
}

const git = promisify(execFile);
/** Places looked at side by side, each reading the data's history. */
const AT_ONCE = 8;
/** How many commits that touched a record are looked through for the version before a change. */
const VERSIONS = 40;

/**
 * Reads the newest version of a place record from before a run, or null when
 * there was none or the history can't say. Each version is read once, however
 * many reports ask about its place.
 */
export function versionsIn(data: string): (id: string, run: string) => Promise<Place | null> {
  const commits = new Map<string, Promise<string[]>>();
  const versions = new Map<string, Promise<Place | null>>();
  const memo = <T>(kept: Map<string, Promise<T>>, key: string, read: () => Promise<T>) => {
    if (!kept.has(key)) kept.set(key, read());
    return kept.get(key)!;
  };
  return async (id, run) => {
    const file = placePath(id);
    // With no history the caller takes the careful reading.
    const touched = await memo(commits, file, () =>
      git("git", ["-C", data, "log", `-n${VERSIONS}`, "--format=%H", "--", file]).then(
        ({ stdout }) => stdout.split("\n").filter(Boolean),
        () => [],
      ),
    );
    for (const commit of touched) {
      const record = await memo(versions, `${commit}:${file}`, () =>
        git("git", ["-C", data, "show", `${commit}:${file}`], { maxBuffer: 16 * 1024 * 1024 }).then(
          ({ stdout }) => JSON.parse(stdout) as Place,
          () => null,
        ).catch(() => null),
      );
      if (record !== null && Date.parse(record.updated) < Date.parse(run)) return record;
    }
    return null;
  };
}

const isNew = (i: Decided) => i.report.kind === "new_place" && i.location !== undefined;
const isFact = (i: Decided) => i.report.kind === "fact" && i.report.fact !== undefined && i.report.value !== undefined && typeof i.place === "string";
/** A report that agreed with what the record already said changed nothing. */
const changedNothing = (i: Decided) => (i.outcome?.reason ?? "").startsWith(`${i.report.fact} is already `);

/** The value a submission gave a detail, or undefined when it gave none. */
export function valueSent(item: StoredFeedback, fact: string): FactValue | undefined {
  if (item.type !== "report") return undefined;
  const { report } = item;
  if (report.kind === "fact") return report.fact === fact ? report.value : undefined;
  if (report.kind !== "new_place") return undefined;
  return fact === "address" ? report.address : fact === "fee" ? report.fee : (report.contacts as Record<string, FactValue> | undefined)?.[fact];
}

export interface DueOptions {
  history: readonly StoredFeedback[];
  places: ReadonlyMap<string, Place>;
  records: ReadonlyMap<string, PlaceRecord>;
  /** Everything decided from this time on is checked. */
  since: string;
  /** From this earlier time, only places travellers added and changes to values already there are. */
  backfillSince?: string;
  /** Reads the record as it was before a run. */
  before: (id: string, run: string) => Promise<Place | null>;
}

/** The ids of the places `history` says something checkable about, so only their records are loaded. */
export function placesIn(history: readonly StoredFeedback[]): Set<string> {
  const out = new Set<string>();
  for (const item of history) {
    if (item.type !== "report") continue;
    if (isNew(item)) out.add(newPlaceIdOf(item));
    else if (isFact(item)) out.add(item.place as string);
  }
  return out;
}

/** The places to check, longest waiting first. */
export async function duePlaces(options: DueOptions): Promise<DuePlace[]> {
  const { history, places, records } = options;
  const from = Date.parse(options.since);
  const backfillFrom = options.backfillSince === undefined ? from : Math.min(from, Date.parse(options.backfillSince));
  const reports = history.filter((i): i is Decided => i.type === "report" && (isNew(i as Decided) || isFact(i as Decided)));
  const added = new Map(reports.filter(isNew).map((i) => [newPlaceIdOf(i), i]));
  const groups = new Map<string, Decided[]>();
  for (const item of reports) {
    const id = isNew(item) ? newPlaceIdOf(item) : (item.place as string);
    groups.set(id, [...(groups.get(id) ?? []), item]);
  }

  const out: (DuePlace & { first: number })[] = [];
  const todo = [...groups];
  const look = async (id: string, group: readonly Decided[]): Promise<void> => {
    const place = places.get(id);
    if (!place || place.status === "merged" || place.standing === "held" || place.standing === "hidden") return;
    const done = new Set((records.get(id)?.checks ?? []).flatMap((c) => c.feedback));
    const decidedAt = (i: Decided) => Date.parse(i.outcome?.run ?? "");
    // An item a person let through reached the data some time after its run, which nothing records, so it is due whenever it is there and unchecked.
    const open = group.filter((i) => !done.has(i.id) && (i.outcome?.result === "needs_review" || (i.outcome?.result === "applied" && decidedAt(i) >= backfillFrom)));
    if (open.length === 0) return;

    const facts = place.facts as Record<string, FactValue | undefined>;
    const details = new Map<string, DueDetail>();
    const covered = new Set<string>();
    const origin = open.find(isNew);
    if (origin) {
      covered.add(origin.id);
      const sent: [string, FactValue | undefined][] = [...Object.entries(origin.report.contacts ?? {}), ["address", origin.report.address], ["fee", origin.report.fee]];
      for (const [fact, value] of sent) {
        if (value !== undefined && sameValue(facts[fact], value)) details.set(fact, { feedback: origin.id, fact: fact as FactName, value, kind: "blank" });
      }
    }
    // Reports that agree are one detail: the first made the change, and the rest are covered by its check.
    for (const item of open.filter(isFact).sort((a, b) => decidedAt(a) - decidedAt(b))) {
      const fact = item.report.fact as FactName;
      const value = item.report.value as FactValue;
      if (changedNothing(item) || !sameValue(facts[fact], value)) continue;
      const kind = await kindOf(item, place, group, added.get(id), options.before);
      // It agreed with a report already here: one from an earlier run, or one decided in the same run.
      const first = details.get(fact);
      if (first && (kind === null || group.find((i) => i.id === first.feedback)?.outcome?.run === item.outcome!.run)) {
        covered.add(item.id);
        continue;
      }
      if (kind === null) continue;
      if (item.outcome?.result === "applied" && decidedAt(item) < from && kind === "blank" && !added.has(id)) continue;
      if (first) covered.add(first.feedback);
      details.set(fact, { feedback: item.id, fact, value, kind });
    }
    for (const d of details.values()) covered.add(d.feedback);
    if (covered.size === 0) return;
    out.push({
      place,
      feedback: [...covered].sort(),
      ...(origin ? { added: origin.id } : {}),
      details: [...details.values()],
      first: Math.min(...open.filter((i) => covered.has(i.id)).map(decidedAt)),
    });
  };
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = todo.shift(); next; next = todo.shift()) await look(...next);
    }),
  );
  return out.sort((a, b) => a.first - b.first || (a.place.id < b.place.id ? -1 : 1)).map(({ first: _first, ...due }) => due);
}

/** What a report did to the record, from the record as it was before the report was applied, or null when the value was already there. */
async function kindOf(item: Decided, place: Place, group: readonly Decided[], added: Decided | undefined, before: DueOptions["before"]): Promise<DetailKind | null> {
  const fact = item.report.fact as FactName;
  const earlier = await before(place.id, item.outcome!.run!);
  // A place a traveller added has no older record until its own run. Any other place without one has a history that can't be read, so nothing is assumed.
  if (earlier === null) return added ? "blank" : "change";
  const held = (earlier.facts as Record<string, unknown>)[fact];
  if (held === undefined) return "blank";
  if (sameValue(held, item.report.value)) return null;
  if (earlier.fact_sources[fact] === "owner") return "owner";
  const at = Date.parse(item.outcome!.run!);
  const last = group
    .filter((i) => i.id !== item.id && isFact(i) && i.report.fact === fact && i.outcome?.result === "applied" && !changedNothing(i) && Date.parse(i.outcome.run ?? "") < at)
    .sort((a, b) => Date.parse(b.outcome!.run!) - Date.parse(a.outcome!.run!))[0];
  const setter = last ?? (added && valueSent(added, fact) !== undefined ? added : undefined);
  return earlier.fact_sources[fact] === "feedback" && setter?.device === item.device ? "own" : "change";
}
