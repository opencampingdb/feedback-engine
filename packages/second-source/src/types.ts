import type { FactName } from "@opencampingdb/feedback";

/** What a source says about one detail a traveller sent. */
export type Answer = "confirmed" | "contradicted" | "not_mentioned";

/** Where an answer came from. `listing` is the place's page on a listing, map or booking site. */
export type SourceKind = "overture" | "website" | "official" | "listing";

/**
 * What a detail does to the record: fills a `blank`, makes a `change` to a
 * value already there, corrects the sender's `own` earlier value, or changes a
 * value the place's `owner` set.
 */
export type DetailKind = "blank" | "change" | "own" | "owner";

/** What the live rules would do with a detail, recorded but never done. */
export type Would = "live" | "take_down" | "hold_for_person" | "wait_for_second" | "person";

/** The answer kept for one detail. It never holds the value a traveller sent. */
export interface DetailAnswer {
  feedback: string;
  fact: FactName;
  kind: DetailKind;
  answer: Answer;
  would: Would;
  source?: SourceKind;
  url?: string;
  /** The words on the place's own or an official page that settle it. None are kept from a listing site. */
  quote?: string;
}

/** What the sources say about a place a traveller added. */
export interface PlaceAnswer {
  feedback: string;
  /** An official page names it, says people can stay (or names its water or dump point) and puts it in the pin's town. */
  official: { url: string; quotes: string[] } | null;
  /** Sources that show it to be there. They count once together. */
  public_match: { source: "overture" | "website" | "listing"; url?: string }[];
  /** Nearby travellers, other than the one who added it, who found it there when it was checked. */
  travellers: number;
  would: "confirm" | "wait";
}

/** One check of one place, as `second-source/places/<place id>.json` keeps it. */
export interface CheckRecord {
  at: string;
  /** Every submission this check covered, so none is checked twice. */
  feedback: string[];
  place?: PlaceAnswer;
  details: DetailAnswer[];
  /** What could not be read, in plain words. */
  problems: string[];
  cost_usd: number;
}

export interface PlaceRecord {
  place: string;
  mode: "record";
  checks: CheckRecord[];
}

/** One answer a person gave after opening a listing. Nothing from the listing itself is kept. */
export interface ListingAnswer {
  /** `place` for whether it is there, or the name of the detail. */
  question: string;
  answer: "yes" | "no" | "cant_tell";
  site: "google" | "wikicamps" | "hipcamp";
  date: string;
}
