import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { monthOf } from "./cost.js";

/**
 * The check's own monthly spending limit, apart from the AI reviewer's.
 * `second-source/spend.json` in the inbox holds each calendar month's (UTC)
 * total in billionths of a US dollar. A run adds the most its checks could
 * cost, and that is committed, before the first call; the real cost replaces
 * it afterwards. A run that dies in between leaves the larger figure, so the
 * total is never too low.
 */

export const SPEND_FILE = "second-source/spend.json";
/** The monthly limit in US dollars when none is given. */
export const DEFAULT_CAP_USD = 5;
/** The most one place's check may cost, in billionths of a US dollar: US$0.10. */
export const PLACE_BUDGET_NANO = 100_000_000;

/**
 * Kept free under the limit: US$0.60. A web search is billed for the text of
 * its results, which has no cap of its own, but a prompt can't pass the
 * model's 1,000,000 tokens. This covers one at the dearer rate, and a run
 * stops at the first check that costs more than was set aside for it, so the
 * month's total stays under the limit.
 */
export const MARGIN_NANO = 600_000_000;

export type Spend = Record<string, number>;

/** The totals so far. Throws when the file can't be read as totals, so a broken file stops spending. */
export async function readSpend(inbox: string): Promise<Spend> {
  let text: string;
  try {
    text = await readFile(join(inbox, SPEND_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const months = (JSON.parse(text) as { nano_usd?: unknown } | null)?.nano_usd;
  if (typeof months !== "object" || months === null || Object.values(months).some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0)) {
    throw new Error(`${SPEND_FILE} in the inbox does not hold monthly totals: fix it by hand, from its git history`);
  }
  return months as Spend;
}

async function writeSpend(inbox: string, spend: Spend): Promise<void> {
  const path = join(inbox, SPEND_FILE);
  await mkdir(dirname(path), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(spend).sort(([a], [b]) => (a < b ? -1 : 1)));
  await writeFile(path, `${JSON.stringify({ nano_usd: sorted }, null, 2)}\n`, "utf8");
}

/** The limit in billionths of a US dollar. Text that is not a number of 0 or more gives the default. */
export function capNano(text: string | undefined): number {
  const usd = text === undefined || text.trim() === "" ? NaN : Number(text);
  return Math.floor((Number.isFinite(usd) && usd >= 0 ? usd : DEFAULT_CAP_USD) * 1e9);
}

/** Money set aside for a run. */
export interface Reservation {
  month: string;
  nano: number;
}

/** Sets aside the budget of as many of `wanted` places as the month's limit leaves room for, and writes it. */
export async function reserve(inbox: string, wanted: number, cap: number, nowMs: number): Promise<{ places: number; reservation: Reservation }> {
  const month = monthOf(nowMs);
  const spend = await readSpend(inbox);
  const room = Math.max(0, cap - MARGIN_NANO - (spend[month] ?? 0));
  const places = Math.min(wanted, Math.floor(room / PLACE_BUDGET_NANO));
  const nano = places * PLACE_BUDGET_NANO;
  if (nano > 0) await writeSpend(inbox, { ...spend, [month]: (spend[month] ?? 0) + nano });
  return { places, reservation: { month, nano } };
}

/** Replaces a reservation with what the run cost. */
export async function settle(inbox: string, reservation: Reservation, costNano: number): Promise<void> {
  if (reservation.nano === 0) return;
  const spend = await readSpend(inbox);
  const total = Math.max(0, (spend[reservation.month] ?? 0) - reservation.nano) + costNano;
  await writeSpend(inbox, { ...spend, [reservation.month]: total });
}

const ATTEMPTS_FILE = "second-source/attempts.json";
/** Days on which a check of a place was started and not finished before it is given up, so that is recorded within the 7 days a place is due. */
export const MAX_ATTEMPTS = 5;

/** The checks of a place that were started and not finished: on how many days, and when the last was. */
export interface Attempt {
  days: number;
  last: string;
}
export type Attempts = Record<string, Attempt>;

/**
 * Pushed with the reservation, so a check that takes the whole run down with
 * it still counts, and its place goes behind the others next time. A place
 * is started again once a day, so an outage of some hours gives up on nothing
 * and one bad place can't use up the month's limit.
 */
export async function readAttempts(inbox: string): Promise<Attempts> {
  let kept: Record<string, Partial<Attempt> | null> | null;
  try {
    kept = JSON.parse(await readFile(join(inbox, ATTEMPTS_FILE), "utf8")) as typeof kept;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`${ATTEMPTS_FILE} in the inbox can't be read: fix it by hand, from its git history, or delete it`, { cause: error });
  }
  return Object.fromEntries(Object.entries(kept ?? {}).filter((e): e is [string, Attempt] => typeof e[1]?.days === "number" && typeof e[1].last === "string"));
}

/** The attempt after one more start at `now`. */
export const startedAgain = (before: Attempt | undefined, now: string): Attempt => ({
  days: (before?.days ?? 0) + 1,
  last: now,
});

export async function writeAttempts(inbox: string, attempts: Attempts): Promise<void> {
  const path = join(inbox, ATTEMPTS_FILE);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(Object.fromEntries(Object.entries(attempts).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`, "utf8");
}
