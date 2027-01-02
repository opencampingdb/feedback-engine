#!/usr/bin/env node
import { appendFile, readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { DataRepo, readHistory } from "@opencampingdb/apply/io";
import type { Fetch } from "@opencampingdb/apply/pages";
import { transportFetch } from "@opencampingdb/apply/proof";
import { Surroundings } from "./area.js";
import { checkPlace, ModelUnavailable } from "./check.js";
import { duePlaces, placesIn, versionsIn } from "./due.js";
import { Model } from "./model.js";
import { addAnswer, addCheck, readAnswers, readRecords, writeStuck } from "./records.js";
import { capNano, MAX_ATTEMPTS, PLACE_BUDGET_NANO, readAttempts, reserve, settle, startedAgain, writeAttempts, type Attempt, type Reservation } from "./spend.js";
import { stuckChecks, stuckPage } from "./stuck.js";
import type { CheckRecord } from "./types.js";

/**
 * The second source check, in record mode: it writes what it finds to
 * `second-source/` in the inbox and changes nothing else.
 *
 *   reserve  finds the places to check and sets their cost aside
 *   run      checks them, and writes the records, the real cost and stuck.md
 *   answer   keeps a person's answer after they opened a listing
 *
 * The caller commits and pushes the inbox after each, and starts `run` only
 * once the reservation is pushed, so a run that dies can't lose its spending.
 */

const DAY_MS = 86_400_000;
/** How far back a submission may have been received and still be decided lately. */
const HISTORY_DAYS = 400;
/** Everything decided in this many days that has no record yet is checked. */
const DUE_DAYS = 7;
/** Places checked in one run when none is given. */
const DEFAULT_PLACES = 5;
/** No check starts after this long. */
const RUN_MS = 6 * 60_000;

/** What `reserve` hands to `run`. */
interface Plan {
  places: string[];
  reservation: Reservation;
  since: string;
  backfill_since?: string;
  /** What the attempts file held for each planned place before this run. */
  attempts: Record<string, Attempt | null>;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The day `--backfill-since` names, or undefined when it is not one. */
function backfillDay(text: string | undefined): string | undefined {
  if (text === undefined || text === "") return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text))) throw new Error("--backfill-since must be a day, YYYY-MM-DD");
  return text;
}

async function load(inbox: string, data: string, nowMs: number, backfill: string | undefined) {
  const oldest = Math.min(nowMs - HISTORY_DAYS * DAY_MS, backfill === undefined ? Infinity : Date.parse(backfill));
  const history = await readHistory(inbox, day(oldest));
  const places = await new DataRepo(data).places(placesIn(history));
  return { history, places, records: await readRecords(inbox) };
}

const dueIn = (loaded: Awaited<ReturnType<typeof load>>, data: string, since: string, backfill: string | undefined) =>
  duePlaces({ ...loaded, since, ...(backfill === undefined ? {} : { backfillSince: backfill }), before: versionsIn(data) });

/** The record of a check that gave no answers. */
const failed = (feedback: string[], why: string, nowMs: number, costNano = 0): CheckRecord => ({
  at: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z"),
  feedback,
  details: [],
  problems: [why],
  cost_usd: Math.round(costNano / 1000) / 1e6,
});

export async function runReserve(options: { inbox: string; data: string; plan: string; cap?: string; max?: string; backfillSince?: string; now?: number }): Promise<number> {
  const now = options.now ?? Date.now();
  const backfill = backfillDay(options.backfillSince);
  const since = new Date(now - DUE_DAYS * DAY_MS).toISOString();
  const loaded = await load(options.inbox, options.data, now, backfill);
  const attempts = await readAttempts(options.inbox);
  const tries = (d: { place: { id: string } }) => attempts[d.place.id]?.days ?? 0;
  const all = await dueIn(loaded, options.data, since, backfill);
  for (const given of all.filter((d) => tries(d) >= MAX_ATTEMPTS)) {
    await addCheck(options.inbox, loaded.records, given.place.id, failed(given.feedback, `the check did not finish on ${MAX_ATTEMPTS} days`, now));
    delete attempts[given.place.id];
  }
  const today = new Date(now).toISOString().slice(0, 10);
  const open = all.filter((d) => tries(d) < MAX_ATTEMPTS && !loaded.records.get(d.place.id)?.checks.some((c) => c.feedback === d.feedback));
  const fresh = open.filter((d) => tries(d) === 0);
  // One left unfinished is started again on another day, after every new place, and alone, since it may be what stopped the run.
  const again = open.filter((d) => tries(d) > 0 && attempts[d.place.id]!.last.slice(0, 10) < today).sort((a, b) => attempts[a.place.id]!.last.localeCompare(attempts[b.place.id]!.last));
  const due = fresh.length > 0 ? fresh : again.slice(0, 1);
  const max = options.max !== undefined && /^\d{1,3}$/.test(options.max) ? Number(options.max) : DEFAULT_PLACES;
  const { places, reservation } = await reserve(options.inbox, Math.min(due.length, max), capNano(options.cap), now);
  const plan: Plan = { places: due.slice(0, places).map((d) => d.place.id), reservation, since, ...(backfill === undefined ? {} : { backfill_since: backfill }), attempts: {} };
  for (const id of plan.places) {
    plan.attempts[id] = attempts[id] ?? null;
    attempts[id] = startedAgain(attempts[id], new Date(now).toISOString());
  }
  await writeAttempts(options.inbox, attempts);
  await writeFile(options.plan, JSON.stringify(plan), "utf8");
  console.log(`${open.length} places to check, ${places} this run`);
  if (places < Math.min(due.length, max)) console.log("::notice::the second source check is at its monthly spending limit: the rest wait, and nothing is approved in their place");
  return places;
}

/**
 * Throws, which stops the step that commits, when a file the check keeps holds
 * the key. Nothing writes it there: this is for the day a change does. It looks
 * for the key itself, so no page or report can set it off.
 */
export async function refuseKey(inbox: string, apiKey: string): Promise<void> {
  const folder = join(inbox, "second-source");
  for (const file of await readdir(folder, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  })) {
    if (file.isFile() && (await readFile(join(file.parentPath, file.name), "utf8")).includes(apiKey)) throw new Error(`${file.name} holds the API key, so nothing is recorded`);
  }
}

export async function runChecks(options: { inbox: string; data: string; plan: string; apiKey: string; fetch?: Fetch; modelFetch?: typeof fetch; clock?: () => number }): Promise<number> {
  const clock = options.clock ?? Date.now;
  const started = clock();
  const plan = JSON.parse(await readFile(options.plan, "utf8")) as Plan;
  const loaded = await load(options.inbox, options.data, started, plan.backfill_since);
  // Only the planned places are looked at again, so `run` repeats none of the reading `reserve` did for the rest.
  const planned = new Map([...loaded.places].filter(([id]) => plan.places.includes(id)));
  const due = planned.size === 0 ? [] : await dueIn({ ...loaded, places: planned }, options.data, plan.since, plan.backfill_since);
  // In the plan's order, which puts one that failed before behind the rest.
  due.sort((a, b) => plan.places.indexOf(a.place.id) - plan.places.indexOf(b.place.id));
  const surroundings = await Surroundings.load(options.data, new Set([...plan.places, ...loaded.records.keys()]));
  const fetchPages = options.fetch ?? (transportFetch() as Fetch);
  let cost = 0;
  let done = 0;
  const attempts = await readAttempts(options.inbox);
  // A planned place no check was started for hasn't failed, so its attempt is given back.
  const waiting = new Set(plan.places);
  const giveBack = (id: string) => {
    const before = plan.attempts[id];
    if (before) attempts[id] = before;
    else delete attempts[id];
  };
  for (const { place, feedback, ...rest } of due) {
    // Stops when the time is up, or when what is left of the money set aside would not cover one more.
    if (clock() - started > RUN_MS || cost + PLACE_BUDGET_NANO > plan.reservation.nano) break;
    waiting.delete(place.id);
    const model = new Model({ apiKey: options.apiKey, budget: PLACE_BUDGET_NANO, ...(options.modelFetch ? { fetch: options.modelFetch } : {}) });
    let stop = false;
    try {
      const check = await checkPlace({ place, feedback, ...rest }, { fetch: fetchPages, model, surroundings, history: loaded.history, now: clock });
      await addCheck(options.inbox, loaded.records, place.id, check);
      delete attempts[place.id];
      done += 1;
    } catch (error) {
      const why = error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 200) : "unknown error";
      console.log(`::warning::the second source check of ${place.id} did not finish: ${why}`);
      if (error instanceof ModelUnavailable) {
        // Not checked, so it stays due. A request turned down for what it holds is this place's; anything else would fail for the rest too.
        stop = ![400, 413, 422].includes(error.status ?? 0);
        // A bad key, an unpaid bill or a full rate limit says nothing about the place.
        if ([401, 402, 403, 429].includes(error.status ?? 0)) giveBack(place.id);
      } else {
        // This place's own trouble: kept as checked, so it isn't paid for again every hour.
        await addCheck(options.inbox, loaded.records, place.id, failed(feedback, `the check failed: ${why}`, clock(), model.cost));
        delete attempts[place.id];
      }
    }
    cost += model.cost;
    if (stop) break;
  }
  for (const id of waiting) giveBack(id);
  await writeAttempts(options.inbox, attempts);
  await settle(options.inbox, plan.reservation, cost);
  const now = new Date(clock()).toISOString();
  const answers = await readAnswers(options.inbox);
  const places = await new DataRepo(options.data).places(loaded.records.keys());
  await writeStuck(options.inbox, stuckPage(stuckChecks(loaded.records, places, answers, loaded.history, now), (p) => surroundings.area(p)));
  console.log(`${done} places checked, US$${(cost / 1e9).toFixed(4)} spent`);
  return done;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      inbox: { type: "string" },
      data: { type: "string" },
      plan: { type: "string" },
      "cap-usd": { type: "string" },
      "max-places": { type: "string" },
      "backfill-since": { type: "string" },
      place: { type: "string" },
      question: { type: "string" },
      site: { type: "string" },
      answer: { type: "string" },
    },
  });
  const need = (name: "inbox" | "data" | "plan" | "place" | "question" | "site" | "answer"): string => {
    const value = values[name];
    if (value === undefined || value === "") throw new Error(`--${name} is needed`);
    return value;
  };
  switch (positionals[0]) {
    case "reserve": {
      const [cap, max, backfillSince] = [values["cap-usd"], values["max-places"], values["backfill-since"]];
      const places = await runReserve({
        inbox: need("inbox"),
        data: need("data"),
        plan: need("plan"),
        ...(cap === undefined ? {} : { cap }),
        ...(max === undefined ? {} : { max }),
        ...(backfillSince === undefined ? {} : { backfillSince }),
      });
      if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `places=${places}\n`);
      return;
    }
    case "run": {
      // The key is sent as a header, where a stray line break from pasting would fail.
      const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
      if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
      // GitHub hides the secret as it was pasted, so without the spaces around it has to be named too.
      if (process.env.GITHUB_ACTIONS === "true") console.log(`::add-mask::${apiKey}`);
      delete process.env.ANTHROPIC_API_KEY;
      await runChecks({ inbox: need("inbox"), data: need("data"), plan: need("plan"), apiKey });
      await refuseKey(need("inbox"), apiKey);
      return;
    }
    case "answer": {
      const kept = await addAnswer(need("inbox"), need("place"), { question: need("question"), site: need("site"), answer: need("answer") }, day(Date.now()));
      console.log(`kept: ${kept.question}, ${kept.answer}, ${kept.site}, ${kept.date}`);
      return;
    }
    default:
      throw new Error("use reserve, run or answer");
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
