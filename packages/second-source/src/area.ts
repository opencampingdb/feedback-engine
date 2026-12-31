import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { AddressState, FactValue } from "@opencampingdb/feedback";
import { statesNear } from "@opencampingdb/apply/contact-checks";
import { distanceM, type LatLon } from "@opencampingdb/apply/roads";
import { nationalDigits } from "@opencampingdb/apply/source-link";
import { sameName, wordsOf } from "./names.js";

/** What the data repository already holds about where a place is, and what Overture Maps has there. */

/** How far from a town's centre a place may be and still be in it. */
const TOWN_M: Record<string, number> = { city: 15_000, town: 12_000, village: 8_000 };
/** How far apart Overture's place and ours may be. */
export const OVERTURE_M = 250;

interface OvertureRow {
  gers: string;
  name: string;
  location: LatLon;
  phone?: string;
}

/** The suburb and towns a place is in. */
export interface Area {
  towns: string[];
  states: ReadonlySet<AddressState>;
  /** Every other town, as its words (`wordsOf`), to tell a page that puts the place somewhere else. */
  elsewhere: ReadonlySet<string>;
}

async function* lines(path: string): AsyncGenerator<Record<string, unknown>> {
  // A layer the data doesn't have is evidence it can't give, not a failure.
  if (!existsSync(path)) return;
  for await (const line of createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity })) {
    if (line.trim()) yield JSON.parse(line) as Record<string, unknown>;
  }
}

const point = (value: unknown): LatLon | null => {
  const { lat, lon } = (value ?? {}) as { lat?: unknown; lon?: unknown };
  return typeof lat === "number" && typeof lon === "number" ? { lat, lon } : null;
};

/** The parts of a data checkout the check reads besides the place records, for the places asked for. */
export class Surroundings {
  private constructor(
    private readonly towns: { name: string; at: LatLon; type: string }[],
    private readonly suburbs: Map<string, string>,
    private readonly linked: Set<string>,
    private readonly overture: OvertureRow[],
  ) {}

  static async load(data: string, places: ReadonlySet<string>): Promise<Surroundings> {
    const towns: { name: string; at: LatLon; type: string }[] = [];
    for await (const l of lines(join(data, "localities", "localities.ndjson"))) {
      const at = point(l);
      if (at && typeof l.name === "string") towns.push({ name: l.name, at, type: String(l.type) });
    }
    const suburbs = new Map<string, string>();
    for await (const a of lines(join(data, "addresses", "gnaf.ndjson"))) if (places.has(String(a.place)) && typeof a.suburb === "string") suburbs.set(String(a.place), a.suburb);
    const linked = new Set<string>();
    for await (const l of lines(join(data, "overture", "links.ndjson"))) if (places.has(String(l.place))) linked.add(String(l.place));
    const rows = new Map<string, OvertureRow>();
    for (const file of ["candidates.ndjson", "decisions.ndjson"]) {
      for await (const c of lines(join(data, "overture", file))) {
        const at = point(c.location);
        // One a reviewer turned down is not a place Overture shows.
        if (c.decision === "reject") rows.delete(String(c.gers));
        else if (at && typeof c.name === "string") rows.set(String(c.gers), { gers: String(c.gers), name: c.name, location: at, ...(typeof c.phone === "string" ? { phone: c.phone } : {}) });
      }
    }
    return new Surroundings(towns, suburbs, linked, [...rows.values()]);
  }

  area(place: { id: string; location: LatLon; facts: object }): Area {
    const near = this.towns.map((t) => ({ ...t, away: distanceM(t.at, place.location) })).filter((t) => t.away <= (TOWN_M[t.type] ?? 0));
    const suburb = this.suburbs.get(place.id);
    const names = [...(suburb ? [suburb] : []), ...near.sort((a, b) => a.away - b.away).map((t) => t.name)];
    const towns = [...new Set(names)];
    const here = new Set(towns.map((t) => wordsOf(t).join(" ")));
    const elsewhere = new Set(this.towns.map((t) => wordsOf(t.name).join(" ")).filter((t) => !here.has(t)));
    return { towns, states: statesNear(place.location), elsewhere };
  }

  /** Whether Overture Maps shows this place: matched to it already, or the same name within OVERTURE_M. With the phone it gives, if any. */
  onOverture(place: { id: string; name: string | null; location: LatLon }): { shown: boolean; phone?: string } {
    const row = place.name === null ? undefined : this.overture.find((o) => distanceM(o.location, place.location) <= OVERTURE_M && sameName(o.name, place.name!));
    return { shown: this.linked.has(place.id) || row !== undefined, ...(row?.phone ? { phone: row.phone } : {}) };
  }
}

/** Whether Overture's phone is the one a traveller sent. */
export const samePhone = (a: string | undefined, b: FactValue) => a !== undefined && typeof b === "string" && nationalDigits(a) === nationalDigits(b);
