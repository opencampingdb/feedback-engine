import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CheckRecord, ListingAnswer, PlaceRecord } from "./types.js";

/** The private inbox's record of what was found, and of what a person answered after opening a listing. */

const PLACE_ID = /^ocdb_[0-9A-HJKMNP-TV-Z]{26}$/;
const PLACES = "second-source/places";
const ANSWERS = "second-source/answers";
export const STUCK_FILE = "second-source/stuck.md";

async function readFolder<T>(folder: string): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return out;
    throw error;
  }
  for (const name of names.sort()) {
    const id = name.replace(/\.json$/, "");
    if (name.endsWith(".json") && PLACE_ID.test(id)) out.set(id, JSON.parse(await readFile(join(folder, name), "utf8")) as T);
  }
  return out;
}

async function write(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export const readRecords = (inbox: string) => readFolder<PlaceRecord>(join(inbox, PLACES));

/** Adds a check to a place's record. */
export async function addCheck(inbox: string, records: Map<string, PlaceRecord>, place: string, check: CheckRecord): Promise<void> {
  if (!PLACE_ID.test(place)) throw new Error("not a place id");
  const record: PlaceRecord = { place, mode: "record", checks: [...(records.get(place)?.checks ?? []), check] };
  records.set(place, record);
  await write(join(inbox, PLACES, `${place}.json`), json(record));
}

export async function readAnswers(inbox: string): Promise<Map<string, ListingAnswer[]>> {
  const files = await readFolder<{ answers: ListingAnswer[] }>(join(inbox, ANSWERS));
  return new Map([...files].map(([id, f]) => [id, f.answers]));
}

const SITES: readonly ListingAnswer["site"][] = ["google", "wikicamps", "hipcamp"];
const ANSWER_WORDS: readonly ListingAnswer["answer"][] = ["yes", "no", "cant_tell"];

/** Keeps a person's answer: the question, the answer, the site's name and the date, and nothing else. A later answer to the same question from the same site replaces the earlier one. */
export async function addAnswer(inbox: string, place: string, given: { question: string; answer: string; site: string }, date: string): Promise<ListingAnswer> {
  if (!PLACE_ID.test(place)) throw new Error("the place must be a place id, such as ocdb_ and 26 characters");
  if (!/^[a-z_\d]{1,40}$/.test(given.question)) throw new Error('the question must be "place" or the name of a detail');
  const site = SITES.find((s) => s === given.site);
  const answer = ANSWER_WORDS.find((a) => a === given.answer);
  if (!site) throw new Error(`the site must be one of ${SITES.join(", ")}`);
  if (!answer) throw new Error(`the answer must be one of ${ANSWER_WORDS.join(", ")}`);
  const kept: ListingAnswer = { question: given.question, answer, site, date };
  const earlier = (await readAnswers(inbox)).get(place) ?? [];
  const answers = [...earlier.filter((a) => a.question !== kept.question || a.site !== kept.site), kept];
  await write(join(inbox, ANSWERS, `${place}.json`), json({ place, answers }));
  return kept;
}

export const writeStuck = (inbox: string, text: string) => write(join(inbox, STUCK_FILE), text);
