import { MAX_PROOF_LENGTH } from "./contributor-proof.js";
import { openingHoursProblem } from "./hours.js";
import { chargeConditions, isCharge, isChargeConditional, parseCharge } from "./charge.js";
import { findContactDetails, findContactDetailsInHours } from "./text.js";
import { textProblem, tidyName, tidyText } from "./tidy.js";
import { PYTHON_SPACE } from "./python-space.js";
import type {
  AddressState,
  BrandValue,
  CheckBody,
  ContactFactName,
  ContactReportReason,
  DoubtFactName,
  FactName,
  FeeValue,
  ReportFactName,
  FactValue,
  FeedbackSubmission,
  LatLon,
  NewPlaceContacts,
  NewPlaceReportReason,
  OwnerContact,
  OwnerFactName,
  OwnerFacts,
  OwnerSubmission,
  OwnerUpdate,
  PhotoFiles,
  PhotoFocus,
  PlaceAddress,
  PhotoReportBody,
  PhotoRemovalBody,
  PhotoHeroBody,
  PhotoVoteBody,
  PhotoVoteValue,
  PhotoReportReason,
  FirstHand,
  ReportBody,
  ReportKind,
  ReviewBody,
  ReviewReportBody,
  ReviewReportReason,
  Submission,
  ToiletType,
  VehicleAccessValue,
} from "./types.js";

export const FEEDBACK_TYPES = [
  "report",
  "review",
  "check",
  "review_report",
  "photo",
  "photo_report",
  "photo_erasure",
  "photo_removal",
  "photo_vote",
  "photo_hero",
  "review_erasure",
  "withdraw",
] as const;
export const OWNER_TYPES = ["owner_claim", "owner_listing", "owner_update"] as const;
const ALL_TYPES: readonly string[] = [...FEEDBACK_TYPES, ...OWNER_TYPES];
export const REPORT_KINDS: readonly ReportKind[] = [
  "closed",
  "reopened",
  "fact",
  "wrong_location",
  "new_place",
  "other",
  "name",
  "description",
  "kind",
  "remove",
  "contact",
  "doubt",
  "clear",
  "commons_mismatch",
];
/** The values `first_hand` may take, on a report of a kind in `FIRST_HAND_KINDS`. */
export const FIRST_HAND: readonly FirstHand[] = ["seen_nearby", "says_so"];
/** The report kinds that may carry `first_hand`: what a person at the place sees. */
export const FIRST_HAND_KINDS: readonly ReportKind[] = ["fact", "doubt", "name", "closed", "reopened", "kind", "wrong_location", "remove"];
/**
 * The report kinds that may carry `source`. On `fact` it must pass
 * `sourceLinkProblem`; on `closed` and `remove` it is evidence for the person
 * or reviewer who decides, and must pass `evidenceLinkProblem`.
 */
export const SOURCE_KINDS: readonly ReportKind[] = ["fact", "closed", "remove"];

/** The contact facts and the address, as a `contact` report may name them. */
export const CONTACT_FACTS: readonly ContactFactName[] = ["website", "phone", "phone_2", "email", "facebook", "instagram", "tiktok", "x", "address"];
export const CONTACT_REPORT_REASONS: readonly ContactReportReason[] = ["wrong", "spam"];
/** Link shortener hosts, refused for a website or social page because they hide where the link goes. */
export const LINK_SHORTENERS: readonly string[] = [
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "goo.gl",
  "ow.ly",
  "is.gd",
  "buff.ly",
  "cutt.ly",
  "rebrand.ly",
  "shorturl.at",
  "tiny.cc",
  "rb.gy",
];
/** The hosts each social page must be on, with their subdomains such as www and m. */
export const SOCIAL_HOSTS: Readonly<Record<"facebook" | "instagram" | "tiktok" | "x", readonly string[]>> = {
  facebook: ["facebook.com", "fb.com"],
  instagram: ["instagram.com"],
  tiktok: ["tiktok.com"],
  x: ["x.com", "twitter.com"],
};
export const NEW_PLACE_REPORT_REASONS: readonly NewPlaceReportReason[] = [
  "not_there",
  "fake",
  "offensive",
  "private_land",
  "duplicate",
];
/** Longest name a `name` report may propose. */
export const MAX_NAME_LENGTH = 300;
export const BRANDS: readonly BrandValue[] = [
  "aspen",
  "big4",
  "discovery",
  "family_parks",
  "gday",
  "ingenia",
  "kui",
  "nrma",
  "reflections",
  "tawk",
  "yha",
  "acc",
];
/** Values of `vehicle_access`. More may come; an app should show nothing for a value it does not know. */
export const VEHICLE_ACCESS_VALUES: readonly VehicleAccessValue[] = ["heavy_vehicles_only"];
/** Values of `toilet_type`: how the toilets work. `dry` is composting or bucket. */
export const TOILET_TYPES: readonly ToiletType[] = ["flush", "pit", "chemical", "dry"];
/** Longest `operator`, after trimming. */
export const MAX_OPERATOR_LENGTH = 200;
/** Site features: facts that are true or false. */
export const SITE_FEATURES = [
  "wheelchair",
  "generators",
  "motorhomes",
  "camper_trailers",
  "motorbikes",
  "big_rigs",
  "non_drinking_water",
  "laundry",
  "kitchen",
  "bbq",
  "drive_through",
  "ensuite_sites",
  "bins",
  "picnic_tables",
  "campfires",
  "cabins",
  "pub",
  "swimming",
  "fishing",
  "walking_tracks",
  "scenery",
  "wildlife",
  "playground",
  "games_room",
  "shade",
  "cycling_tracks",
  "offroad_tracks",
  "boat_ramp_nearby",
  "near_road",
  "telstra_signal",
  "mobile_signal",
  "wifi",
  "tv_reception",
  "pet_sitting",
  "fuel",
  "lpg",
  "car_wash",
  "vehicle_storage",
  "self_contained_only",
  "crocodiles",
  "sharks",
  "marine_stingers",
  "seasonal_closure",
  "dangerous_when_wet",
  "over_50s",
  "nudist",
] as const satisfies readonly FactName[];
export const REVIEW_REPORT_REASONS: readonly ReviewReportReason[] = [
  "spam_ad",
  "offensive",
  "off_topic",
  "fake",
  "personal_details",
];
export const PHOTO_REPORT_REASONS: readonly PhotoReportReason[] = [
  "spam_ad",
  "offensive",
  "off_topic",
  "not_this_place",
  "personal_details",
  "copyright",
  "illegal",
];
/** Largest full size photo the intake takes, in bytes. */
export const MAX_PHOTO_BYTES = 1_500_000;
/** Most characters in a photo's caption. */
export const MAX_PHOTO_CAPTION_LENGTH = 200;
/** The earliest month a photo's `taken` may name. */
export const EARLIEST_PHOTO_TAKEN = "1990-01";
/** Largest thumbnail the intake takes, in bytes. */
export const MAX_THUMB_BYTES = 200_000;
/**
 * Why `validateSubmission` refuses `type: "fee"`, and what the intake answers
 * it with (`410 fee_retired`). What a traveller paid is no longer collected:
 * send the price the place publishes as a `charge` fact report instead.
 */
export const FEE_RETIRED = "fee reports are no longer collected: send the price the place publishes as a charge fact report";
/** Shape of a kind code. The list itself is `data/schema/kinds.json`. */
const KIND_CODE = /^[a-z][a-z_]{1,39}$/;

export const MAX_TEXT_LENGTH = 2000;
/** Longest Commons file name a `commons_mismatch` report may name, as `commons.ndjson.gz` allows. */
export const MAX_COMMONS_FILE_LENGTH = 255;
/** How many characters `text` holds, counted as code points, as Python's `len` counts a str. */
const codePoints = (text: string) => {
  let n = 0;
  for (const _ of text) n++;
  return n;
};

/**
 * Whether `file` has the shape of a Commons file name, as a `commons_mismatch`
 * report and the do-not-match list name it: 1 to 255 characters (counted as
 * code points, as the data repository's Python validator counts) with no space
 * at either end and an extension, no `File:` prefix, none of the characters a
 * Commons title cannot hold or markdown reads as markup (`# < > [ ] { } |` and
 * the backtick), no control character or line separator, and no link or email
 * address. Runs of digits are allowed, as camera file names hold them.
 */
export function isCommonsFileName(file: unknown): file is string {
  return (
    typeof file === "string" &&
    file.length > 0 &&
    codePoints(file) <= MAX_COMMONS_FILE_LENGTH &&
    file === file.trim() &&
    !/^(?:file|image)\s*:/i.test(file) &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029#<>[\]{}|`]/.test(file) &&
    !hasLoneSurrogate(file) &&
    /\.[A-Za-z0-9]{2,5}$/.test(file) &&
    !findContactDetails(file).some((kind) => kind === "link" || kind === "email")
  );
}
export const MAX_DESCRIPTION_LENGTH = 500;
export const MAX_APP_VERSION_LENGTH = 32;

/** States and territories an address may name, as their abbreviations. */
export const ADDRESS_STATES: readonly AddressState[] = ["NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT"];
/** Longest text field in an address. */
export const MAX_ADDRESS_FIELD_LENGTH = 100;
const ADDRESS_TEXT_FIELDS = ["unit", "housenumber", "street", "place", "suburb"] as const;
const ADDRESS_FIELDS: readonly string[] = [...ADDRESS_TEXT_FIELDS, "state", "postcode"];

/**
 * What is wrong with an address, as `schema/place.schema.json` in the data
 * repository has it: a street or a place, a state abbreviation, a four digit
 * postcode, and text fields of 1 to 100 characters that hold no contact
 * details and pass the text checks. Empty when it is a good address. `field`
 * starts each message.
 */
export function addressProblems(value: unknown, field = "address"): string[] {
  if (!isObject(value)) return [`${field} must be an object`];
  const problems: string[] = [];
  for (const key of Object.keys(value)) if (!ADDRESS_FIELDS.includes(key)) problems.push(`unknown field ${field}.${key}`);
  if (value.street === undefined && value.place === undefined) problems.push(`${field} must have a street or a place`);
  for (const name of ADDRESS_TEXT_FIELDS) {
    const text = value[name];
    if (text === undefined) continue;
    if (typeof text !== "string" || text.trim().length === 0 || text.length > MAX_ADDRESS_FIELD_LENGTH) {
      problems.push(`${field}.${name} must be 1 to ${MAX_ADDRESS_FIELD_LENGTH} characters`);
    } else if (findContactDetails(text).length > 0) {
      problems.push(`${field}.${name} must not hold an email address, phone number or link`);
    } else {
      // A house number or unit of digits alone is not text to check: it would read as keyboard mashing.
      const problem = /\p{L}/u.test(text) ? textProblem(tidyName(text)) : null;
      if (problem) problems.push(`${field}.${name} must pass the text checks (${problem})`);
    }
  }
  if (value.state !== undefined && !(ADDRESS_STATES as readonly unknown[]).includes(value.state)) {
    problems.push(`${field}.state must be one of ${ADDRESS_STATES.join(", ")}`);
  }
  if (value.postcode !== undefined && (typeof value.postcode !== "string" || !/^\d{4}$/.test(value.postcode))) {
    problems.push(`${field}.postcode must be four digits`);
  }
  return problems;
}

/** A good address: `addressProblems` finds nothing. */
export function isAddress(value: unknown): value is PlaceAddress {
  return addressProblems(value).length === 0;
}

/** A good address with each text field trimmed, as it is stored. */
function trimmedAddress(value: PlaceAddress): PlaceAddress {
  const out: PlaceAddress = {};
  for (const name of ADDRESS_TEXT_FIELDS) if (value[name] !== undefined) out[name] = value[name]!.trim();
  if (value.state !== undefined) out.state = value.state;
  if (value.postcode !== undefined) out.postcode = value.postcode;
  return out;
}

/** Month names as OSM opening_hours and conditional tags write them. */
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const MONTH_RANGE = new RegExp(`^(${MONTHS.join("|")})-(${MONTHS.join("|")})$`);

/** One OSM month range of two different months, such as `May-Sep` or `Dec-Feb`, as `pets_months` holds it. */
export function isMonthRange(value: unknown): value is string {
  const m = typeof value === "string" ? MONTH_RANGE.exec(value) : null;
  return m !== null && m[1] !== m[2];
}

/** The months (1 to 12) a month range covers, in order from its first month, wrapping the year end. Empty when it is not a month range. */
export function monthsInRange(range: string): number[] {
  if (!isMonthRange(range)) return [];
  const [from, to] = range.split("-").map((name) => (MONTHS as readonly string[]).indexOf(name) + 1) as [number, number];
  const out: number[] = [];
  for (let month = from; ; month = (month % 12) + 1) {
    out.push(month);
    if (month === to) return out;
  }
}

const isBoolean = (v: unknown): boolean => typeof v === "boolean";
/** An https link to a page, as for the website and social pages. */
const isHttpsPage = (max: number) => (v: unknown): boolean =>
  typeof v === "string" && v.length <= max && /^https:\/\/[^\s]+$/.test(v);
/** A phone number: digits and spaces after an optional `+`, 6 to 20 characters, with at least 6 digits. */
const isPhone = (v: unknown): boolean => typeof v === "string" && /^\+?[\d ]{6,20}$/.test(v) && (v.match(/\d/g)?.length ?? 0) >= 6;
// \s here and the extra characters together are every character the data repository's schema reads as space.
/** One character of an email address: not `@`, and not a space by JavaScript's \s or by the data validator's Python \s. */
const EMAIL_CHAR = `[^\\s@${PYTHON_SPACE}]`;
const EMAIL = new RegExp(`^${EMAIL_CHAR}{1,64}@${EMAIL_CHAR}+\\.${EMAIL_CHAR}{2,}$`, "u");

/**
 * Facts the data no longer takes from travellers or owners. A released value
 * still reads, but a fact report, a doubt or owner facts naming one are
 * refused with the reason `retiredFactProblem` gives. Leave them out of a
 * report screen built from `SITE_FEATURES`.
 */
export const RETIRED_FACTS: readonly ReportFactName[] = ["seasonal_closure"];

const RETIRED_FACT_REASONS: Readonly<Record<string, string>> = {
  seasonal_closure: "seasonal_closure is retired: send the months in opening_hours with withOpenMonths",
};

/** Why a fact can no longer be sent, as the refusal says it, or null for a fact that can. */
export function retiredFactProblem(fact: string): string | null {
  return Object.hasOwn(RETIRED_FACT_REASONS, fact) ? (RETIRED_FACT_REASONS[fact] ?? null) : null;
}

/** Every fact a report may name, with a check for its value. */
export const FACTS: Readonly<Record<ReportFactName, (value: unknown) => boolean>> = {
  fee: (v) => isBoolean(v) || v === "donation",
  power: isBoolean,
  tents: isBoolean,
  caravans: (v) => isBoolean(v) || v === "offroad",
  toilets: isBoolean,
  showers: isBoolean,
  drinking_water: isBoolean,
  dump_station: isBoolean,
  pets: (v) => v === "yes" || v === "no" || v === "leashed" || v === "seasonal",
  pets_months: isMonthRange,
  access: (v) => v === "2wd" || v === "awd" || v === "4wd" || v === "unknown",
  entry: (v) => v === "public" || v === "customers" || v === "permit" || v === "private",
  vehicle_access: (v) => typeof v === "string" && (VEHICLE_ACCESS_VALUES as readonly string[]).includes(v),
  max_stay: (v) => typeof v === "string" && /^[1-9]\d{0,2}[hdw]$/.test(v),
  // OSM opening_hours syntax, whose comments must hold no email address, phone number or link.
  opening_hours: (v) => typeof v === "string" && v.length <= 100 && openingHoursProblem(v) === null && findContactDetailsInHours(v).length === 0,
  website: isHttpsPage(300),
  phone: isPhone,
  water_type: (v) => v === "tank_fill" || v === "fountain",
  toilet_type: (v) => typeof v === "string" && (TOILET_TYPES as readonly string[]).includes(v),
  hot_water: isBoolean,
  air: isBoolean,
  // Who runs the place: 1 to 200 characters once trimmed, with no email address, phone number or link.
  operator: (v) => typeof v === "string" && v.trim().length > 0 && v.trim().length <= MAX_OPERATOR_LENGTH && findContactDetails(v).length === 0,
  booking_required: isBoolean,
  charge: isCharge,
  // The conditions must hold no email address, phone number or link.
  charge_conditional: (v) => isChargeConditional(v) && findContactDetails(v).length === 0,
  charge_powered: isCharge,
  ...(Object.fromEntries(SITE_FEATURES.map((f) => [f, isBoolean])) as Record<(typeof SITE_FEATURES)[number], (v: unknown) => boolean>),
  brand: (v) => typeof v === "string" && (BRANDS as readonly string[]).includes(v),
  address: isAddress,
  email: (v) => typeof v === "string" && v.length <= 254 && EMAIL.test(v),
  phone_2: isPhone,
  facebook: isHttpsPage(500),
  instagram: isHttpsPage(500),
  tiktok: isHttpsPage(500),
  x: isHttpsPage(500),
};

/** The unit a charge names, such as `person`, when it names one. */
const chargeUnit = (v: string): string[] => {
  const unit = parseCharge(v)?.unit;
  return unit === undefined ? [] : [unit];
};

/**
 * Facts whose value can hold free words, with the words each holds: the
 * quoted comments of `opening_hours`, the `operator`, each condition of a
 * `charge_conditional`, and the unit a charge names. These words get the same
 * text checks as a note, wherever a fact is decided. A new fact that takes
 * free words goes on this list.
 */
const FREE_WORDS: Readonly<Partial<Record<ReportFactName, (value: string) => string[]>>> = {
  opening_hours: (v) => [...v.matchAll(/"([^"]*)"/g)].map((m) => m[1]!),
  operator: (v) => [v],
  charge: chargeUnit,
  charge_powered: chargeUnit,
  charge_conditional: (v) => (chargeConditions(v) ?? []).flatMap((c) => [c.condition, ...(c.charge.unit === undefined ? [] : [c.charge.unit])]),
};

/** The facts whose value can hold free words (`factFreeText`). */
export const FREE_TEXT_FACTS: readonly ReportFactName[] = Object.keys(FREE_WORDS) as ReportFactName[];

/**
 * The free words in a fact value, tidied as the text checks read them, for
 * `firstProblem`. Empty for a fact not in `FREE_TEXT_FACTS` and for a value
 * that is not a string.
 */
export function factFreeText(fact: string, value: unknown): string[] {
  const words = Object.hasOwn(FREE_WORDS, fact) ? FREE_WORDS[fact as ReportFactName] : undefined;
  if (words === undefined || typeof value !== "string") return [];
  return words(value)
    .map(tidyText)
    .filter((text) => text.length > 0);
}

const isHttpsUrl = (v: unknown): boolean => typeof v === "string" && v.length <= 300 && /^https:\/\/[^\s]+$/.test(v);

/** Facts a verified owner may set directly (SPEC "Owners"), with a check for each value. */
export const OWNER_FACTS: Readonly<Record<OwnerFactName, (value: unknown) => boolean>> = (() => {
  const { access: _access, water_type: _waterType, ...owned } = FACTS;
  return { ...owned, booking_url: isHttpsUrl };
})();

const PLACE_ID = /^ocdb_[0-9A-HJKMNP-TV-Z]{26}$/;
const REVIEW_ID = /^rev_[0-9A-HJKMNP-TV-Z]{26}$/;
const PHOTO_ID = /^pho_[0-9A-HJKMNP-TV-Z]{26}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CONTRIBUTOR = /^[A-Za-z0-9_-]{16,128}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DATE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TOP_LEVEL_KEYS = new Set([
  "type",
  "place",
  "location",
  "device",
  "contributor",
  "app_version",
  "consent",
  "report",
  "review",
  "check",
  "review_report",
  "photo",
  "photo_report",
  "photo_removal",
  "photo_vote",
  "photo_hero",
  "contributor_proof",
  "terms_accepted",
  "token",
  "owner",
  "claim",
  "listing",
  "update",
]);

export type ValidationResult =
  | { ok: true; value: Submission }
  | { ok: false; errors: string[] };

/** True for owner_claim, owner_listing and owner_update. */
export function isOwnerSubmission<T extends { type: string }>(
  value: T,
): value is Extract<T, { type: OwnerSubmission["type"] }> {
  return (OWNER_TYPES as readonly string[]).includes(value.type);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidDate(value: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return d.getUTCDate() === Number(m[3]);
}

export function isPlaceId(value: unknown): value is string {
  return typeof value === "string" && PLACE_ID.test(value);
}

/** A published review id, `rev_<ulid>`. */
/**
 * The id a new place has once its `new_place` report is sent: `ocdb_` and the
 * feedback id (`fb_<ulid>`) the intake answered with, as the apply run makes it.
 */
export function newPlaceId(feedbackId: string): string {
  return `ocdb_${feedbackId.replace(/^fb_/, "")}`;
}

export function isReviewId(value: unknown): value is string {
  return typeof value === "string" && REVIEW_ID.test(value);
}

/** A published photo id, `pho_<ulid>`. */
export function isPhotoId(value: unknown): value is string {
  return typeof value === "string" && PHOTO_ID.test(value);
}

/** A contributor id as an app sends it: 16 to 128 characters of `A-Z a-z 0-9 _ -`. */
/**
 * The header a request's idempotency key travels in. The intake answers a
 * request it took before, with the same key, as it did the first time.
 */
export const IDEMPOTENCY_HEADER = "idempotency-key";

/** An idempotency key: 16 to 128 letters, digits, `_` and `-`. A UUID fits. */
export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value);
}

export function isContributor(value: unknown): value is string {
  return typeof value === "string" && CONTRIBUTOR.test(value);
}

export function isFactName(value: unknown): value is ReportFactName {
  return typeof value === "string" && Object.hasOwn(FACTS, value);
}

/** For opening hours that aren't OSM syntax, `is ` and the reason; otherwise null. */
function hoursReason(fact: string, value: unknown): string | null {
  if (fact !== "opening_hours" || typeof value !== "string" || value.length > 100) return null;
  const problem = openingHoursProblem(value);
  return problem === null ? null : `is ${problem}`;
}

export function isValidFactValue(fact: ReportFactName, value: unknown): value is FactValue {
  return FACTS[fact](value);
}

/** A valid fact value as it is stored: the operator trimmed, every other value as it is. */
function storedFactValue(fact: string, value: FactValue): FactValue {
  return fact === "operator" && typeof value === "string" ? value.trim() : value;
}

function checkText(value: unknown, field: string, errors: string[], required: boolean): string | undefined {
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string") {
    errors.push(`${field} must be a string`);
    return undefined;
  }
  if (value.length > MAX_TEXT_LENGTH) errors.push(`${field} must be at most ${MAX_TEXT_LENGTH} characters`);
  return value;
}

/**
 * A latitude or longitude rounded to 6 decimal places (about 11 cm), as the
 * SDK stores and sends it. Use it to keep the same value the queue holds.
 */
export function sdkCoordinate(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function checkLocation(value: unknown, errors: string[]): LatLon | undefined {
  if (!isObject(value)) {
    errors.push("location must be an object with lat and lon");
    return undefined;
  }
  const { lat, lon } = value;
  if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    errors.push("location.lat must be a number from -90 to 90");
  }
  if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    errors.push("location.lon must be a number from -180 to 180");
  }
  return typeof lat === "number" && typeof lon === "number"
    ? { lat: sdkCoordinate(lat), lon: sdkCoordinate(lon) }
    : undefined;
}

function checkReport(value: unknown, errors: string[]): ReportBody | undefined {
  if (!isObject(value)) {
    errors.push("report must be an object");
    return undefined;
  }
  const kind = value.kind;
  if (typeof kind !== "string" || !(REPORT_KINDS as readonly string[]).includes(kind)) {
    errors.push(`report.kind must be one of ${REPORT_KINDS.join(", ")}`);
    return undefined;
  }
  const out: ReportBody = { kind: kind as ReportKind };
  if (kind === "fact") {
    if (!isFactName(value.fact)) {
      errors.push(`report.fact must be one of ${Object.keys(FACTS).join(", ")}`);
    } else if (retiredFactProblem(value.fact) !== null) {
      errors.push(`report.fact ${retiredFactProblem(value.fact)}`);
    } else if (value.fact === "address") {
      const problems = addressProblems(value.value, "report.value");
      if (problems.length > 0) errors.push(...problems);
      else {
        out.fact = "address";
        out.value = trimmedAddress(value.value as PlaceAddress);
      }
    } else if (!isValidFactValue(value.fact, value.value)) {
      errors.push(`report.value ${hoursReason(value.fact, value.value) ?? `is not a valid value for ${value.fact}`}`);
    } else {
      out.fact = value.fact;
      out.value = storedFactValue(value.fact, value.value as FactValue);
    }
  } else if (kind === "contact") {
    if (!isContactFact(value.fact)) errors.push(`report.fact must be one of ${CONTACT_FACTS.join(", ")}`);
    else out.fact = value.fact;
    if (value.value !== undefined) errors.push("report.value is not allowed when report.kind is contact");
  } else if (kind === "doubt") {
    if (!isDoubtFact(value.fact)) errors.push("report.fact must be a fact other than a contact or the address (use the contact kind for those)");
    else if (retiredFactProblem(value.fact) !== null) errors.push(`report.fact ${retiredFactProblem(value.fact)}`);
    else out.fact = value.fact;
    if (value.value !== undefined) errors.push("report.value is not allowed when report.kind is doubt");
  } else if (kind === "clear") {
    if (!isFactName(value.fact)) errors.push(`report.fact must be one of ${Object.keys(FACTS).join(", ")}`);
    else if (retiredFactProblem(value.fact) !== null) errors.push(`report.fact ${retiredFactProblem(value.fact)}`);
    else out.fact = value.fact;
    if (value.value !== undefined) errors.push("report.value is not allowed when report.kind is clear");
  } else if (kind === "name" || kind === "description") {
    const max = kind === "name" ? MAX_NAME_LENGTH : MAX_DESCRIPTION_LENGTH;
    const text = value.value;
    if (value.fact !== undefined) errors.push("report.fact is only allowed when report.kind is fact, contact, doubt or clear");
    if (typeof text !== "string" || text.trim().length === 0 || text.length > max) {
      errors.push(`report.value must be the ${kind}, 1 to ${max} characters`);
    } else if (findContactDetails(text).length > 0) {
      errors.push(`report.value must not hold an email address, phone number or link`);
    } else {
      out.value = text.trim();
    }
  } else if (value.fact !== undefined || value.value !== undefined) {
    errors.push("report.fact and report.value are only allowed when report.kind is fact, name or description, and report.fact on contact, doubt or clear");
  }
  if (kind === "commons_mismatch") {
    const file = value.file;
    if (typeof file !== "string" || file.trim().length === 0 || codePoints(file) > MAX_COMMONS_FILE_LENGTH || /[\u0000-\u001f\u007f]/.test(file)) {
      errors.push(`report.file must be the Commons file name, 1 to ${MAX_COMMONS_FILE_LENGTH} characters on one line`);
    } else if (!isCommonsFileName(file.trim())) {
      errors.push("report.file must be a Commons file name with its extension, without a File: prefix, markup, a link or an email address");
    } else out.file = file.trim();
  } else if (value.file !== undefined) {
    errors.push("report.file is only allowed when report.kind is commons_mismatch");
  }
  if (value.first_hand !== undefined) {
    if (!(FIRST_HAND_KINDS as readonly string[]).includes(kind)) {
      errors.push(`report.first_hand is only allowed when report.kind is ${FIRST_HAND_KINDS.slice(0, -1).join(", ")} or ${FIRST_HAND_KINDS.at(-1)}`);
    }
    else if (!(FIRST_HAND as readonly unknown[]).includes(value.first_hand)) errors.push("report.first_hand must be seen_nearby or says_so, or left out");
    else out.first_hand = value.first_hand as FirstHand;
  }
  if (value.source !== undefined) {
    if (!(SOURCE_KINDS as readonly string[]).includes(kind)) errors.push("report.source is only allowed when report.kind is fact, closed or remove");
    else if (evidenceLinkProblem(value.source) !== null) {
      errors.push(`report.source must be an https address on a public website, up to ${MAX_SOURCE_LENGTH} characters`);
    } else out.source = value.source as string;
  }
  const note = checkText(value.note, "report.note", errors, false);
  if (note !== undefined) out.note = note;
  if (value.name !== undefined) {
    if (kind !== "new_place") errors.push("report.name is only allowed when report.kind is new_place");
    else {
      const name = checkNewPlaceName(value.name, errors);
      if (name !== undefined) out.name = name;
    }
  }
  if (kind === "kind" && value.place_kind === undefined) {
    errors.push("report.place_kind is required when report.kind is kind");
  }
  if (value.place_kind !== undefined) {
    if (kind !== "new_place" && kind !== "kind") errors.push("report.place_kind is only allowed when report.kind is new_place or kind");
    else if (typeof value.place_kind !== "string" || !KIND_CODE.test(value.place_kind)) {
      errors.push("report.place_kind must be a kind code from data/schema/kinds.json");
    } else out.place_kind = value.place_kind;
  }
  if (kind === "remove") {
    if (typeof value.reason !== "string" || !(NEW_PLACE_REPORT_REASONS as readonly string[]).includes(value.reason)) {
      errors.push(`report.reason must be one of ${NEW_PLACE_REPORT_REASONS.join(", ")}`);
    } else out.reason = value.reason as NewPlaceReportReason;
  } else if (kind === "contact") {
    if (typeof value.reason !== "string" || !(CONTACT_REPORT_REASONS as readonly string[]).includes(value.reason)) {
      errors.push(`report.reason must be one of ${CONTACT_REPORT_REASONS.join(", ")}`);
    } else out.reason = value.reason as ContactReportReason;
  } else if (value.reason !== undefined) {
    errors.push("report.reason is only allowed when report.kind is remove or contact");
  }
  if (value.contacts !== undefined) {
    if (kind !== "new_place") errors.push("report.contacts is only allowed when report.kind is new_place");
    else {
      const contacts = checkContacts(value.contacts, errors);
      if (contacts) out.contacts = contacts;
    }
  }
  if (value.address !== undefined) {
    if (kind !== "new_place") errors.push("report.address is only allowed when report.kind is new_place");
    else {
      const problems = addressProblems(value.address, "report.address");
      if (problems.length > 0) errors.push(...problems);
      else out.address = trimmedAddress(value.address as PlaceAddress);
    }
  }
  if (value.description !== undefined) {
    if (kind !== "new_place") errors.push("report.description is only allowed when report.kind is new_place");
    else {
      const text = value.description;
      if (typeof text !== "string" || text.trim().length === 0 || text.length > MAX_DESCRIPTION_LENGTH) {
        errors.push(`report.description must be the description, 1 to ${MAX_DESCRIPTION_LENGTH} characters`);
      } else if (findContactDetails(text).length > 0) {
        errors.push("report.description must not hold an email address, phone number or link");
      } else out.description = text.trim();
    }
  }
  if (value.fee !== undefined) {
    if (kind !== "new_place") errors.push("report.fee is only allowed when report.kind is new_place");
    else if (!FACTS.fee(value.fee)) errors.push("report.fee is not a valid value for fee");
    else out.fee = value.fee as FeeValue;
  }
  return out;
}

/** A new place's name, checked as a `name` report's value is, then with the text checks. */
function checkNewPlaceName(value: unknown, errors: string[]): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > MAX_NAME_LENGTH) {
    errors.push(`report.name must be the name, 1 to ${MAX_NAME_LENGTH} characters`);
    return undefined;
  }
  if (findContactDetails(value).length > 0) {
    errors.push("report.name must not hold an email address, phone number or link");
    return undefined;
  }
  const problem = textProblem(tidyName(value));
  if (problem) {
    errors.push(`report.name must pass the text checks (${problem})`);
    return undefined;
  }
  return value.trim();
}

const NEW_PLACE_CONTACTS = ["phone", "website", "email"] as const;

function checkContacts(value: unknown, errors: string[]): NewPlaceContacts | undefined {
  const names = isObject(value) ? Object.keys(value) : [];
  if (!isObject(value) || names.some((name) => !(NEW_PLACE_CONTACTS as readonly string[]).includes(name))) {
    errors.push("report.contacts may hold only phone, website and email");
    return undefined;
  }
  if (names.length === 0) {
    errors.push("report.contacts must hold at least one of phone, website and email");
    return undefined;
  }
  const out: NewPlaceContacts = {};
  for (const name of NEW_PLACE_CONTACTS) {
    if (value[name] === undefined) continue;
    if (!FACTS[name](value[name])) errors.push(`report.contacts.${name} is not a valid value for ${name}`);
    else out[name] = value[name] as string;
  }
  return out;
}

/**
 * The latest day a traveller can have reached, as `YYYY-MM-DD`: the day
 * already started somewhere (UTC+14). A traveller's visit is their local date,
 * so one ahead of UTC can report today, and this month, from their first hour,
 * while the intake's clock is on UTC.
 */
function latestLocalDate(now: Date): string {
  return new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);
}

function checkReview(value: unknown, errors: string[], now: Date): ReviewBody | undefined {
  if (!isObject(value)) {
    errors.push("review must be an object");
    return undefined;
  }
  const { stars, visited } = value;
  if (typeof stars !== "number" || !Number.isInteger(stars) || stars < 1 || stars > 5) {
    errors.push("review.stars must be a whole number from 1 to 5");
  }
  const text = checkText(value.text ?? "", "review.text", errors, true);
  if (typeof visited !== "string" || !YEAR_MONTH.test(visited)) {
    errors.push("review.visited must be YYYY-MM");
  } else if (visited > latestLocalDate(now).slice(0, 7)) {
    errors.push("review.visited must not be in the future");
  }
  if (value.visited_nearby !== undefined && value.visited_nearby !== true) {
    errors.push("review.visited_nearby must be true, or left out");
  }
  return {
    stars: stars as ReviewBody["stars"],
    text: text ?? "",
    visited: visited as string,
    ...(value.visited_nearby === true ? { visited_nearby: true as const } : {}),
  };
}

function checkReviewReport(value: unknown, errors: string[]): ReviewReportBody | undefined {
  if (!isObject(value)) {
    errors.push("review_report must be an object");
    return undefined;
  }
  if (!isReviewId(value.review)) errors.push("review_report.review must be a review id (rev_<ulid>)");
  if (typeof value.reason !== "string" || !(REVIEW_REPORT_REASONS as readonly string[]).includes(value.reason)) {
    errors.push(`review_report.reason must be one of ${REVIEW_REPORT_REASONS.join(", ")}`);
  }
  return { review: value.review as string, reason: value.reason as ReviewReportReason };
}

function checkPhotoReport(value: unknown, errors: string[]): PhotoReportBody | undefined {
  if (!isObject(value)) {
    errors.push("photo_report must be an object");
    return undefined;
  }
  if (!isPhotoId(value.photo)) errors.push("photo_report.photo must be a photo id (pho_<ulid>)");
  if (typeof value.reason !== "string" || !(PHOTO_REPORT_REASONS as readonly string[]).includes(value.reason)) {
    errors.push(`photo_report.reason must be one of ${PHOTO_REPORT_REASONS.join(", ")}`);
  }
  return { photo: value.photo as string, reason: value.reason as PhotoReportReason };
}

function checkPhotoRemoval(value: unknown, errors: string[]): PhotoRemovalBody | undefined {
  if (!isObject(value)) {
    errors.push("photo_removal must be an object");
    return undefined;
  }
  for (const key of Object.keys(value)) if (key !== "photo") errors.push(`unknown field photo_removal.${key}`);
  if (!isPhotoId(value.photo)) errors.push("photo_removal.photo must be a photo id (pho_<ulid>)");
  return { photo: value.photo as string };
}

const PHOTO_VOTE_VALUES: readonly string[] = ["helpful", "not_helpful", "none"];

function checkPhotoVote(value: unknown, errors: string[]): PhotoVoteBody | undefined {
  if (!isObject(value)) {
    errors.push("photo_vote must be an object");
    return undefined;
  }
  const before = errors.length;
  for (const key of Object.keys(value)) if (!["photo", "commons", "vote", "helpful"].includes(key)) errors.push(`unknown field photo_vote.${key}`);
  if (value.photo !== undefined && value.commons !== undefined) errors.push("photo_vote takes photo or commons, not both");
  else if (value.photo === undefined && value.commons === undefined) errors.push("photo_vote needs photo or commons");
  else if (value.photo !== undefined && !isPhotoId(value.photo)) errors.push("photo_vote.photo must be a photo id (pho_<ulid>)");
  else if (value.commons !== undefined && !isCommonsFileName(value.commons)) errors.push("photo_vote.commons must be a Commons file name, without File:");
  // An older SDK sends helpful: true or false, read as helpful or none.
  let vote: unknown = value.vote;
  if (value.helpful !== undefined) {
    if (value.vote !== undefined) errors.push("photo_vote takes vote or helpful, not both");
    else if (typeof value.helpful !== "boolean") errors.push("photo_vote.helpful must be true or false");
    else vote = value.helpful ? "helpful" : "none";
  } else if (typeof vote !== "string" || !PHOTO_VOTE_VALUES.includes(vote)) {
    errors.push("photo_vote.vote must be helpful, not_helpful or none");
  }
  if (errors.length > before) return undefined;
  const target = value.photo !== undefined ? { photo: value.photo as string } : { commons: value.commons as string };
  return { ...target, vote: vote as PhotoVoteValue };
}

function checkPhotoHero(value: unknown, errors: string[]): PhotoHeroBody | undefined {
  if (!isObject(value)) {
    errors.push("photo_hero must be an object");
    return undefined;
  }
  const before = errors.length;
  for (const key of Object.keys(value)) if (!["photo", "commons", "none"].includes(key)) errors.push(`unknown field photo_hero.${key}`);
  const given = ["photo", "commons", "none"].filter((k) => value[k] !== undefined);
  if (given.length === 0) errors.push("photo_hero needs one of photo, commons or none");
  else if (given.length > 1) errors.push("photo_hero takes one of photo, commons or none");
  else if (value.photo !== undefined && !isPhotoId(value.photo)) errors.push("photo_hero.photo must be a photo id (pho_<ulid>)");
  else if (value.commons !== undefined && !isCommonsFileName(value.commons)) errors.push("photo_hero.commons must be a Commons file name, without File:");
  else if (value.none !== undefined && value.none !== true) errors.push("photo_hero.none must be true");
  if (errors.length > before) return undefined;
  return value.photo !== undefined ? { photo: value.photo as string } : value.commons !== undefined ? { commons: value.commons as string } : { none: true };
}

/** The problem with a photo's caption as sent, or null: a string on one line of at most `MAX_PHOTO_CAPTION_LENGTH` characters. */
export function photoCaptionProblem(caption: unknown): string | null {
  if (typeof caption !== "string") return "must be a string";
  if (caption.trim().length === 0) return "must not be empty";
  if (caption.length > MAX_PHOTO_CAPTION_LENGTH) return `must be at most ${MAX_PHOTO_CAPTION_LENGTH} characters`;
  if (/[\r\n\u2028\u2029]/.test(caption)) return "must be one line";
  return null;
}

/**
 * The problem with a photo's `taken` month as sent, or null: `YYYY-MM`, from
 * `EARLIEST_PHOTO_TAKEN` to the month already started somewhere (UTC+14).
 */
export function photoTakenProblem(taken: unknown, now: Date): string | null {
  if (typeof taken !== "string" || !YEAR_MONTH.test(taken)) return "must be YYYY-MM";
  if (taken > latestLocalDate(now).slice(0, 7)) return "must not be in the future";
  if (taken < EARLIEST_PHOTO_TAKEN) return `must not be before ${EARLIEST_PHOTO_TAKEN}`;
  return null;
}

/**
 * The month a photo was taken, `YYYY-MM`, for a photo's `taken`. Takes the
 * Exif `DateTimeOriginal` text (`2026:11:03 14:22:01`), an ISO date or a
 * `Date`. Undefined when the value is missing, can't be read, or names a month
 * `photoTakenProblem` refuses (before 1990 or in the future), so the photo is
 * sent without one.
 */
export function photoTakenMonth(value: string | Date | null | undefined, now: Date = new Date()): string | undefined {
  let month: string | undefined;
  // A Date is read in the phone's own time zone, as Exif text is.
  if (value instanceof Date) month = Number.isNaN(value.getTime()) ? undefined : `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}`;
  else if (typeof value === "string") {
    const match = /^\s*(\d{4})[:-](\d{2})/.exec(value);
    month = match ? `${match[1]}-${match[2]}` : undefined;
  }
  return month !== undefined && photoTakenProblem(month, now) === null ? month : undefined;
}

function checkPhotoFiles(value: unknown, errors: string[], now: Date): PhotoFiles | undefined {
  if (!isObject(value)) {
    errors.push("photo must be an object");
    return undefined;
  }
  const { full_sha256, full_bytes, thumb_sha256, thumb_bytes, focus, caption, taken } = value;
  for (const key of Object.keys(value)) {
    if (!["full_sha256", "full_bytes", "thumb_sha256", "thumb_bytes", "focus", "caption", "taken"].includes(key)) errors.push(`unknown field photo.${key}`);
  }
  if (focus !== undefined && !isPhotoFocus(focus)) errors.push("photo.focus must be an object with only x and y, each a number from 0 to 1 with at most 3 decimal places");
  const captionProblem = caption === undefined ? null : photoCaptionProblem(caption);
  if (captionProblem) errors.push(`photo.caption ${captionProblem}`);
  const takenProblem = taken === undefined ? null : photoTakenProblem(taken, now);
  if (takenProblem) errors.push(`photo.taken ${takenProblem}`);
  if (typeof full_sha256 !== "string" || !SHA256.test(full_sha256)) errors.push("photo.full_sha256 must be a lower case hex SHA-256");
  if (typeof thumb_sha256 !== "string" || !SHA256.test(thumb_sha256)) errors.push("photo.thumb_sha256 must be a lower case hex SHA-256");
  if (!Number.isInteger(full_bytes) || (full_bytes as number) < 1 || (full_bytes as number) > MAX_PHOTO_BYTES) {
    errors.push(`photo.full_bytes must be a whole number from 1 to ${MAX_PHOTO_BYTES}`);
  }
  if (!Number.isInteger(thumb_bytes) || (thumb_bytes as number) < 1 || (thumb_bytes as number) > MAX_THUMB_BYTES) {
    errors.push(`photo.thumb_bytes must be a whole number from 1 to ${MAX_THUMB_BYTES}`);
  }
  return {
    full_sha256: full_sha256 as string,
    full_bytes: full_bytes as number,
    thumb_sha256: thumb_sha256 as string,
    thumb_bytes: thumb_bytes as number,
    ...(isPhotoFocus(focus) ? { focus: { x: focus.x, y: focus.y } } : {}),
    ...(typeof caption === "string" && captionProblem === null ? { caption } : {}),
    ...(typeof taken === "string" && takenProblem === null ? { taken } : {}),
  };
}

/** True for a photo focus: an object with only `x` and `y`, each a number from 0 to 1 with at most 3 decimal places. */
export function isPhotoFocus(value: unknown): value is PhotoFocus {
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("x") || !keys.includes("y")) return false;
  return [value.x, value.y].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1 && Math.round(n * 1000) / 1000 === n);
}

function checkCheck(value: unknown, errors: string[], now: Date): CheckBody | undefined {
  if (!isObject(value)) {
    errors.push("check must be an object");
    return undefined;
  }
  const { visited, still_there, nearby } = value;
  if (typeof visited !== "string" || !isValidDate(visited)) errors.push("check.visited must be YYYY-MM-DD");
  else if (visited > latestLocalDate(now)) errors.push("check.visited must not be in the future");
  if (typeof still_there !== "boolean") errors.push("check.still_there must be true or false");
  if (nearby !== undefined && nearby !== true) errors.push("check.nearby must be true, or left out");
  return { visited: visited as string, still_there: still_there as boolean, ...(nearby === true ? { nearby: true as const } : {}) };
}

/**
 * Validates an incoming submission against the SPEC schema. On success the
 * returned value holds only the known fields, so anything extra an app sent
 * is never stored. `type: "fee"` is refused with `FEE_RETIRED`. A review's or
 * check's `visited` must not be after the day already started somewhere
 * (UTC+14) at `now`.
 */
/** Characters some readers take as the end of a line, though JSON and the control character checks let them through. */
const LINE_BREAKS = /[\u0085\u2028\u2029]/;
/** A surrogate code unit with no partner. In unicode mode a pair is one code point above U+FFFF, so only a lone one matches. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

/** Whether `text` holds a surrogate with no partner, which is not text and has no UTF-8 form. */
export function hasLoneSurrogate(text: string): boolean {
  return LONE_SURROGATE.test(text);
}
/** Fields that may run over several lines. Every other text in a submission must be on one line. */
const MULTI_LINE_FIELDS = new Set(["note", "text", "description"]);

/**
 * A problem for each text in `value` that is not well formed (it holds a
 * surrogate with no partner), and for each text that holds U+0085, U+2028 or
 * U+2029 and must be on one line: everything but notes, review text and
 * descriptions (a description report's value among them).
 */
function lineBreakProblems(value: unknown, path: string, out: string[] = [], multiLine = false): string[] {
  if (typeof value === "string") {
    if (hasLoneSurrogate(value)) out.push(`${path} must be well formed text`);
    else if (!multiLine && LINE_BREAKS.test(value)) out.push(`${path} must be on one line`);
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => lineBreakProblems(v, `${path}[${i}]`, out));
  } else if (isObject(value)) {
    const descriptionReport = path === "report" && value.kind === "description";
    for (const [key, v] of Object.entries(value)) {
      lineBreakProblems(v, path === "" ? key : `${path}.${key}`, out, MULTI_LINE_FIELDS.has(key) || (descriptionReport && key === "value"));
    }
  }
  return out;
}

export function validateSubmission(input: unknown, now: Date = new Date()): ValidationResult {
  const errors: string[] = [];
  if (!isObject(input)) return { ok: false, errors: ["body must be a JSON object"] };

  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEYS.has(key)) errors.push(`unknown field ${key}`);
  }

  const type = input.type;
  if (type === "fee") return { ok: false, errors: [FEE_RETIRED] };
  if (typeof type !== "string" || !ALL_TYPES.includes(type)) {
    errors.push(`type must be one of ${ALL_TYPES.join(", ")}`);
    return { ok: false, errors };
  }
  if ((OWNER_TYPES as readonly string[]).includes(type)) return validateOwner(input, type as OwnerSubmission["type"]);
  for (const other of ["report", "review", "check", "review_report", "photo", "photo_report", "photo_removal", "photo_vote", "photo_hero", "terms_accepted", "token", "owner", "claim", "listing", "update"]) {
    if (other !== type && !(other === "token" && type === "photo_hero") && input[other] !== undefined) errors.push(`${other} is not allowed when type is ${type}`);
  }

  if (input.consent !== true) errors.push("consent must be true");

  const device = input.device;
  if (typeof device !== "string" || !UUID.test(device)) errors.push("device must be a UUID");

  const appVersion = input.app_version;
  if (typeof appVersion !== "string" || appVersion.length === 0 || appVersion.length > MAX_APP_VERSION_LENGTH) {
    errors.push(`app_version must be a string of 1 to ${MAX_APP_VERSION_LENGTH} characters`);
  }

  const contributor = input.contributor;
  if (contributor !== undefined && !isContributor(contributor)) {
    errors.push("contributor must be 16 to 128 characters of letters, digits, _ and -");
  }

  const place = input.place;
  if (place !== null && !isPlaceId(place)) errors.push("place must be an Open Camping DB id (ocdb_<ulid>) or null");

  const location = input.location === undefined ? undefined : checkLocation(input.location, errors);

  const base = {
    place: place as string | null,
    device: device as string,
    ...(contributor !== undefined ? { contributor: contributor as string } : {}),
    app_version: appVersion as string,
    consent: true as const,
    ...(location ? { location } : {}),
  };

  let value: FeedbackSubmission | undefined;
  if ((type === "photo" || type === "photo_erasure" || type === "photo_removal" || type === "photo_vote" || type === "review_erasure") && contributor === undefined) {
    errors.push(`contributor is required for a ${type}`);
  }
  const contributorProof = input.contributor_proof;
  if (contributorProof !== undefined) {
    if (type !== "photo_erasure" && type !== "photo_removal" && type !== "review_erasure" && type !== "review") errors.push(`contributor_proof is not allowed when type is ${type}`);
    else if (typeof contributorProof !== "string" || contributorProof.length > MAX_PROOF_LENGTH || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(contributorProof)) {
      errors.push("contributor_proof must be a proof token from the app's server (<payload>.<signature>, base64url)");
    }
  }
  const proofField = typeof contributorProof === "string" ? { contributor_proof: contributorProof } : {};
  if (type === "photo_erasure") {
    if (place !== null) errors.push("place must be null for a photo_erasure");
    if (input.location !== undefined) errors.push("location is not allowed on a photo_erasure");
    value = { ...base, place: null, type: "photo_erasure", ...proofField };
  } else if (type === "review_erasure") {
    if (place !== null) errors.push("place must be null for a review_erasure");
    if (input.location !== undefined) errors.push("location is not allowed on a review_erasure");
    value = { ...base, place: null, type: "review_erasure", ...proofField };
  } else if (type === "report") {
    const report = checkReport(input.report, errors);
    if (report) {
      const isNew = report.kind === "new_place";
      if (isNew && place !== null) errors.push("place must be null for a new_place report");
      if (isNew && input.location === undefined) errors.push("location is required for a new_place report");
      if (!isNew && place === null) errors.push("place is required unless report.kind is new_place");
      if (input.location !== undefined && report.kind !== "new_place" && report.kind !== "wrong_location") {
        errors.push("location is only allowed on new_place and wrong_location reports");
      }
      value = { ...base, type: "report", report };
    }
  } else {
    if (place === null) errors.push(`place is required for a ${type}`);
    if (input.location !== undefined) errors.push(`location is not allowed on a ${type}`);
    if (type === "review") {
      const review = checkReview(input.review, errors, now);
      if (review) value = { ...base, place: place as string, type: "review", review, ...proofField };
    } else if (type === "review_report") {
      const reviewReport = checkReviewReport(input.review_report, errors);
      if (reviewReport) value = { ...base, place: place as string, type: "review_report", review_report: reviewReport };
    } else if (type === "photo") {
      const photo = checkPhotoFiles(input.photo, errors, now);
      if (photo) value = { ...base, place: place as string, type: "photo", photo };
    } else if (type === "photo_report") {
      const photoReport = checkPhotoReport(input.photo_report, errors);
      if (photoReport) value = { ...base, place: place as string, type: "photo_report", photo_report: photoReport };
    } else if (type === "photo_removal") {
      const removal = checkPhotoRemoval(input.photo_removal, errors);
      if (removal) value = { ...base, place: place as string, type: "photo_removal", photo_removal: removal, ...proofField };
    } else if (type === "photo_vote") {
      const vote = checkPhotoVote(input.photo_vote, errors);
      if (vote) value = { ...base, place: place as string, type: "photo_vote", photo_vote: vote };
    } else if (type === "photo_hero") {
      if (typeof input.token !== "string" || !TOKEN.test(input.token)) errors.push("token must be the 43 character token from the claim");
      const hero = checkPhotoHero(input.photo_hero, errors);
      if (hero && typeof input.token === "string") value = { ...base, place: place as string, type: "photo_hero", token: input.token, photo_hero: hero };
    } else if (type === "withdraw") {
      value = { ...base, place: place as string, type: "withdraw" };
    } else {
      const check = checkCheck(input.check, errors, now);
      if (check) value = { ...base, place: place as string, type: "check", check };
    }
  }

  if (value) errors.push(...lineBreakProblems(value, ""));
  if (errors.length > 0 || !value) return { ok: false, errors };
  return { ok: true, value };
}

function checkOwnerContact(value: unknown, errors: string[]): OwnerContact | undefined {
  if (!isObject(value)) {
    errors.push("owner must be an object with name and email");
    return undefined;
  }
  const { name, email } = value;
  if (typeof name !== "string" || name.trim().length === 0 || name.length > 100) {
    errors.push("owner.name must be 1 to 100 characters");
  }
  if (typeof email !== "string" || email.length > 254 || !EMAIL.test(email)) {
    errors.push("owner.email must be an email address");
  }
  return { name: String(name ?? "").trim(), email: String(email ?? "").trim() };
}

/** An https URL on a public host name. IP addresses and local names are refused. */
export function isPublicHttpsUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 500) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // A name may end in one dot (`localhost.`), which means the same name: drop it before the checks.
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (!host.includes(".") || /\.(local|localhost|internal|home|lan)$/.test(host)) return false;
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return false;
  return true;
}

/** Longest source link a fact report may carry. */
export const MAX_SOURCE_LENGTH = 500;

/**
 * A website's host as Open Camping DB compares hosts: lower case, without
 * final dots or a leading `www.`. `https://WWW.Example.org./camp` is
 * `example.org`. Throws for text that is not a URL.
 */
export function websiteHost(url: string | URL): string {
  return (typeof url === "string" ? new URL(url) : url).hostname
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
}

/**
 * What is wrong with a fact report's source link, or null when it passes: an
 * https address on a public host that is a `.gov.au` host (any name ending in
 * `.gov.au`) or the host of `website`, the place's website on record, with or
 * without `www.`. Any other host, a subdomain of the website's host included,
 * fails. Apps can run it with the place's released `website` before sending.
 */
export function sourceLinkProblem(source: unknown, website: unknown): string | null {
  if (!isPublicHttpsUrl(source)) return "must be an https address on a public website";
  const host = websiteHost(source);
  if (host.endsWith(".gov.au")) return null;
  if (isPublicHttpsUrl(website) && websiteHost(website) === host) return null;
  return "must be on a .gov.au host or the place's own website";
}

/**
 * What is wrong with the evidence link on a `closed` or `remove` report, or
 * null when it passes: an https address on a public host, of any name, up to
 * `MAX_SOURCE_LENGTH` characters. The intake looks it up in URLhaus and holds
 * the report for a person when it is listed or cannot be checked. The link
 * is shown to whoever decides the report and never counts as a source on its
 * own. Apps can run it before sending.
 */
export function evidenceLinkProblem(source: unknown): string | null {
  if (typeof source === "string" && source.length > MAX_SOURCE_LENGTH) return `must be up to ${MAX_SOURCE_LENGTH} characters`;
  return isPublicHttpsUrl(source) ? null : "must be an https address on a public website";
}

/** Whether `host` is `domain` or one of its subdomains. */
const onHost = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/**
 * The link and spam checks a contact fact or the address must pass before it
 * is published without a person: what is wrong with it, or null when it
 * passes. A website or social page is an https address on a public host that
 * is not a link shortener, and a social page is on its own network's host
 * (facebook.com or fb.com, instagram.com, tiktok.com, x.com or twitter.com, or
 * a subdomain of one). A phone or email passes the `FACTS` check, and an
 * address passes `addressProblems`, whose text fields get the text checks.
 * Apps can run it before sending; a contact that fails still goes to a person.
 */
export function contactProblem(fact: ContactFactName, value: unknown): string | null {
  if (fact === "address") {
    const problems = addressProblems(value);
    return problems.length > 0 ? problems[0]! : null;
  }
  if (!FACTS[fact](value)) return `not a valid value for ${fact}`;
  if (fact === "phone" || fact === "phone_2" || fact === "email") return null;
  if (!isPublicHttpsUrl(value)) return "must be an https address on a public website";
  // A final dot names the same host.
  const host = new URL(value).hostname.toLowerCase().replace(/\.$/, "");
  if (LINK_SHORTENERS.some((s) => onHost(host, s))) return "must not be a link shortener";
  if (fact === "website") return null;
  const hosts = SOCIAL_HOSTS[fact];
  return hosts.some((h) => onHost(host, h)) ? null : `must be on ${hosts.join(" or ")}`;
}

/** Whether a fact is one a `doubt` report may name: a reportable fact that is not a contact or the address. */
export function isDoubtFact(value: unknown): value is DoubtFactName {
  return isFactName(value) && !isContactFact(value);
}

/** Whether a fact is one of the contact facts or the address. */
export function isContactFact(value: unknown): value is ContactFactName {
  return typeof value === "string" && (CONTACT_FACTS as readonly string[]).includes(value);
}

function checkOwnerFacts(value: unknown, field: string, errors: string[]): OwnerFacts {
  const out: Record<string, FactValue> = {};
  if (!isObject(value)) {
    errors.push(`${field} must be an object`);
    return out;
  }
  for (const [name, v] of Object.entries(value)) {
    const valid = Object.hasOwn(OWNER_FACTS, name) ? OWNER_FACTS[name as OwnerFactName] : undefined;
    if (retiredFactProblem(name) !== null) errors.push(`${field}.${retiredFactProblem(name)}`);
    else if (!valid) errors.push(`${field}.${name} is not a fact an owner can set`);
    else if (!valid(v)) errors.push(`${field}.${name} ${hoursReason(name, v) ?? "is not a valid value"}`);
    else out[name] = storedFactValue(name, v as FactValue);
  }
  return out as OwnerFacts;
}

function checkDescription(value: unknown, field: string, errors: string[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > MAX_DESCRIPTION_LENGTH) {
    errors.push(`${field} must be text of at most ${MAX_DESCRIPTION_LENGTH} characters`);
    return undefined;
  }
  if (findContactDetails(value).length > 0) {
    errors.push(`${field} must not hold an email address, phone number or link: use the phone, website and booking_url fields`);
  }
  return value;
}

function checkName(value: unknown, field: string, errors: string[]): string | undefined {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 100) {
    errors.push(`${field} must be 1 to 100 characters`);
    return undefined;
  }
  return value.trim();
}

const UPDATE_KEYS = ["facts", "description", "status", "reopens", "name", "location"];

function checkUpdate(value: unknown, errors: string[]): OwnerUpdate | undefined {
  if (!isObject(value)) {
    errors.push("update must be an object");
    return undefined;
  }
  const out: OwnerUpdate = {};
  for (const key of Object.keys(value)) if (!UPDATE_KEYS.includes(key)) errors.push(`unknown field update.${key}`);
  if (Object.keys(value).length === 0) errors.push("update must change something");
  if (value.facts !== undefined) out.facts = checkOwnerFacts(value.facts, "update.facts", errors);
  const description = checkDescription(value.description, "update.description", errors);
  if (description !== undefined) out.description = description;
  if (value.status !== undefined) {
    if (value.status === "open" || value.status === "temporarily_closed") out.status = value.status;
    else errors.push("update.status must be open or temporarily_closed");
  }
  if (value.status === "temporarily_closed" && value.reopens === undefined) {
    errors.push("update.reopens is required when status is temporarily_closed");
  }
  if (value.reopens !== undefined) {
    if (value.status !== "temporarily_closed") errors.push("update.reopens is only allowed with status temporarily_closed");
    else if (typeof value.reopens !== "string" || !isValidDate(value.reopens)) errors.push("update.reopens must be YYYY-MM-DD");
    else out.reopens = value.reopens;
  }
  if (value.name !== undefined) {
    const name = checkName(value.name, "update.name", errors);
    if (name !== undefined) out.name = name;
  }
  if (value.location !== undefined) {
    const location = checkLocation(value.location, errors);
    if (location) out.location = location;
  }
  return out;
}

const OWNER_FIELDS: Record<OwnerSubmission["type"], string[]> = {
  owner_claim: ["owner", "claim"],
  owner_listing: ["owner", "claim", "listing", "location"],
  owner_update: ["token", "update"],
};

/** Validates the three owner submission types (SPEC "Owners"). */
function validateOwner(input: Record<string, unknown>, type: OwnerSubmission["type"]): ValidationResult {
  const errors: string[] = [];
  for (const key of ["report", "review", "check", "review_report", "photo", "photo_report", "photo_removal", "photo_vote", "photo_hero", "contributor", "contributor_proof", "token", "owner", "claim", "listing", "update", "location"]) {
    if (input[key] !== undefined && !OWNER_FIELDS[type].includes(key)) errors.push(`${key} is not allowed when type is ${type}`);
  }
  if (input.terms_accepted !== true) errors.push("terms_accepted must be true");
  const device = input.device;
  if (typeof device !== "string" || !UUID.test(device)) errors.push("device must be a UUID");
  const appVersion = input.app_version;
  if (typeof appVersion !== "string" || appVersion.length === 0 || appVersion.length > MAX_APP_VERSION_LENGTH) {
    errors.push(`app_version must be a string of 1 to ${MAX_APP_VERSION_LENGTH} characters`);
  }
  const base = { device: device as string, app_version: appVersion as string, terms_accepted: true as const };

  let value: OwnerSubmission | undefined;
  if (type === "owner_update") {
    if (!isPlaceId(input.place)) errors.push("place is required: an Open Camping DB id (ocdb_<ulid>)");
    if (typeof input.token !== "string" || !TOKEN.test(input.token)) {
      errors.push("token must be the 43 character token from the claim");
    }
    const update = checkUpdate(input.update, errors);
    if (update) value = { ...base, type, place: input.place as string, token: input.token as string, update };
  } else {
    const owner = checkOwnerContact(input.owner, errors);
    const claimInput = isObject(input.claim) ? input.claim : {};
    if (!isPublicHttpsUrl(claimInput.proof_url)) {
      errors.push("claim.proof_url must be an https address on a public website, up to 500 characters");
    }
    const claim = { proof_url: claimInput.proof_url as string };
    if (type === "owner_claim") {
      if (!isPlaceId(input.place)) errors.push("place is required: an Open Camping DB id (ocdb_<ulid>)");
      if (owner) value = { ...base, type, place: input.place as string, owner, claim };
    } else {
      if (input.place !== null) errors.push("place must be null for an owner_listing");
      if (input.location === undefined) errors.push("location is required for an owner_listing");
      const location = input.location === undefined ? undefined : checkLocation(input.location, errors);
      const listingInput = isObject(input.listing) ? input.listing : undefined;
      if (!listingInput) errors.push("listing must be an object");
      const name = checkName(listingInput?.name, "listing.name", errors);
      const description = checkDescription(listingInput?.description, "listing.description", errors);
      const facts = checkOwnerFacts(listingInput?.facts ?? {}, "listing.facts", errors);
      if (facts.booking_url === undefined && facts.phone === undefined) {
        errors.push("listing.facts needs a booking_url or phone so guests can book with the owner");
      }
      if (owner && location && name !== undefined) {
        const listing = { name, ...(description !== undefined ? { description } : {}), facts };
        value = { ...base, type, place: null, location, owner, claim, listing };
      }
    }
  }
  if (value) errors.push(...lineBreakProblems(value, ""));
  if (errors.length > 0 || !value) return { ok: false, errors };
  return { ok: true, value };
}
