import { SEND_TIME_BUDGET_MS } from "@opencampingdb/apply/contact-checks";
import {
  isJpeg,
  jpegMetadata,
  isOwnerSubmission,
  MAX_PHOTO_BYTES,
  MAX_THUMB_BYTES,
  stripContactDetails,
  validateSubmission,
  formatSubmissionPhones,
  type FeedbackSubmission,
  type NewPlaceReportReason,
  type OwnerSubmission,
  type PhotoSubmission,
  type SafeSearchRatings,
  type StoredFeedback,
  type StoredOwnerSubmission,
  isPlaceId,
  isDoubtFact,
  isFactName,
  isValidFactValue,
  FEE_RETIRED,
  isFeedbackId,
  isPhotoId,
  isContributor,
  PHOTO_HELD_REASONS,
  MAX_PROGRESS_IDS,
  isProofPublicKey,
  verifyContributorProof,
  REPORT_KINDS,
  sourceLinkProblem,
  newPlaceId,
  type ReportKind,
} from "@opencampingdb/feedback";
import { placeOf, PROGRESS_UPDATE_STATES, type PhotoProgressUpdate, type ProgressUpdate } from "@opencampingdb/apply/progress-update";
import { withRequestLog } from "./requestlog.js";
import { AttestError, verifyAssertion, verifyAttestation, type AttestedKey, type IosConfig } from "./appattest.js";
import { refuse, type RefusalBody } from "./refusal.js";
import { HUMAN_CHECK_HEADER, humanCheckAllows, parseHumanCheck, verifyHumanCheck, type HumanCheckConfig, type HumanCheckResult } from "./humancheck.js";
import { fromBase64, hex, sha256, toBase64, toBase64Url } from "./bytes.js";
import { CONTENTS_READ, GitHubApp, type Fetch, type GitHubAppConfig } from "./github.js";
import type { MajorRoads } from "@opencampingdb/apply/review";
import { recordInboxWrite, startApplyIfDue, type RunOutcome } from "./runs.js";
import { parseTimetable, startTimedIfDue, type TimedStart } from "./timed.js";
import { reviewOvertureCandidates, type OvertureReviewResult } from "./overture-reviewer.js";
import { DEFAULT_REVIEW_MODEL, MAX_MODEL_FAILURES, parseBotLogins, REVIEW_BRANCH, REVIEW_TIMEOUT_MS, reviewHeldCases, type ReviewResult } from "./reviewer.js";
import { capOf } from "./second-review.js";
import { IntegrityError, IntegrityUnavailable, PlayIntegrity, type AndroidConfig, type ServiceAccount } from "./playintegrity.js";
import { SafeSearch, verdict, worseRatings } from "./safesearch.js";
import { jpegSize } from "./jpeg.js";
import { PASS_TTL_SECONDS, signPass } from "./pass.js";
import {
  ATTEST_KEY_DAILY_LIMIT,
  checkAndCount,
  checkCounters,
  countSession,
  CountUnavailable,
  ORIGIN_DAILY_LIMIT,
  LINK_LOOKUP_ORIGIN_DAILY_LIMIT,
  itemCounters,
  type CountSession,
  type Counter,
  pruneRateCounts,
  CONTRIBUTOR_DAILY_LIMIT,
  PHOTO_CONTRIBUTOR_DAILY_LIMIT,
  PHOTO_VOTE_DAILY_LIMIT,
  type CountStore,
  type KVLike,
} from "./ratelimit.js";
import {
  getPlace,
  insertEvidence,
  listPlaces,
  MAX_BLOCKED_CONTRIBUTORS,
  MAX_TRUSTED_CONTRIBUTORS,
  MAX_REMOVE_IDS,
  NEW_PLACE_DAILY_LIMIT,
  isOwnNewPlace,
  ownNewPlaceStatement,
  parseBbox,
  RECENT_CACHE_SECONDS,
  markPlacesInData,
  isBlocked,
  setBlockList,
  setTrustList,
  snapBbox,
  WITHDRAW_WINDOW_MS,
  type D1Like,
  type D1Statement,
  type StoredPlace,
} from "./recent.js";
import { cellHashes, getIndexedPlace, MAX_PLACE_INDEX_BYTES, parsePlaceIndex, readIndexBody, replaceCells } from "./place-index.js";
import { geometryAt, type GeometryBucket } from "./place-geometry.js";
import { createChecks, pruneLiveCounts, releaseLive, reviewHold, type AiLike, type LiveSlot } from "./checks.js";
import { checkRepeated, pruneTextVectors, repeatedTextOf, type RepeatedResult, type VectorizeLike } from "./repeated.js";
import {
  decideAtSendTime,
  decidedHere,
  listChanges,
  listUnconfirmed,
  markInData,
  openDoubtCases,
  overrule,
  recordFreezes,
  liftUnheld,
  pruneDecisions,
  UNAVAILABLE,
  type DoubtCase,
  noneDecided,
  type ItemState,
  type DecidedInRequest,
  type SendTimeDecision,
} from "./decide.js";
import { flushInbox, queueBacklog, queueStatement, STALE_QUEUE_MS, timedFetch, type FlushResult, type QueuedFile } from "./inbox-queue.js";
import { orderedUlids, ulid } from "./ulid.js";
import { arrayElementTexts } from "./json-text.js";
import { latestRelease, parseRelease, recordRelease } from "./release.js";
import {
  MAX_PROGRESS_ITEMS,
  photoReceivedStatement,
  pruneProgress,
  readProgress,
  receivedStatement,
  recordPhotoProgress,
  recordProgress,
} from "./progress.js";
import { verifyPreview } from "@opencampingdb/apply/preview";
import { IDEMPOTENCY_HEADER, isIdempotencyKey, keepAnswer, keptAnswers, pruneRequestKeys, requestKey } from "./idempotency.js";
import { countSilentDrops, pruneSilentDrops, type SilentReason } from "./silent.js";
import { createReputation, refreshBlocklist, reputationConfig, type Standing } from "./reputation.js";
import {
  appVersionAtLeast,
  minimumAppVersion,
  photoOwner,
  REMOVAL_WITHHOLD_TTL_SECONDS,
  servedPhoto,
  withheldContributorKey,
  withholdReasons,
  type ServedBucketLike,
} from "./photo-kit.js";

/** `GET /v1/photos/review/<photo id>/<full|thumb>.jpg`: one held photo for a person checking the review PR. */
const REVIEW_ROUTE = /^\/v1\/photos\/review\/(pho_[0-9A-Z]{26})\/(full|thumb)\.jpg$/;

/** The part of an R2 bucket binding the photo upload uses. */
export interface BucketLike {
  put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  /** Reads one file back, for review previews. An R2 binding has it. */
  get?(key: string): Promise<{ body: ReadableStream; size: number } | null>;
}

export interface Env {
  /**
   * Secret. JSON map of app key to `{ "app": "<name>", "daily_limit": <number> }`,
   * optionally with `owner_daily_limit`, `kinds` (`["feedback"]`, `["owner"]`
   * or both), `requires_attestation`, `ios`, `android`,
   * `requires_visited_nearby` and `contributor_daily_limit`. A key for a
   * website sets `requires_human_check` with `human_check` (its Turnstile
   * secret and hostnames) in place of attestation, and may limit itself to
   * some report kinds with `report_kinds`. A test key sets `"test": true`
   * with `kinds` `["feedback"]`: its feedback is checked and answered, and
   * nothing is kept (see AppEntry.test).
   */
  APP_KEYS: string;
  /** Secret. Salt for hashing device ids. */
  DEVICE_SALT: string;
  GH_APP_ID: string;
  GH_APP_PRIVATE_KEY: string;
  GH_INSTALLATION_ID: string;
  /** `owner/name` of the private inbox repository. */
  INBOX_REPO: string;
  INBOX_BRANCH?: string;
  /** Comma separated list of allowed web origins, or `*`. */
  ALLOWED_ORIGINS?: string;
  /**
   * The daily counters of an intake without RECENT_LIST. With RECENT_LIST they
   * are kept in D1 (`rate_counts`). The network blocklist (reputation.ts) is
   * kept here either way.
   */
  RATE_LIMIT: KVLike;
  /** Registered App Attest keys and open challenges. Needed when an app key has `ios`. */
  ATTEST?: KVLike;
  /** Secret. Google service account key file (JSON) allowed to decode Play Integrity tokens. Needed when an app key has `android`. */
  GOOGLE_SERVICE_ACCOUNT?: string;
  /**
   * R2 bucket with the data repository's place geometry tiles (land mask,
   * major roads, building footprints) for the plausibility check on new
   * places (place-geometry.ts). Optional: without it, new places are not
   * checked at send time and the apply checks them.
   */
  PLACE_GEOMETRY?: GeometryBucket;
  /** Private R2 bucket that holds uploaded photos until their record is merged. Needed for `/v1/photos`. */
  PHOTOS_PENDING?: BucketLike;
  /** Secret, shared with the photo server. Signs photo passes. Needed for `/v1/photos/pass`. */
  PHOTO_PASS_SECRET?: string;
  /**
   * Secret, shared with the apply workflow. Checks review preview links
   * (`GET /v1/photos/review/...`, preview.ts). Off when unset.
   */
  REVIEW_PREVIEW_SECRET?: string;
  /**
   * The photo server's STATE namespace. A photo reported for a reason on the
   * withhold list, or removed by its own contributor, gets a
   * `withheld:<photo id>` key there, and the photo server stops serving it.
   */
  PHOTO_STATE?: KVLike;
  /**
   * Comma separated photo report reasons that withhold the photo at once, on
   * the first report, until a person decides, as `illegal` always does. For
   * example `personal_details`. Other reasons hide a photo after reports from
   * three contributors.
   */
  PHOTO_WITHHOLD_REASONS?: string;
  /**
   * The lowest app version (`1.5.0`) photo uploads are taken from. An upload
   * from an older version is refused with `403 app_update_required`. Off when
   * unset.
   */
  PHOTO_MIN_APP_VERSION?: string;
  /**
   * `on` refuses a photo whose full size file or thumbnail still carries
   * Exif, XMP, IPTC, a comment, a multi-picture index or bytes after the end
   * of the image, with `422 photo_metadata`, before anything is counted or
   * stored. The SDK removes all of these from 0.32.0 (`stripJpegMetadata`), so
   * turn it on once every app build that uploads photos uses it. Off when
   * unset, and a file is stored as it was sent.
   */
  PHOTO_REFUSE_METADATA?: string;
  /**
   * The photo server's serving bucket, read only. With it, a photo removal
   * from the photo's own contributor withholds the photo at once (its
   * `records/<place id>.ndjson` line names the contributor), and one from
   * anyone else is refused with `403 not_your_photo`. Without it, the removal
   * waits for the next apply run.
   */
  PHOTOS_SERVED?: ServedBucketLike;
  /**
   * Secret. Lets the photo service's own backend erase every photo from a
   * contributor (`POST /v1/photos/erase`), for an account deleted outside the
   * app. The route answers 404 without it.
   */
  PHOTO_OPERATOR_TOKEN?: string;
  /**
   * `on` checks both files of each uploaded photo, the full size file and the
   * thumbnail, with Google Cloud Vision SafeSearch, as the GOOGLE_SERVICE_ACCOUNT
   * (its project needs the Cloud Vision API). A photo is refused when either
   * file is very likely adult or violent, and waits for a person when either
   * is likely.
   */
  SAFESEARCH?: string;
  /**
   * The recent list (D1): new places from attested installs, with their
   * evidence and the block list, served by `GET /v1/places/recent` until the
   * apply run has written them into the data. Without it the recent-list
   * routes answer 404. With it, feedback and owner submissions are queued
   * here and written to the inbox once a minute as one commit
   * (inbox-queue.ts); without it each is a commit of its own.
   */
  RECENT_LIST?: D1Like;
  /** Secret. Lets the apply run remove places from RECENT_LIST and send the block list, and the data release load the place index. */
  PLACES_TOKEN?: string;
  /**
   * The inbox's apply workflow, by file name (`apply-feedback.yml`) or id.
   * With RECENT_LIST, the scheduled job starts it on INBOX_BRANCH once the
   * inbox has had no new write for 2 minutes, or once the oldest waiting write
   * is 10 minutes old, at most once every 10 minutes.
   * Needs the GitHub App's `actions: write` on the inbox. Off when left out.
   */
  APPLY_WORKFLOW?: string;
  /**
   * Workflows the scheduled job starts at set times (src/timed.ts), because
   * GitHub starts scheduled workflows hours late. A JSON array, as a string
   * or a TOML array in `[vars]`, of `{ "repo": "owner/name", "workflow":
   * "sync-osm.yml", "cron": "0 16 * * *", "ref": "main" }` (`ref` optional,
   * cron in UTC). Needs RECENT_LIST and the TIMED_APP_* settings: a GitHub App
   * with `actions: write` alone, installed on each repo named. Off when left out.
   */
  TIMED_STARTS?: string | TimedStart[];
  /** The GitHub App TIMED_STARTS uses. */
  TIMED_APP_ID?: string;
  /** Secret. That App's private key. */
  TIMED_APP_PRIVATE_KEY?: string;
  /** That App's installation id in the owner of the repos in TIMED_STARTS. */
  TIMED_INSTALLATION_ID?: string;
  /** Secret. The abuse.ch auth key for the URLhaus check on links. Without it, an item with a link is held. */
  URLHAUS_KEY?: string;
  /**
   * Vectorize index (768 dimensions, cosine, with number metadata index `at`
   * and string metadata index `source`) for the repeated text check
   * (src/repeated.ts), with AI and RECENT_LIST. Off without it.
   */
  VECTORIZE?: VectorizeLike;
  /**
   * Network reputation (reputation.ts): the content URL of a CrowdSec
   * blocklist integration in plain text format,
   * `https://admin.api.crowdsec.net/v1/integrations/<id>/content`. The
   * scheduled job fetches it once a day into RATE_LIMIT. Off without
   * CROWDSEC_BLOCKLIST_CREDENTIALS.
   */
  CROWDSEC_BLOCKLIST_URL?: string;
  /** Secret. The integration's Basic auth credentials, as `username:password`. Off without CROWDSEC_BLOCKLIST_URL. */
  CROWDSEC_BLOCKLIST_CREDENTIALS?: string;
  /** Workers AI, for the Llama Guard check on free text and the AI reviewer. Without it, free text from a contributor without a track record is held. */
  AI?: AiLike;
  /**
   * `on` runs the AI reviewer from the scheduled job, at most once every 10
   * minutes, on the held cases in the open PR from `feedback/review` on
   * DATA_REPO. Needs AI, RECENT_LIST and DATA_REPO, and the GitHub App
   * installed on DATA_REPO (in the same installation as the inbox) with
   * `contents: write` and `pull_requests: write`. Off when left out.
   */
  AI_REVIEWER?: string;
  /** The Workers AI model the reviewer asks. Defaults to DEFAULT_REVIEW_MODEL. */
  REVIEW_MODEL?: string;
  /**
   * Secret. An Anthropic API key for the AI reviewer's second stage
   * (src/second-review.ts): a held case the first model is unsure of is asked
   * of SECOND_REVIEW_MODEL while the month's spending is under
   * SECOND_REVIEW_CAP_USD. Without it, such a case is left for a person.
   */
  ANTHROPIC_API_KEY?: string;
  /** The second stage's monthly spending cap in US dollars. Defaults to DEFAULT_SECOND_REVIEW_CAP_USD (20). */
  SECOND_REVIEW_CAP_USD?: string;
  /**
   * `on` runs the AI reviewer's check of Overture candidates from the
   * scheduled job, at most once every 10 minutes, on the open PR from
   * `overture-sync` on DATA_REPO (src/overture-reviewer.ts). Needs AI,
   * RECENT_LIST and DATA_REPO, with the same GitHub App access as
   * AI_REVIEWER, and fetches each candidate's own website. Off when left out.
   */
  OVERTURE_REVIEWER?: string;
  /**
   * Comma separated bot logins (`<app slug>[bot]`) whose comments on the
   * review PR the AI reviewer reads: the apply's GitHub App, which posts held
   * cases, and the intake's own, which posts the reviewer's decisions.
   * Comments from any other GitHub App are ignored. The reviewer is off
   * without it.
   */
  REVIEW_BOT_LOGINS?: string;
  /** `owner/name` of the data repository, for the AI reviewer. */
  DATA_REPO?: string;
  /**
   * A Workers rate limiting binding keyed on the client network (a salted
   * hash of the /24 or /48 the daily budgets count). When set, the public
   * reads (the recent list and both progress routes) answer 429 past its
   * limit, before the edge cache or the database is read. Without it they are
   * not limited per network.
   */
  PER_IP?: RateLimiterLike;
  /**
   * A photo service's intake: the URL of Open Camping DB's owner check
   * (`https://<intake>/v1/owner/check`), which `photo_hero` needs. Without it
   * a `photo_hero` is refused with `404 photo_hero_not_served_here`.
   */
  OWNER_CHECK_URL?: string;
  /** Secret: the app key the photo intake sends to the owner check. */
  OWNER_CHECK_KEY?: string;
}

/** The part of a Workers rate limiting binding the intake uses. */
export interface RateLimiterLike {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** The routes anyone can read without an app key, limited per client network when PER_IP is set. */
const PUBLIC_READS: ReadonlySet<string> = new Set(["/v1/places/recent", "/v1/feedback/progress", "/v1/photos/progress"]);

const INVALID_KEY = `${IDEMPOTENCY_HEADER} must be 16 to 128 letters, digits, _ and -`;

/**
 * An admitted item with its idempotency key kept in the batch that stores it.
 * Not for an owner claim or listing, whose answer holds a token that is
 * never stored, and not without the D1 database.
 */
function withKey<T extends Admitted | Dropped | ItemAnswer>(db: D1Like | undefined, app: AppEntry, key: string | undefined, at: string, item: T): T {
  if (!("file" in item || "dropped" in item) || !db || key === undefined || "token" in item.answer) return item;
  return { ...item, writes: [...item.writes, keepAnswer(db, app.app, key, { status: 202, body: item.answer }, at)] };
}

/**
 * How long a report's withhold lasts when the intake could not check the photo against the
 * served records. The apply run puts every withheld report in front of a person well within it.
 */
export const UNCHECKED_REPORT_WITHHOLD_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Key in the photo server's STATE that stops one photo being served. */
export const withheldKey = (photo: string) => `withheld:${photo}`;

/** Stops every photo from the contributor at the photo server, for as long as the apply run and sync take. A failed write is left to them. */
async function withholdContributor(state: KVLike, contributor: string, feedback: string, at: string): Promise<void> {
  const value = JSON.stringify({ feedback, at, reason: "erased" });
  await state.put(withheldContributorKey(contributor), value, { expirationTtl: REMOVAL_WITHHOLD_TTL_SECONDS }).catch(() => undefined);
}

type SubmissionKind = "feedback" | "owner";

interface AppEntry {
  app: string;
  daily_limit: number;
  /** Daily limit for owner submissions, counted apart from other feedback. Defaults to `daily_limit`. */
  owner_daily_limit?: number;
  /** Kinds of submission the key may send. Every kind when left out. */
  kinds?: SubmissionKind[];
  /**
   * Every report, review, check and review report must carry an App Attest
   * assertion (with `ios`) or a Play Integrity token (with `android`).
   */
  requires_attestation?: boolean;
  ios?: IosConfig;
  android?: AndroidConfig;
  /**
   * Every submission must carry a human check: a Turnstile token in
   * `x-human-check` whose `cdata` is the SHA-256 of the body. Never with
   * `requires_attestation`: a human check is not attestation, and the items
   * are weighed as unattested ones.
   */
  requires_human_check?: boolean;
  /** The Turnstile widget behind `requires_human_check`. */
  human_check?: HumanCheckConfig;
  /**
   * The only submissions the key may send: reports of these kinds. Any other
   * type or kind is refused with `type_not_allowed_for_app_key`.
   */
  report_kinds?: ReportKind[];
  /** The key may call `POST /v1/owner/check`: give it only to a photo service's intake. */
  owner_check?: true;
  /** Reviews must carry `visited_nearby: true`. */
  requires_visited_nearby?: boolean;
  /** Feedback per contributor per day. Defaults to CONTRIBUTOR_DAILY_LIMIT. */
  contributor_daily_limit?: number;
  /**
   * Photo passes without attestation, for a development key used on
   * simulators, which cannot attest. Give the key an app name of its own
   * with a small daily limit in the photo server's PHOTO_KEYS, and never
   * ship it in a store build.
   */
  photo_pass_unattested?: boolean;
  /**
   * Base64 raw Ed25519 public key of the app's server. When set, photo
   * removals and erasures need a `contributor_proof` the server signed for
   * the same contributor, action and photo (`signContributorProof`).
   */
  contributor_proof_key?: string;
  /**
   * A test key, which may be public: `POST /v1/feedback` and
   * `POST /v1/feedback/batch` check each item and answer as for any key, with
   * `"test": true`, and keep nothing, count nothing and call no outside
   * service. Every other route answers `403 test_key_not_allowed`. Limited
   * per client network by PER_IP, and answered 503 without it. Only with
   * `kinds` `["feedback"]`, and never with attestation, a human check,
   * `owner_check` or photo passes.
   */
  test?: true;
}

/** Feedback types that belong to a photo service, which a test key may not send. */
const PHOTO_TYPES: ReadonlySet<string> = new Set(["photo", "photo_report", "photo_erasure", "photo_removal", "photo_vote", "photo_hero"]);

/** The fetch a test key's checks get: a test key calls no outside service, so it never answers. */
const NO_OUTSIDE_CALLS: Fetch = () => Promise.reject(new Error("a test key calls no outside service"));

/**
 * A test key's daily counters: none. A count asked of it throws, so a count
 * missed in test mode fails loudly instead of writing. Nothing is counted, so
 * there is nothing to give back.
 */
const NO_COUNTS: CountSession = {
  reserve: () => Promise.reject(new Error("a test key counts nothing")),
  retryAfter: () => Promise.reject(new Error("a test key counts nothing")),
  check: () => Promise.reject(new Error("a test key counts nothing")),
  settle: async () => undefined,
  giveBack: async () => undefined,
};

const REPORT_KIND_SET: ReadonlySet<string> = new Set(REPORT_KINDS);

const isLimit = (v: unknown): v is number => typeof v === "number" && v > 0;

export const MAX_BODY_BYTES = 16 * 1024;
/** Most items in one `POST /v1/feedback/batch`. */
export const MAX_BATCH_ITEMS = 50;
/** Largest batch body: MAX_BATCH_ITEMS items of MAX_BODY_BYTES each, and the JSON around them. */
export const MAX_BATCH_BODY_BYTES = MAX_BODY_BYTES * MAX_BATCH_ITEMS + 1024;

/** A UTC time to the second, as the intake stamps `received`, so it compares with them as text. */
const isIsoSeconds = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) && !Number.isNaN(Date.parse(value));
/** Largest photo upload body: both files. The meta travels in the `x-photo-meta` header. */
export const MAX_PHOTO_BODY_BYTES = MAX_PHOTO_BYTES + MAX_THUMB_BYTES;
/** Longest `x-photo-meta` header, base64url. */
export const MAX_PHOTO_META_CHARS = 4096;
/** Photo passes per hashed device per day, and per hashed client network per day. */
export const PASS_DEVICE_DAILY_LIMIT = 48;
export const PASS_ORIGIN_DAILY_LIMIT = 500;
/** How far a pass request's `time` may be from the intake's clock. */
const PASS_CLOCK_SKEW_MS = 5 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APP_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export interface Deps {
  fetch: Fetch;
  now: () => number;
  randomBytes?: (n: number) => Uint8Array;
  /** App Attest root certificate (PEM). Apple's by default; tests pass their own. */
  appAttestRoot?: string;
  /** Edge cache for the recent places list. Workers' default cache in production; none when left out. */
  cache?: CacheLike;
  /** How long the website check on an attested contact may take at send time. SEND_TIME_BUDGET_MS by default. */
  contactCheckMs?: number;
}

/** The part of the Workers Cache API the recent list uses. */
export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin) return {};
  const allowed = (env.ALLOWED_ORIGINS ?? "*").split(",").map((o) => o.trim()).filter(Boolean);
  if (allowed.includes("*")) return { "access-control-allow-origin": "*" };
  if (allowed.includes(origin)) return { "access-control-allow-origin": origin, vary: "Origin" };
  return {};
}

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}

/** A body the intake would not read, with the answer to give. */
type BodyRefused = { ok: false; status: 400 | 413; body: Record<string, unknown> };

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/** Whether the request says, in its content-length, that its body is more than `max` bytes. */
function declaredTooLarge(request: Request, max: number): boolean {
  return Number(request.headers.get("content-length") ?? 0) > max;
}

/** The body as text when it is at most `max` bytes of UTF-8, as declared and as read, or a 413. */
async function readBody(request: Request, max: number): Promise<{ ok: true; text: string } | BodyRefused> {
  const tooLarge: BodyRefused = { ok: false, status: 413, body: { error: "too_large" } };
  if (declaredTooLarge(request, max)) return tooLarge;
  const text = await request.text();
  return utf8Length(text) > max ? tooLarge : { ok: true, text };
}

/**
 * A JSON body of at most `max` bytes: the text as sent, which attestation
 * hashes, and its value. A 413 when it is larger, a 400 when it is not JSON.
 * `POST /v1/feedback` and `POST /v1/feedback/batch` read their bodies with it.
 */
export async function readJsonBody(request: Request, max: number): Promise<{ ok: true; text: string; body: unknown } | BodyRefused> {
  const read = await readBody(request, max);
  if (!read.ok) return read;
  try {
    return { ok: true, text: read.text, body: JSON.parse(read.text) as unknown };
  } catch {
    return { ok: false, status: 400, body: { error: "invalid", details: ["body must be JSON"] } };
  }
}

export function parseAppKeys(raw: string): Map<string, AppEntry> {
  const parsed: unknown = JSON.parse(raw);
  const out = new Map<string, AppEntry>();
  if (typeof parsed !== "object" || parsed === null) return out;
  for (const [key, value] of Object.entries(parsed)) {
    // A value that is not an object is no entry: skip it rather than fail every key.
    if (typeof value !== "object" || value === null) continue;
    const entry = value as Partial<AppEntry>;
    const kindsValid =
      entry.kinds === undefined ||
      (Array.isArray(entry.kinds) && entry.kinds.length > 0 && entry.kinds.every((k) => k === "feedback" || k === "owner"));
    const iosValid =
      entry.ios === undefined ||
      (typeof entry.ios?.app_id === "string" &&
        /^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/.test(entry.ios.app_id) &&
        (entry.ios.environment === undefined || entry.ios.environment === "production" || entry.ios.environment === "development"));
    const androidValid =
      entry.android === undefined ||
      (typeof entry.android?.package === "string" &&
        /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(entry.android.package) &&
        (entry.android.certificate_sha256 === undefined ||
          (Array.isArray(entry.android.certificate_sha256) && entry.android.certificate_sha256.every((d) => typeof d === "string"))));
    // An app key that requires attestation must say how its apps attest.
    const attestValid =
      entry.requires_attestation === undefined ||
      entry.requires_attestation === false ||
      (entry.requires_attestation === true && (entry.ios !== undefined || entry.android !== undefined));
    // A human check needs its widget, and is never mixed with attestation.
    const humanCheck = entry.human_check === undefined ? undefined : parseHumanCheck(entry.human_check);
    const humanValid =
      (entry.human_check === undefined || humanCheck !== undefined) &&
      (entry.requires_human_check === undefined ||
        entry.requires_human_check === false ||
        (entry.requires_human_check === true && humanCheck !== undefined && entry.requires_attestation !== true));
    // A test key sends feedback only, and nothing that attests, checks a human or reaches photos or owners.
    const testValid =
      entry.test === undefined ||
      (entry.test as unknown) === false ||
      (entry.test === true &&
        Array.isArray(entry.kinds) &&
        entry.kinds.length === 1 &&
        entry.kinds[0] === "feedback" &&
        entry.requires_attestation === undefined &&
        entry.ios === undefined &&
        entry.android === undefined &&
        entry.requires_human_check === undefined &&
        entry.human_check === undefined &&
        entry.owner_check === undefined &&
        entry.photo_pass_unattested === undefined);
    const reportKindsValid =
      entry.report_kinds === undefined ||
      (Array.isArray(entry.report_kinds) && entry.report_kinds.length > 0 && entry.report_kinds.every((k) => typeof k === "string" && REPORT_KIND_SET.has(k)));
    if (
      key.length >= 16 &&
      typeof entry.app === "string" &&
      APP_NAME.test(entry.app) &&
      isLimit(entry.daily_limit) &&
      (entry.owner_daily_limit === undefined || isLimit(entry.owner_daily_limit)) &&
      (entry.contributor_daily_limit === undefined || isLimit(entry.contributor_daily_limit)) &&
      (entry.requires_visited_nearby === undefined || typeof entry.requires_visited_nearby === "boolean") &&
      (entry.photo_pass_unattested === undefined || typeof entry.photo_pass_unattested === "boolean") &&
      (entry.owner_check === undefined || typeof entry.owner_check === "boolean") &&
      (entry.contributor_proof_key === undefined || isProofPublicKey(entry.contributor_proof_key)) &&
      kindsValid &&
      iosValid &&
      androidValid &&
      attestValid &&
      humanValid &&
      reportKindsValid &&
      testValid
    ) {
      out.set(key, {
        app: entry.app,
        daily_limit: entry.daily_limit,
        ...(entry.owner_daily_limit !== undefined ? { owner_daily_limit: entry.owner_daily_limit } : {}),
        ...(entry.kinds !== undefined ? { kinds: [...entry.kinds] } : {}),
        ...(entry.requires_attestation ? { requires_attestation: true } : {}),
        ...(entry.ios ? { ios: { app_id: entry.ios.app_id, ...(entry.ios.environment ? { environment: entry.ios.environment } : {}) } } : {}),
        ...(entry.android
          ? {
              android: {
                package: entry.android.package,
                ...(entry.android.certificate_sha256 ? { certificate_sha256: [...entry.android.certificate_sha256] } : {}),
              },
            }
          : {}),
        ...(entry.owner_check ? { owner_check: true as const } : {}),
        ...(entry.requires_human_check ? { requires_human_check: true } : {}),
        ...(humanCheck ? { human_check: humanCheck } : {}),
        ...(entry.report_kinds !== undefined ? { report_kinds: [...entry.report_kinds] } : {}),
        ...(entry.requires_visited_nearby ? { requires_visited_nearby: true } : {}),
        ...(entry.contributor_daily_limit !== undefined ? { contributor_daily_limit: entry.contributor_daily_limit } : {}),
        ...(entry.photo_pass_unattested ? { photo_pass_unattested: true } : {}),
        ...(entry.contributor_proof_key !== undefined ? { contributor_proof_key: entry.contributor_proof_key } : {}),
        ...(entry.test === true ? { test: true as const } : {}),
      });
    }
  }
  // Contributor records are scoped by app name, so a test key sharing a real app's name would read that app's contributors.
  // Every name another entry gives counts, even one that did not parse, so a typo never leaves a real app's name open.
  const realApps = new Set(
    Object.values(parsed)
      .filter((value) => typeof value === "object" && value !== null && (value as { test?: unknown }).test !== true)
      .map((value) => (value as { app?: unknown }).app),
  );
  for (const [key, entry] of out) if (entry.test && realApps.has(entry.app)) out.delete(key);
  return out;
}

/**
 * The client's network: an IPv4 address cut to its /24 (`203.0.113`), an IPv6
 * address to its /48 (`2001:db8:1`). Undefined when `ip` is not an address.
 */
export function networkPrefix(ip: string): string | undefined {
  const text = ip.trim().toLowerCase();
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const parts = v4.slice(1).map(Number);
    return parts.every((p) => p <= 255) ? parts.slice(0, 3).join(".") : undefined;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (![...head, ...tail].every((g) => /^[0-9a-f]{1,4}$/.test(g))) return undefined;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  return groups.slice(0, 3).map((g) => parseInt(g, 16).toString(16)).join(":");
}

/**
 * SHA-256 of salt and `text`, first 16 hex characters. Case is kept: a
 * contributor id or key id is compared exactly.
 */
export async function saltedHash(salt: string, text: string): Promise<string> {
  return hex((await sha256(`${salt}:${text}`)).subarray(0, 8));
}

/** The stored contributor id for the id an app sent: `ctr_` and 16 hex characters, different for each app. */
export async function hashContributor(salt: string, app: string, contributor: string): Promise<string> {
  return `ctr_${await saltedHash(salt, `contributor:${app}:${contributor}`)}`;
}

/** SHA-256 of salt and device id, first 16 hex characters. */
export async function hashDevice(salt: string, device: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${device.toLowerCase()}`));
  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Hero photo choices a device, and a client network, may send a day, refusals included. */
export const PHOTO_HERO_DAILY_LIMIT = 20;
/** How long an isolate keeps an owner check's answer. A deleted owner record stops matching within this. */
export const OWNER_ANSWER_TTL_MS = 60_000;
/** Most owner check answers an isolate keeps before it starts again. */
const OWNER_ANSWERS_KEPT = 1000;

/** An owner token: 32 random bytes, base64url. */
const OWNER_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Whether two texts are the same, taking the same time wherever they differ. */
export function sameText(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * Asks Open Camping DB's owner check whether `token` is the place's approved
 * owner's. `unavailable` when it can't be reached or gives no clear answer.
 */
async function askOwnerCheck(fetchImpl: Fetch, url: string, key: string, place: string, token: string): Promise<boolean | "unavailable"> {
  try {
    const res = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json", "x-app-key": key }, body: JSON.stringify({ place, token }) });
    if (res.status !== 200) return "unavailable";
    const answer = (await res.json()) as { owner?: unknown } | null;
    return typeof answer?.owner === "boolean" ? answer.owner : "unavailable";
  } catch {
    return "unavailable";
  }
}

/** SHA-256 of the token text, as lower case hex. */
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Code and token for a claim or listing. The code (`OCDB-` and two groups of 4
 * Crockford characters, 40 random bits) goes on the owner's own page. The token is 32 random bytes,
 * base64url, returned once and stored only as its SHA-256.
 */
export function newOwnerSecrets(randomBytes: (n: number) => Uint8Array): { code: string; token: string } {
  const letters = [...randomBytes(8)].map((b) => CROCKFORD[b % 32]).join("");
  const code = `OCDB-${letters.slice(0, 4)}-${letters.slice(4)}`;
  return { code, token: base64url(randomBytes(32)) };
}

/**
 * The stored form of an owner submission. Contact details stay (the inbox is
 * private). A claim or listing gains the code and token hash; an update has its
 * token replaced by the hash.
 */
async function storeOwner(
  submission: OwnerSubmission,
  fields: { id: string; received: string; app: string; device: string },
  secrets: { code: string; token: string } | undefined,
): Promise<StoredOwnerSubmission> {
  const { device: _device, ...rest } = submission;
  if (rest.type === "owner_update") {
    const { token, ...withoutToken } = rest;
    return { ...fields, ...withoutToken, token_sha256: await hashToken(token) };
  }
  return { ...fields, ...rest, code: secrets!.code, token_sha256: await hashToken(secrets!.token) };
}

/** Removes contact details from every free text field. */
export function sanitise(submission: FeedbackSubmission): FeedbackSubmission {
  if (submission.type === "report" && submission.report.note !== undefined) {
    return { ...submission, report: { ...submission.report, note: stripContactDetails(submission.report.note) } };
  }
  if (submission.type === "review") {
    return { ...submission, review: { ...submission.review, text: stripContactDetails(submission.review.text) } };
  }
  return submission;
}

/** Seconds an App Attest challenge stays usable. */
export const CHALLENGE_TTL_SECONDS = 300;
/** App Attest registrations per hashed client network per day. */
export const REGISTER_ORIGIN_DAILY_LIMIT = 500;
/**
 * App Attest challenges, and Play Integrity tokens Google refuses, per hashed
 * client network per day. Checked before a challenge is stored and before a
 * token is sent to Google, so a caller with only the public app key cannot
 * fill the key store or spend the app's Play Integrity allowance.
 */
export const ATTEST_ORIGIN_DAILY_LIMIT = 500;

type Attested =
  | { attested: "app_attest" | "play_integrity"; keyId?: string }
  | { error: "attestation_required" }
  | RefusalBody
  | { error: "unavailable" }
  | { error: "rate_limited"; retryAfter: number };

/** An item's proof, once its attestation is checked. */
type Proof = { attested: "app_attest" | "play_integrity"; keyId?: string };

/** An item the intake refused, with its status and answer. */
interface ItemAnswer {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

/** An item that passed its checks and limits: what to store for it, its answer once stored, and what follows the store. */
interface Admitted {
  file: QueuedFile;
  /** Its decision and progress row, for the D1 batch that queues it. Its daily counts are made already, by the count session. */
  writes: D1Statement[];
  /** The live change the checks took, to give back when the item is not stored. */
  slot?: LiveSlot;
  answer: Record<string, unknown>;
  after: () => Promise<void>;
}

/**
 * An item dropped silently (silent.ts): its answer, the one an accepted item
 * gets, and its progress row (with its kept idempotency answer, when it has
 * a key). Nothing else is written for it.
 */
interface Dropped {
  dropped: SilentReason;
  writes: D1Statement[];
  answer: Record<string, unknown>;
}

/** What `screen` found: the network's standing, whether a human check passed, and why the item is dropped silently, if it is. */
interface Screened {
  standing: Standing | "off";
  humanChecked: boolean;
  dropped: SilentReason | undefined;
}

/** An owner submission is not screened: it is never from a listed network's silent drops, nor human checked. */
const NOT_SCREENED: Screened = { standing: "off", humanChecked: false, dropped: undefined };

/**
 * What a human check settles: the item goes on, human checked; it is
 * dropped silently, when the token is missing or did not pass, so a sender
 * cannot tell whether its token was taken; or it is answered `503`, when
 * Turnstile could not answer, which is not the sender's fault.
 */
function humanCheckOutcome(result: HumanCheckResult): { humanChecked: true } | { dropped: SilentReason } | ItemAnswer {
  if (result.ok) return { humanChecked: true };
  if (result.error === "unavailable") return { status: 503, body: { error: "unavailable" }, headers: { "retry-after": "60" } };
  return { dropped: result.error };
}

/** A test key's answer with `"test": true` added, and to each item of a batch's answer. */
async function markTest(response: Response, batch: boolean): Promise<Response> {
  const body = (await response.json()) as Record<string, unknown>;
  const items = batch && response.status === 200 && Array.isArray(body.items) ? { items: (body.items as Record<string, unknown>[]).map((item) => ({ ...item, test: true })) } : {};
  return new Response(JSON.stringify({ ...body, ...items, test: true }), { status: response.status, headers: response.headers });
}

/** Over a daily limit: 429, with the seconds until the counters reset. */
/**
 * The refusal for a fact report's source link on a host other than `.gov.au`
 * or the place's website in the place index, or undefined when it passes. An
 * intake without the index, or one that cannot read it, leaves the host to
 * the apply run, which checks it again and never confirms a value from
 * another host. A place the index does not hold has no website on record.
 */
async function sourceRefusal(db: D1Like | undefined, place: string | null, source: string): Promise<ItemAnswer | undefined> {
  if (sourceLinkProblem(source, undefined) === null || db === undefined) return undefined;
  let website: unknown;
  if (place !== null) {
    const indexed = await getIndexedPlace(db, place).then(
      (p) => p ?? null,
      () => undefined,
    );
    if (indexed === undefined) return undefined;
    website = indexed?.facts.website;
  }
  const problem = sourceLinkProblem(source, website);
  return problem === null ? undefined : { status: 400, body: { error: "source_not_allowed", details: [`report.source ${problem}`] } };
}

function rateLimited(retryAfter: number): ItemAnswer {
  return { status: 429, body: { error: "rate_limited" }, headers: { "retry-after": String(retryAfter) } };
}

/** The 429 answer for a request over a limit, with the seconds to wait. */
function limited(retryAfter: number, cors: Record<string, string>): Response {
  const refused = rateLimited(retryAfter);
  return json(refused.status, refused.body, { ...cors, ...refused.headers });
}

/** The daily counters or the store could not be reached, so nothing was stored: the app tries again in a minute. */
function storageUnavailable(cors: Record<string, string>): Response {
  return json(503, { error: "storage_unavailable" }, { ...cors, "retry-after": "60" });
}

/** A storage error or an outage at Google: not a refusal, so the app keeps its key and tries again later. */
function unavailable(cors: Record<string, string>): Response {
  return json(503, { error: "unavailable" }, { ...cors, "retry-after": "60" });
}

/** The answer to an item whose assertion was missing or refused (401), or could not be checked (503). */
function refusedOrUnavailable(result: Exclude<Attested, { attested: string }>, cors: Record<string, string>): Response {
  if (result.error === "unavailable") return unavailable(cors);
  if (result.error === "rate_limited") return limited(result.retryAfter, cors);
  return json(401, result, cors);
}

/** Undefined for a CountUnavailable, so the route answers 503. Any other error is thrown again. */
function countsUnavailable(error: unknown): undefined {
  if (error instanceof CountUnavailable) return undefined;
  throw error;
}

/** A read or write on the key store that failed. */
class StorageError extends Error {}

/** Runs a read or write on the key store, marking a failure as a storage error. */
async function inKeyStore<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw new StorageError(error instanceof Error ? error.message : String(error));
  }
}

/** The standard padded base64 of a key id's 32 bytes, or undefined when `text` does not decode to 32 bytes. */
function canonicalKeyId(text: string): string | undefined {
  const bytes = fromBase64(text);
  return bytes && bytes.length === 32 ? toBase64(bytes) : undefined;
}

/** A stored key record, or undefined when the stored text is not one. */
function readKeyRecord(saved: string): AttestedKey | undefined {
  let record: unknown;
  try {
    record = JSON.parse(saved);
  } catch {
    return undefined;
  }
  if (typeof record !== "object" || record === null) return undefined;
  const { app, public_key, counter, environment, app_id } = record as Record<string, unknown>;
  if (typeof app !== "string" || typeof public_key !== "string" || typeof counter !== "number") return undefined;
  if (environment !== undefined && environment !== "production" && environment !== "development") return undefined;
  if (app_id !== undefined && typeof app_id !== "string") return undefined;
  return { app, public_key, counter, ...(environment !== undefined ? { environment } : {}), ...(app_id !== undefined ? { app_id } : {}) };
}

/** Where the daily counters are kept: D1 when the intake has it, KV otherwise (ratelimit.ts). */
function countStore(env: Env): CountStore {
  return env.RECENT_LIST ? { d1: env.RECENT_LIST } : { kv: env.RATE_LIMIT };
}

/** The inbox the intake writes to, as the GitHub App sees it. */
function inboxConfig(env: Env): GitHubAppConfig {
  return { appId: env.GH_APP_ID, privateKeyPem: env.GH_APP_PRIVATE_KEY, installationId: env.GH_INSTALLATION_ID, repo: env.INBOX_REPO };
}

/**
 * Records an inbox write for the scheduled job, when it starts the apply: a
 * flush of the queue. The items are in the inbox
 * already, so a failed record only leaves the run to the apply's own schedule.
 */
async function noteInboxWrite(env: Env, nowMs: number): Promise<void> {
  if (!env.APPLY_WORKFLOW || !env.RECENT_LIST) return;
  await recordInboxWrite(env.RECENT_LIST, nowMs).catch((error: unknown) => {
    console.warn(`recording an inbox write failed: ${String(error)}`);
  });
}

/**
 * The AI reviewer, when it is on (see AI_REVIEWER), or "off". A failure is
 * logged and the reviewer tries again on its next run.
 */
export function createReviewer(deps: Pick<Deps, "fetch" | "now"> & { roads?: MajorRoads }) {
  const github = new GitHubApp(deps.fetch, deps.now);
  return async function review(env: Env): Promise<ReviewResult | "off" | "failed"> {
    if (env.AI_REVIEWER !== "on" || !env.AI || !env.RECENT_LIST || !env.DATA_REPO) return "off";
    const botLogins = parseBotLogins(env.REVIEW_BOT_LOGINS);
    if (botLogins.length === 0) {
      // Without its own login it would not read its own decisions, and would decide every case again each run.
      console.warn("the AI reviewer is off: set REVIEW_BOT_LOGINS to the bot logins whose comments count");
      return "off";
    }
    const data = { ...inboxConfig(env), repo: env.DATA_REPO };
    const warn = (error: unknown) => console.warn(`the AI reviewer stopped, trying again next run: ${String(error)}`);
    try {
      return await reviewHeldCases({
        github,
        data,
        branch: REVIEW_BRANCH,
        ai: env.AI,
        model: env.REVIEW_MODEL || DEFAULT_REVIEW_MODEL,
        db: env.RECENT_LIST,
        botLogins,
        now: deps.now,
        onError: warn,
        ...(env.ANTHROPIC_API_KEY ? { second: { apiKey: env.ANTHROPIC_API_KEY, fetch: deps.fetch, capUsd: capOf(env.SECOND_REVIEW_CAP_USD), timeoutMs: REVIEW_TIMEOUT_MS } } : {}),
        onModelFailure: (key, failures, error) =>
          console.warn(`the AI reviewer's model call failed on held case ${key} (${failures} of ${MAX_MODEL_FAILURES} runs), going on to the next case: ${String(error)}`),
        ...(deps.roads ? { roads: deps.roads } : {}),
        fetchSite: deps.fetch,
      });
    } catch (error) {
      warn(error);
      return "failed";
    }
  };
}

/**
 * The AI reviewer's check of Overture candidates, when it is on (see
 * OVERTURE_REVIEWER), or "off". A failure is logged and the check tries again
 * on its next run.
 */
export function createOvertureReviewer(deps: Pick<Deps, "fetch" | "now">) {
  const github = new GitHubApp(deps.fetch, deps.now);
  return async function reviewOverture(env: Env): Promise<OvertureReviewResult | "off" | "failed"> {
    if (env.OVERTURE_REVIEWER !== "on" || !env.AI || !env.RECENT_LIST || !env.DATA_REPO) return "off";
    const warn = (error: unknown) => console.warn(`the Overture candidate check stopped, trying again next run: ${String(error)}`);
    try {
      return await reviewOvertureCandidates({
        github,
        data: { ...inboxConfig(env), repo: env.DATA_REPO },
        ai: env.AI,
        model: env.REVIEW_MODEL || DEFAULT_REVIEW_MODEL,
        db: env.RECENT_LIST,
        fetchSite: deps.fetch,
        now: deps.now,
        onError: warn,
        onModelFailure: (gers, error) => console.warn(`the Overture candidate check's model call failed on ${gers}, asking again next run: ${String(error)}`),
      });
    } catch (error) {
      warn(error);
      return "failed";
    }
  };
}

/**
 * Writes the queued items to the inbox as one commit (inbox-queue.ts). A flush
 * counts as an inbox write for the run triggers. A flush that fails, or gives
 * up on a branch that keeps moving, is logged as an error and the items wait
 * for the next minute. While the oldest queued item is more than
 * STALE_QUEUE_MS old, every tick logs an error too, since apps are still told
 * their changes are live. "off" without RECENT_LIST.
 */
export function createFlush(deps: Pick<Deps, "fetch" | "now">) {
  const github = new GitHubApp(timedFetch(deps.fetch), deps.now);
  return async function flush(env: Env): Promise<FlushResult | "off" | "failed"> {
    if (!env.RECENT_LIST) return "off";
    const db = env.RECENT_LIST;
    let result: FlushResult | "failed";
    try {
      result = await flushInbox({
        db,
        github,
        inbox: inboxConfig(env),
        branch: env.INBOX_BRANCH ?? "main",
        now: deps.now,
        onWritten: () => noteInboxWrite(env, deps.now()),
      });
      if (result.outcome === "expired") console.error("writing the queued items to the inbox ran out of time and stopped before moving the branch. Trying again next minute.");
      if (result.outcome === "conflict") console.error("writing the queued items to the inbox gave up: the branch kept moving. Trying again next minute.");
    } catch (error) {
      console.error(`writing the queued items to the inbox failed, trying again next minute: ${String(error)}`);
      result = "failed";
    }
    const backlog = await queueBacklog(db, deps.now()).catch(() => undefined);
    if (backlog && backlog.oldest_age_ms !== null && backlog.oldest_age_ms > STALE_QUEUE_MS) {
      const minutes = Math.floor(backlog.oldest_age_ms / 60_000);
      console.error(
        `the inbox queue is behind: ${backlog.queued} item(s) waiting, the oldest for ${minutes} minutes, ${backlog.stuck} refused 5 times or more. See GET /v1/health/queue.`,
      );
    }
    return result;
  };
}

/**
 * The scheduled job, run every minute: writes the queued items to the inbox,
 * starts the inbox's apply workflow when it is due (see runs.ts), then runs
 * fetches the network blocklist when it is a day old (reputation.ts), then
 * runs the AI reviewer and its Overture candidate check when they are on and
 * due (see reviewer.ts and overture-reviewer.ts). A failed start,
 * such as the GitHub App missing `actions: write`, is logged and tried again
 * on the next tick. Returns what became of the apply.
 */
export function createScheduled(deps: Pick<Deps, "fetch" | "now">) {
  const github = new GitHubApp(deps.fetch, deps.now);
  const review = createReviewer(deps);
  const reviewOverture = createOvertureReviewer(deps);
  const flush = createFlush(deps);
  const timed = createTimedStarts(deps);
  return async function scheduled(env: Env): Promise<RunOutcome | "off"> {
    if (env.RECENT_LIST) {
      const db = env.RECENT_LIST;
      const nowMs = deps.now();
      await Promise.all([pruneLiveCounts(db, nowMs), pruneDecisions(db, nowMs), pruneProgress(db, nowMs), pruneRateCounts(db, nowMs), pruneRequestKeys(db, nowMs), pruneSilentDrops(db, nowMs)]).catch((error: unknown) => {
        console.warn(`pruning the recent list failed: ${String(error)}`);
      });
      if (env.VECTORIZE) {
        await pruneTextVectors(db, env.VECTORIZE, nowMs).catch((error: unknown) => {
          console.warn(`deleting old text vectors failed: ${String(error)}`);
        });
      }
    }
    // Before the apply is started, so a run that starts now finds this minute's items.
    await flush(env);
    const workflow = env.APPLY_WORKFLOW;
    const outcome =
      workflow && env.RECENT_LIST
        ? await startApplyIfDue(
            env.RECENT_LIST,
            deps.now(),
            () => github.dispatchWorkflow(inboxConfig(env), workflow, env.INBOX_BRANCH ?? "main"),
            (error) => console.warn(`starting ${workflow} failed, trying again next minute: ${String(error)}`),
          )
        : "off";
    await timed(env);
    await refreshBlocklist(deps, env);
    await review(env);
    await reviewOverture(env);
    return outcome;
  };
}

/**
 * Starts the workflows in TIMED_STARTS when their time comes. Never throws:
 * a timetable that cannot be read, or a start that fails, is logged, and a
 * failed start is tried again on the next tick.
 */
function createTimedStarts(deps: Pick<Deps, "fetch" | "now">) {
  // Its own App and key, apart from the inbox's.
  const github = new GitHubApp(deps.fetch, deps.now);
  return async function timed(env: Env): Promise<void> {
    if (env.TIMED_STARTS === undefined || !env.RECENT_LIST) return;
    const { TIMED_APP_ID: appId, TIMED_APP_PRIVATE_KEY: privateKeyPem, TIMED_INSTALLATION_ID: installationId } = env;
    if (!appId || !privateKeyPem || !installationId) {
      console.warn("TIMED_STARTS is set but TIMED_APP_ID, TIMED_APP_PRIVATE_KEY or TIMED_INSTALLATION_ID is missing, so no workflow is started");
      return;
    }
    try {
      const entries = parseTimetable(env.TIMED_STARTS);
      await startTimedIfDue(
        env.RECENT_LIST,
        deps.now(),
        entries,
        async (entry) => {
          await github.dispatchWorkflow({ appId, privateKeyPem, installationId, repo: entry.repo }, entry.workflow, entry.ref ?? "main");
          console.log(`started ${entry.repo} ${entry.workflow}`);
        },
        (entry, error) => console.warn(`starting ${entry.repo} ${entry.workflow} failed, trying again next minute: ${String(error)}`),
      );
    } catch (error) {
      console.warn(`timed starts failed: ${String(error)}`);
    }
  };
}

export function createHandler(deps: Deps) {
  const github = new GitHubApp(deps.fetch, deps.now);
  const integrity = new PlayIntegrity(deps.fetch, deps.now);
  const safeSearch = new SafeSearch(deps.fetch, deps.now);
  const random = deps.randomBytes ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const reputation = createReputation(deps.now);

  /** Whether the client's address is on the network blocklist, or `off` when the intake has none. Never asks an outside service. */
  async function standingOf(request: Request, env: Env): Promise<Standing | "off"> {
    if (!reputationConfig(env)) return "off";
    return reputation(env.RATE_LIMIT, request.headers.get("cf-connecting-ip") ?? "");
  }

  /** Checks the human check header against the exact body text. */
  async function humanCheck(request: Request, app: AppEntry, body: string): Promise<HumanCheckResult> {
    return verifyHumanCheck({
      fetch: deps.fetch,
      token: request.headers.get(HUMAN_CHECK_HEADER),
      bodySha256: hex(await sha256(body)),
      config: app.human_check!,
      remoteip: request.headers.get("cf-connecting-ip") ?? undefined,
    });
  }

  /**
   * The network blocklist, then the human check, for one item or a whole
   * batch, before anything is stored. A sender from a listed network that is
   * not `attested` is dropped silently, before its human check is sent to
   * Turnstile. An attested one goes on, to be held (a shared carrier address
   * may be listed for someone else's abuse). A key with a human check then
   * has the token checked: a missing or failed token drops the item
   * silently, and Turnstile not answering is a 503.
   */
  async function screen(request: Request, env: Env, app: AppEntry, text: string, attested: boolean): Promise<Screened | ItemAnswer> {
    const standing = await standingOf(request, env);
    if (standing === "listed" && !attested) return { standing, humanChecked: false, dropped: "network_reputation" };
    if (!app.requires_human_check) return { standing, humanChecked: false, dropped: undefined };
    const outcome = humanCheckOutcome(await humanCheck(request, app, text));
    if ("status" in outcome) return outcome;
    return "dropped" in outcome ? { standing, humanChecked: false, dropped: outcome.dropped } : { standing, humanChecked: true, dropped: undefined };
  }

  /** Checks the attestation headers against the exact body text. */
  async function attest(request: Request, env: Env, app: AppEntry, body: string): Promise<Attested> {
    const platform = request.headers.get("x-attest-platform");
    if (platform === "ios" && app.ios && env.ATTEST) {
      const kv = env.ATTEST;
      const given = request.headers.get("x-attest-key-id") ?? "";
      const assertion = fromBase64(request.headers.get("x-attest-assertion") ?? "");
      if (!given || !assertion) return { error: "attestation_required" };
      // Records are named by the canonical form of the key id, and the attested-key hash is made from it,
      // so one key has one record, one counter and one daily count however its id is spelt.
      const keyId = canonicalKeyId(given);
      if (keyId === undefined) return refuse(request, app.app, { reason: "unknown_key", details: ["key id is not base64 of 32 bytes"] });
      try {
        const saved = await inKeyStore(() => kv.get(`aa:${keyId}`));
        if (saved === null) return refuse(request, app.app, { reason: "unknown_key", details: ["key is not registered"] });
        const key = readKeyRecord(saved);
        if (!key) return refuse(request, app.app, { reason: "unknown_key", details: ["stored key record cannot be read"] });
        // A record from before records named their environment cannot say which build attested its key,
        // so it is answered as unknown and the install registers its key again.
        if (key.environment === undefined) return refuse(request, app.app, { reason: "unknown_key", details: ["key record names no environment"] });
        if (key.app !== app.app) return refuse(request, app.app, { reason: "wrong_app", details: ["key is registered for another app key"] });
        // A key from a development build works only with an app key in the development environment, whatever the app names.
        const here = { environment: app.ios.environment ?? "production", app_id: app.ios.app_id };
        if (key.environment !== here.environment || (key.app_id ?? here.app_id) !== here.app_id) {
          return refuse(request, app.app, { reason: "wrong_app", details: ["key is registered under another environment or app id"] });
        }
        const { counter } = await verifyAssertion({ assertion, clientData: new TextEncoder().encode(body), key, config: app.ios });
        await inKeyStore(() => kv.put(`aa:${keyId}`, JSON.stringify({ ...key, counter })));
      } catch (error) {
        if (error instanceof StorageError) return { error: "unavailable" };
        if (error instanceof AttestError) return refuse(request, app.app, { reason: error.reason, details: [error.message] });
        throw error;
      }
      return { attested: "app_attest", keyId };
    }
    if (platform === "android" && app.android && env.GOOGLE_SERVICE_ACCOUNT) {
      const token = request.headers.get("x-attest-token");
      if (!token) return { error: "attestation_required" };
      // Each token is counted against the network's budget before Google is asked, and given back
      // when Google accepts it or cannot answer, so only refused tokens use the budget up.
      let budget: Awaited<ReturnType<typeof attestBudget>>;
      try {
        budget = await attestBudget(request, env);
      } catch (error) {
        if (error instanceof CountUnavailable) return { error: "unavailable" };
        throw error;
      }
      if (budget && !budget.allowed) return { error: "rate_limited", retryAfter: budget.retryAfter };
      try {
        await integrity.verify({
          token,
          requestHash: hex(await sha256(body)),
          config: app.android,
          account: JSON.parse(env.GOOGLE_SERVICE_ACCOUNT) as ServiceAccount,
        });
      } catch (error) {
        // Google failing, or a service account that cannot be read, is not the app's fault.
        if (error instanceof IntegrityUnavailable || error instanceof SyntaxError) {
          await budget?.giveBack();
          return { error: "unavailable" };
        }
        if (error instanceof IntegrityError) return refuse(request, app.app, { reason: error.reason, details: [error.message] });
        await budget?.giveBack();
        throw error;
      }
      await budget?.giveBack();
      return { attested: "play_integrity" };
    }
    return { error: "attestation_required" };
  }

  /**
   * Counts one more on the client network's attestation budget
   * (ATTEST_ORIGIN_DAILY_LIMIT): whether it was under the limit, and how to
   * give the count back. Undefined when the intake saw no client address.
   */
  async function attestBudget(request: Request, env: Env): Promise<{ allowed: boolean; retryAfter: number; giveBack: () => Promise<void> } | undefined> {
    const network = networkPrefix(request.headers.get("cf-connecting-ip") ?? "");
    if (network === undefined) return undefined;
    const nowMs = deps.now();
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const origin = await hashDevice(env.DEVICE_SALT, `ip:${network}`);
    const session = countSession(countStore(env), day, nowMs);
    const { allowed, retryAfter } = await session.check([{ key: `at:${day}:${origin}`, limit: ATTEST_ORIGIN_DAILY_LIMIT }]);
    return { allowed, retryAfter, giveBack: () => session.giveBack().catch((error: unknown) => console.warn(`giving back an attestation count failed: ${String(error)}`)) };
  }

  /** `POST /v1/attest/challenge`: a one-time challenge for an App Attest attestation. Counted per network before it is stored. */
  async function challenge(request: Request, env: Env, app: AppEntry, cors: Record<string, string>): Promise<Response> {
    if (!app.ios || !env.ATTEST) return json(404, { error: "not_found" }, cors);
    const kv = env.ATTEST;
    try {
      const budget = await attestBudget(request, env);
      if (budget && !budget.allowed) return limited(budget.retryAfter, cors);
      const value = toBase64Url(random(32));
      await inKeyStore(() => kv.put(`ac:${value}`, app.app, { expirationTtl: CHALLENGE_TTL_SECONDS }));
      return json(200, { challenge: value }, cors);
    } catch (error) {
      if (error instanceof StorageError || error instanceof CountUnavailable) return unavailable(cors);
      throw error;
    }
  }

  /** `POST /v1/attest/register`: checks an install's attestation and keeps its key. */
  async function register(request: Request, env: Env, app: AppEntry, text: string, cors: Record<string, string>): Promise<Response> {
    if (!app.ios || !env.ATTEST) return json(404, { error: "not_found" }, cors);
    let body: { key_id?: unknown; attestation?: unknown; challenge?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return json(400, { error: "invalid", details: ["body must be JSON"] }, cors);
    }
    const { key_id: sentKeyId, challenge: given } = body;
    const attestation = typeof body.attestation === "string" ? fromBase64(body.attestation) : undefined;
    if (typeof sentKeyId !== "string" || !/^[A-Za-z0-9+/=_-]{40,64}$/.test(sentKeyId) || typeof given !== "string" || !attestation) {
      return json(400, { error: "invalid", details: ["key_id, attestation (base64) and challenge are required"] }, cors);
    }
    // Any spelling of the key id's 32 bytes is taken, and the record is named by the standard padded
    // form, so one key has one record, one counter and one daily count however its id is spelt.
    const keyId = canonicalKeyId(sentKeyId);
    if (keyId === undefined) return json(400, { error: "invalid", details: ["key_id must be base64 of 32 bytes"] }, cors);
    const network = networkPrefix(request.headers.get("cf-connecting-ip") ?? "");
    if (network !== undefined) {
      const day = new Date(deps.now()).toISOString().slice(0, 10);
      const origin = await hashDevice(env.DEVICE_SALT, `ip:${network}`);
      const limit = await checkCounters(countStore(env), day, [{ key: `r:${day}:${origin}`, limit: REGISTER_ORIGIN_DAILY_LIMIT }], deps.now()).catch(countsUnavailable);
      if (limit === undefined) return unavailable(cors);
      // Counted before the attestation is checked, so failed attempts count too.
      if (!limit.allowed) return limited(limit.retryAfter, cors);
    }
    const kv = env.ATTEST;
    try {
      // A challenge is used once, by the app it was issued to.
      const issuedTo = await inKeyStore(() => kv.get(`ac:${given}`));
      await inKeyStore(() => kv.delete(`ac:${given}`));
      if (issuedTo !== app.app) return json(401, refuse(request, app.app, { reason: "malformed", details: ["unknown or used challenge"] }), cors);
      // A key is registered once, so a key cannot be moved to another install's record.
      if ((await inKeyStore(() => kv.get(`aa:${keyId}`))) !== null) {
        return json(409, refuse(request, app.app, { reason: "malformed", details: ["key is already registered"] }), cors);
      }
      const { publicKey } = await verifyAttestation({
        attestation,
        keyId,
        challenge: given,
        config: app.ios,
        now: deps.now(),
        ...(deps.appAttestRoot ? { rootPem: deps.appAttestRoot } : {}),
      });
      const key: AttestedKey = { app: app.app, public_key: publicKey, counter: 0, environment: app.ios.environment ?? "production", app_id: app.ios.app_id };
      await inKeyStore(() => kv.put(`aa:${keyId}`, JSON.stringify(key)));
    } catch (error) {
      if (error instanceof StorageError) return unavailable(cors);
      if (error instanceof AttestError) return json(401, refuse(request, app.app, { reason: error.reason, details: [error.message] }), cors);
      throw error;
    }
    return json(201, { key_id: sentKeyId }, cors);
  }

  /**
   * `POST /v1/photos`: a photo of a place. The meta (a `photo` submission) is
   * the base64url `x-photo-meta` header, and the attestation covers its text.
   * The body is the full size JPEG followed by the thumbnail, with the sizes
   * and SHA-256 the meta gives. Both files go to the private pending bucket,
   * and the stored item to the inbox like any other feedback: queued with
   * RECENT_LIST, written at once without it.
   */
  async function photo(request: Request, env: Env, app: AppEntry, cors: Record<string, string>): Promise<Response> {
    if (!env.PHOTOS_PENDING) return json(404, { error: "not_found" }, cors);
    if (app.kinds && !app.kinds.includes("feedback")) return json(403, { error: "type_not_allowed_for_app_key" }, cors);
    if (app.report_kinds || app.requires_human_check) return json(403, { error: "type_not_allowed_for_app_key" }, cors);
    const declared = Number(request.headers.get("content-length") ?? 0);
    if (declared > MAX_PHOTO_BODY_BYTES) return json(413, { error: "too_large" }, cors);
    const header = request.headers.get("x-photo-meta") ?? "";
    const metaBytes = header.length <= MAX_PHOTO_META_CHARS ? fromBase64(header) : undefined;
    if (!metaBytes) return json(400, { error: "invalid", details: ["x-photo-meta must be base64url JSON"] }, cors);
    const text = new TextDecoder().decode(metaBytes);
    let meta: unknown;
    try {
      meta = JSON.parse(text);
    } catch {
      return json(400, { error: "invalid", details: ["x-photo-meta must be base64url JSON"] }, cors);
    }
    const nowMs = deps.now();
    const checked = validateSubmission(meta, new Date(nowMs));
    if (!checked.ok) return json(400, { error: "invalid", details: checked.errors }, cors);
    if (checked.value.type !== "photo") return json(400, { error: "invalid", details: ["type must be photo"] }, cors);
    const submission = checked.value as PhotoSubmission;
    // Refused before anything is counted, so an old app's tries cost the traveller nothing.
    const minimum = minimumAppVersion(env.PHOTO_MIN_APP_VERSION);
    if (minimum && !appVersionAtLeast(submission.app_version, minimum)) return json(403, { error: "app_update_required", minimum }, cors);
    // An upload sent again after its answer was lost gets the first answer, and nothing is stored or counted.
    const key = requestKey(request);
    if (key === "invalid") return json(400, { error: "invalid", details: [INVALID_KEY] }, cors);
    if (key && env.RECENT_LIST) {
      const kept = (await keptAnswers(env.RECENT_LIST, app.app, [key])).get(key);
      if (kept) return json(kept.status, kept.body, cors);
    }

    let proof: { attested: "app_attest" | "play_integrity"; keyId?: string } | undefined;
    if (app.requires_attestation) {
      const result = await attest(request, env, app, text);
      if ("error" in result) return refusedOrUnavailable(result, cors);
      proof = result;
    }

    const body = new Uint8Array(await request.arrayBuffer());
    const { full_bytes, thumb_bytes, full_sha256, thumb_sha256, focus, caption, taken } = submission.photo;
    if (body.length > MAX_PHOTO_BODY_BYTES) return json(413, { error: "too_large" }, cors);
    if (body.length !== full_bytes + thumb_bytes) {
      return json(400, { error: "invalid", details: ["body length must be photo.full_bytes plus photo.thumb_bytes"] }, cors);
    }
    const full = body.subarray(0, full_bytes);
    const thumb = body.subarray(full_bytes);
    const size = jpegSize(full);
    if (!isJpeg(full) || !isJpeg(thumb) || !size || !jpegSize(thumb)) return json(400, { error: "not_jpeg" }, cors);
    if (hex(await sha256(full)) !== full_sha256 || hex(await sha256(thumb)) !== thumb_sha256) {
      return json(400, { error: "sha256_mismatch" }, cors);
    }
    if (env.PHOTO_REFUSE_METADATA === "on") {
      // `other` is taken: SDKs before 0.48.0 leave those segments in.
      const metadata = [...new Set([...jpegMetadata(full), ...jpegMetadata(thumb)])].filter((kind) => kind !== "other");
      if (metadata.length > 0) return json(422, { error: "photo_metadata", metadata }, cors);
    }

    const received = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z");
    const day = received.slice(0, 10);
    const device = await hashDevice(env.DEVICE_SALT, submission.device);
    const network = networkPrefix(request.headers.get("cf-connecting-ip") ?? "");
    const origin = network === undefined ? undefined : await hashDevice(env.DEVICE_SALT, `ip:${network}`);
    const contributor = await hashContributor(env.DEVICE_SALT, app.app, submission.contributor!);
    const attestKey = proof?.keyId ? `ak_${await saltedHash(env.DEVICE_SALT, `key:${proof.keyId}`)}` : undefined;
    const counters = itemCounters(day, device, app.app, app.daily_limit, "feedback", origin, [
      { prefix: "c", id: contributor, limit: app.contributor_daily_limit ?? CONTRIBUTOR_DAILY_LIMIT },
      { prefix: "p", id: contributor, limit: PHOTO_CONTRIBUTOR_DAILY_LIMIT },
      ...(attestKey ? [{ prefix: "k", id: attestKey, limit: ATTEST_KEY_DAILY_LIMIT }] : []),
    ]);
    const limit = await checkAndCount(countStore(env), day, counters, nowMs).catch(countsUnavailable);
    if (limit === undefined) return storageUnavailable(cors);
    if (!limit.allowed) return limited(limit.retryAfter, cors);
    // Counted at once, before SafeSearch and the bucket, so uploads that are refused or fail still count
    // and a flood of them can't run up the Vision bill.

    // After the limits, so a flood of uploads can't run up the Vision bill.
    let ratings: SafeSearchRatings | "unchecked" | undefined;
    if (env.SAFESEARCH === "on") {
      let account: ServiceAccount | undefined;
      try {
        account = env.GOOGLE_SERVICE_ACCOUNT ? (JSON.parse(env.GOOGLE_SERVICE_ACCOUNT) as ServiceAccount) : undefined;
      } catch {
        account = undefined;
      }
      // Both files are served, so both are rated, and the worse verdict decides.
      const fullRatings = account ? await safeSearch.rate(full, account) : "unchecked";
      if (verdict(fullRatings) === "refuse") return json(422, { error: "photo_not_allowed" }, cors);
      const thumbRatings = account ? await safeSearch.rate(thumb, account) : "unchecked";
      if (verdict(thumbRatings) === "refuse") return json(422, { error: "photo_not_allowed" }, cors);
      ratings = worseRatings(fullRatings, thumbRatings);
    }

    const ulidText = ulid(nowMs, deps.randomBytes);
    const id = `fb_${ulidText}`;
    const photoId = `pho_${ulidText}`;
    const keys = [`${photoId}/full.jpg`, `${photoId}/thumb.jpg`];
    const stored = {
      id,
      received,
      app: app.app,
      type: "photo",
      place: submission.place,
      device,
      ...(origin ? { origin } : {}),
      contributor,
      ...(proof ? { attested: proof.attested } : {}),
      ...(attestKey ? { attest_key: attestKey } : {}),
      app_version: submission.app_version,
      consent: true,
      photo: {
        full_sha256,
        full_bytes,
        thumb_sha256,
        thumb_bytes,
        width: size.width,
        height: size.height,
        ...(focus ? { focus } : {}),
        ...(caption !== undefined ? { caption } : {}),
        ...(taken !== undefined ? { taken } : {}),
        ...(ratings ? { safesearch: ratings } : {}),
      },
    } as StoredFeedback;
    const customMetadata = { place: submission.place, contributor };
    const file = { id, path: `pending/${day}/${id}.json`, content: `${JSON.stringify(stored, null, 2)}\n` };
    try {
      await env.PHOTOS_PENDING.put(keys[0]!, full, { httpMetadata: { contentType: "image/jpeg" }, customMetadata });
      await env.PHOTOS_PENDING.put(keys[1]!, thumb, { httpMetadata: { contentType: "image/jpeg" }, customMetadata });
      // With RECENT_LIST the record is queued like any other item, and the scheduled job writes a
      // minute's photos to the inbox in one commit (inbox-queue.ts). Without it, one commit each.
      // Its progress row (GET /v1/photos/progress) goes in the same batch, under the photo id.
      if (env.RECENT_LIST) {
        const held = ratings === undefined || verdict(ratings) !== "hold" ? undefined : ratings === "unchecked" ? "check_unavailable" : "safesearch";
        await env.RECENT_LIST.batch([
          queueStatement(env.RECENT_LIST, file, deps.now()),
          photoReceivedStatement(env.RECENT_LIST, { id: photoId, received, place: submission.place }, held),
          ...(key ? [keepAnswer(env.RECENT_LIST, app.app, key, { status: 202, body: { id: photoId } }, received)] : []),
        ]);
      }
      else await github.createFile(inboxConfig(env), env.INBOX_BRANCH ?? "main", file.path, file.content, `Add ${id}`);
    } catch {
      // Files without an inbox item would never be reviewed, so they go too.
      await env.PHOTOS_PENDING.delete(keys).catch(() => undefined);
      return storageUnavailable(cors);
    }
    return json(202, { id: photoId }, cors);
  }

  /**
   * `GET /v1/photos/review/<photo id>/<full|thumb>.jpg?expires=&sig=`: a held
   * photo from the private pending bucket, for the person checking the review
   * PR, when the link the apply run signed is good and current. Every refusal
   * answers 404, so a link can't be told apart from a missing photo. Never
   * cached, never indexed.
   */
  async function reviewPreview(env: Env, url: URL, photoId: string, size: "full" | "thumb"): Promise<Response> {
    const missing = () => json(404, { error: "not_found" }, { "cache-control": "no-store" });
    if (!env.REVIEW_PREVIEW_SECRET || !env.PHOTOS_PENDING?.get) return missing();
    const good = await verifyPreview(
      env.REVIEW_PREVIEW_SECRET,
      photoId,
      url.searchParams.get("expires") ?? "",
      url.searchParams.get("sig") ?? "",
      deps.now(),
    );
    if (!good) return missing();
    const object = await env.PHOTOS_PENDING.get(`${photoId}/${size}.jpg`);
    if (!object) return missing();
    return new Response(object.body, {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "content-length": String(object.size),
        "cache-control": "private, no-store",
        "x-robots-tag": "noindex, nofollow",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    });
  }

  /**
   * `POST /v1/photos/pass`: a photo pass for an attested install. The body is
   * `{ "type": "photo_pass", "device", "app_version", "time" }`, with `time`
   * the phone's clock, so a captured request stops working within minutes.
   * Only app keys that require attestation get passes, and development keys
   * with `photo_pass_unattested`.
   */
  async function photoPass(request: Request, env: Env, app: AppEntry, text: string, cors: Record<string, string>): Promise<Response> {
    if (!env.PHOTO_PASS_SECRET || !env.PHOTOS_PENDING) return json(404, { error: "not_found" }, cors);
    if (!app.requires_attestation && !app.photo_pass_unattested) {
      return json(403, { error: "attestation_not_required_for_app_key" }, cors);
    }
    let body: { type?: unknown; device?: unknown; app_version?: unknown; time?: unknown };
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return json(400, { error: "invalid", details: ["body must be JSON"] }, cors);
    }
    const nowMs = deps.now();
    const sent = typeof body.time === "string" ? Date.parse(body.time) : NaN;
    if (
      body.type !== "photo_pass" ||
      typeof body.device !== "string" ||
      !UUID.test(body.device) ||
      typeof body.app_version !== "string" ||
      body.app_version.length === 0 ||
      body.app_version.length > 32
    ) {
      return json(400, { error: "invalid", details: ["type photo_pass, device (a UUID), app_version and time are required"] }, cors);
    }
    if (!Number.isFinite(sent) || Math.abs(sent - nowMs) > PASS_CLOCK_SKEW_MS) return json(400, { error: "clock_skew" }, cors);
    if (app.requires_attestation) {
      const proof = await attest(request, env, app, text);
      if ("error" in proof) return refusedOrUnavailable(proof, cors);
    }

    const day = new Date(nowMs).toISOString().slice(0, 10);
    const device = await hashDevice(env.DEVICE_SALT, body.device);
    const network = networkPrefix(request.headers.get("cf-connecting-ip") ?? "");
    const counters = [{ key: `pp:${day}:${device}`, limit: PASS_DEVICE_DAILY_LIMIT }];
    if (network !== undefined) counters.push({ key: `ppn:${day}:${await hashDevice(env.DEVICE_SALT, `ip:${network}`)}`, limit: PASS_ORIGIN_DAILY_LIMIT });
    const limit = await checkCounters(countStore(env), day, counters, nowMs).catch(countsUnavailable);
    if (limit === undefined) return unavailable(cors);
    if (!limit.allowed) return limited(limit.retryAfter, cors);

    const expires = Math.floor(nowMs / 1000) + PASS_TTL_SECONDS;
    // The install the pass names, for the photo server's per-install limit: a salted hash of the device id the
    // app keeps, so it stays the same across renewals, and unlike the hash the counters above use.
    const install = await hashDevice(env.DEVICE_SALT, `pass-install:${body.device}`);
    const pass = await signPass(env.PHOTO_PASS_SECRET, app.app, expires, install);
    return json(200, { pass, expires: new Date(expires * 1000).toISOString().replace(/\.\d{3}Z$/, "Z") }, cors);
  }

  /**
   * `GET /v1/places/recent`: new places that are `shown` or `confirmed`, and
   * the recent changes to released places (`changes`, see decide.ts), and
   * the values waiting for a second source (`unconfirmed_values`, see
   * `listUnconfirmed`), optionally within `bbox=west,south,east,north` grown out to whole
   * degrees. Public, like the data, and cached at the edge by that box, so the
   * recent list is read at most once per cache period for each box in each location.
   * The cached copy has no CORS headers; they are added here.
   */
  async function recentPlaces(request: Request, env: Env, url: URL, cors: Record<string, string>): Promise<Response> {
    if (!env.RECENT_LIST) return json(404, { error: "not_found" }, cors);
    const box = url.searchParams.get("bbox");
    const parsed = box === null ? undefined : parseBbox(box);
    if (box !== null && !parsed) return json(400, { error: "invalid", details: ["bbox must be west,south,east,north in degrees"] }, cors);
    const bbox = parsed && snapBbox(parsed);
    const withCors = (response: Response) => {
      const out = new Response(response.body, response);
      for (const [name, value] of Object.entries(cors)) out.headers.set(name, value);
      return out;
    };
    // Keyed by the snapped box alone, so other query parameters can't split the cache.
    const cacheKey = new Request(`${url.origin}${url.pathname}${bbox ? `?bbox=${bbox.join(",")}` : ""}`, { method: "GET" });
    const hit = await deps.cache?.match(cacheKey);
    if (hit) return withCors(hit);
    const nowMs = deps.now();
    const [places, changes, unconfirmedValues, release] = await Promise.all([
      listPlaces(env.RECENT_LIST, new Date(nowMs).toISOString(), bbox),
      listChanges(env.RECENT_LIST, nowMs, bbox),
      listUnconfirmed(env.RECENT_LIST, nowMs, bbox),
      latestRelease(env.RECENT_LIST),
    ]);
    const response = json(200, { places, changes, unconfirmed_values: unconfirmedValues, ...(release ? { release } : {}) }, { "cache-control": `public, max-age=${RECENT_CACHE_SECONDS}` });
    await deps.cache?.put(cacheKey, response.clone());
    return withCors(response);
  }

  /**
   * Checks a call from the apply run or the data release: `authorization:
   * Bearer <PLACES_TOKEN>`. The recent list's database, or a Response when the call is refused.
   */
  async function placesDb(request: Request, env: Env, cors: Record<string, string>): Promise<D1Like | Response> {
    if (!env.RECENT_LIST || !env.PLACES_TOKEN) return json(404, { error: "not_found" }, cors);
    const given = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    // Compared as hashes, so the time taken says nothing about the token.
    if (hex(await sha256(given)) !== hex(await sha256(env.PLACES_TOKEN))) return json(401, { error: "unauthorised" }, cors);
    return env.RECENT_LIST;
  }

  /**
   * `GET /v1/health/queue`, with `authorization: Bearer <PLACES_TOKEN>`: how
   * far behind the inbox queue is, `{ "queued", "oldest_age_seconds" }`
   * (null when nothing waits), `stale` once the oldest has waited more than
   * 15 minutes, and `stuck`, the items GitHub has refused 5 times or more.
   */
  async function queueHealth(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const db = await placesDb(request, env, cors);
    if (db instanceof Response) return db;
    const { queued, oldest_age_ms: age, stuck } = await queueBacklog(db, deps.now());
    return json(200, { queued, oldest_age_seconds: age === null ? null : Math.floor(age / 1000), stale: age !== null && age > STALE_QUEUE_MS, stuck }, cors);
  }

  /**
   * `GET /v1/place-index/cells`, for the data release: the hash of every map
   * cell the place index holds, so the release sends only the cells that changed.
   */
  async function placeIndexCells(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const db = await placesDb(request, env, cors);
    if (db instanceof Response) return db;
    return json(200, { cells: await cellHashes(db) }, cors);
  }

  /**
   * `PUT /v1/place-index`, for the data release: the cells of the place index
   * that changed, as NDJSON (gzipped or not) with `authorization: Bearer
   * <PLACES_TOKEN>`. Each named cell is replaced in one transaction.
   */
  async function putPlaceIndex(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const db = await placesDb(request, env, cors);
    if (db instanceof Response) return db;
    const text = await readIndexBody(request, MAX_PLACE_INDEX_BYTES);
    if (text === "too_large") return json(413, { error: "too_large" }, cors);
    if (text === "invalid") return json(400, { error: "invalid", details: ["the body does not gunzip"] }, cors);
    const update = parsePlaceIndex(text);
    if ("problems" in update) return json(400, { error: "invalid", details: update.problems }, cors);
    await replaceCells(db, update, new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, "Z"));
    return json(200, { cells: update.cells.length, places: update.places }, cors);
  }

  /**
   * `POST /v1/release`, for the data release once it has loaded the place
   * index: `{ "data_version", "layout_version"? }` with `authorization:
   * Bearer <PLACES_TOKEN>`. The recent list then names it as `release`, with
   * the time the intake was told. An older release than the one it has
   * changes nothing. A `data_version` that is not a release name, or is
   * dated more than 7 days ahead of the intake's clock, is refused with 400.
   * Answers the newest release it has.
   */
  async function announceRelease(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, 1024);
    if (call instanceof Response) return call;
    const release = parseRelease(call.body, deps.now());
    if ("problems" in release) return json(400, { error: "invalid", details: release.problems }, cors);
    const published = new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
    return json(200, { release: await recordRelease(call.db, release, published) }, cors);
  }

  /**
   * Reads the body of a call from the apply run, after checking its
   * `authorization: Bearer <PLACES_TOKEN>`. A Response when the call is refused.
   */
  async function placesCall(
    request: Request,
    env: Env,
    cors: Record<string, string>,
    maxBytes: number,
  ): Promise<{ db: D1Like; body: Record<string, unknown> } | Response> {
    const db = await placesDb(request, env, cors);
    if (db instanceof Response) return db;
    const text = await request.text();
    if (new TextEncoder().encode(text).length > maxBytes) return json(413, { error: "too_large" }, cors);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { db, body: typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {} };
  }

  /**
   * `POST /v1/places/recent/remove`, for the apply run once the places are in
   * the data or withdrawn: `{ "ids": [...] }` with `authorization: Bearer
   * <PLACES_TOKEN>`. Each place is marked with `in_data_at`, from the intake's
   * clock the first time only, and stays on the list with its current standing
   * for 7 days from then, when the scheduled job deletes it.
   */
  async function removeRecent(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, MAX_BODY_BYTES * 4);
    if (call instanceof Response) return call;
    const ids = call.body.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_REMOVE_IDS || !ids.every(isPlaceId)) {
      return json(400, { error: "invalid", details: [`ids must be 1 to ${MAX_REMOVE_IDS} place ids`] }, cors);
    }
    await markPlacesInData(call.db, ids as string[], new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, "Z"));
    return json(200, { removed: ids.length }, cors);
  }

  /**
   * `POST /v1/places/recent/block`, for the apply run: `{ "contributors": [...] }`,
   * the whole block list as hashed contributor ids, with `authorization: Bearer
   * <PLACES_TOKEN>`. It replaces the list the intake keeps.
   */
  async function blockRecent(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    // Each id is 20 characters, and a little more in JSON.
    const call = await placesCall(request, env, cors, MAX_BLOCKED_CONTRIBUTORS * 24 + 1024);
    if (call instanceof Response) return call;
    const contributors = call.body.contributors;
    const isHashed = (c: unknown) => typeof c === "string" && /^ctr_[0-9a-f]{16}$/.test(c);
    if (!Array.isArray(contributors) || contributors.length > MAX_BLOCKED_CONTRIBUTORS || !contributors.every(isHashed)) {
      return json(400, { error: "invalid", details: [`contributors must be up to ${MAX_BLOCKED_CONTRIBUTORS} hashed contributor ids`] }, cors);
    }
    await setBlockList(call.db, contributors as string[]);
    return json(200, { blocked: new Set(contributors).size }, cors);
  }

  /**
   * `POST /v1/places/recent/trust`, for the apply run: `{ "contributors": [...] }`,
   * every contributor trusted from their track record, as hashed contributor
   * ids, with `authorization: Bearer <PLACES_TOKEN>`. It replaces the list the
   * intake keeps, so a contributor left off it is no longer trusted.
   */
  async function trustRecent(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, MAX_TRUSTED_CONTRIBUTORS * 24 + 1024);
    if (call instanceof Response) return call;
    const contributors = call.body.contributors;
    const isHashed = (c: unknown) => typeof c === "string" && /^ctr_[0-9a-f]{16}$/.test(c);
    if (!Array.isArray(contributors) || contributors.length > MAX_TRUSTED_CONTRIBUTORS || !contributors.every(isHashed)) {
      return json(400, { error: "invalid", details: [`contributors must be up to ${MAX_TRUSTED_CONTRIBUTORS} hashed contributor ids`] }, cors);
    }
    await setTrustList(call.db, contributors as string[]);
    return json(200, { trusted: new Set(contributors).size }, cors);
  }

  /** The `ids` of a call from the apply run: 1 to 500 feedback ids. A Response when they are not. */
  function feedbackIds(body: Record<string, unknown>, cors: Record<string, string>): string[] | Response {
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_REMOVE_IDS || !ids.every(isFeedbackId)) {
      return json(400, { error: "invalid", details: [`ids must be 1 to ${MAX_REMOVE_IDS} feedback ids`] }, cors);
    }
    return ids as string[];
  }

  /**
   * `POST /v1/places/recent/in-data`, for the apply run once the data's main
   * branch holds the changes: `{ "ids": [...], "at": "<ISO time>" }`, the
   * feedback ids and the run's time, with `authorization: Bearer
   * <PLACES_TOKEN>`. Their recent changes are kept for 7 days from `at`, or
   * from now when `at` is later.
   */
  async function inDataRecent(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, MAX_BODY_BYTES * 4);
    if (call instanceof Response) return call;
    const ids = feedbackIds(call.body, cors);
    if (ids instanceof Response) return ids;
    const at = call.body.at;
    if (typeof at !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(at) || Number.isNaN(Date.parse(at))) {
      return json(400, { error: "invalid", details: ["at must be an ISO 8601 UTC time"] }, cors);
    }
    const nowMs = deps.now();
    const when = new Date(Math.min(Date.parse(at), nowMs)).toISOString().replace(/\.\d{3}Z$/, "Z");
    return json(200, { marked: await markInData(call.db, ids, when) }, cors);
  }

  /**
   * `POST /v1/places/recent/overruled`, for the apply run: `{ "ids": [...],
   * "refused": [...] }`, the feedback ids it decided other than applying them
   * and, among them, the ones it refused, with `authorization: Bearer
   * <PLACES_TOKEN>`. Their recent changes leave the list at once, and only the
   * refused ones count against their contributor. `refused` may be left out.
   */
  async function overruledRecent(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, MAX_BODY_BYTES * 8);
    if (call instanceof Response) return call;
    const ids = feedbackIds(call.body, cors);
    if (ids instanceof Response) return ids;
    const refused = call.body.refused ?? [];
    if (!Array.isArray(refused) || refused.length > MAX_REMOVE_IDS || !refused.every(isFeedbackId)) {
      return json(400, { error: "invalid", details: [`refused must be up to ${MAX_REMOVE_IDS} feedback ids`] }, cors);
    }
    return json(200, { removed: await overrule(call.db, ids, refused as string[]) }, cors);
  }

  /**
   * `POST /v1/places/recent/doubt-cases`, for the apply run: `{ "cases": [{
   * "place", "fact", "value", "taken_down_at", "feedback_id" }] }`, the facts
   * it took down after doubts in the last 90 days, with `authorization: Bearer
   * <PLACES_TOKEN>`. Each opens the case a takedown at send time opens (see
   * `openDoubtCases`), and sending them again changes nothing.
   */
  async function doubtCasesRecent(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, MAX_BODY_BYTES * 16);
    if (call instanceof Response) return call;
    const cases = call.body.cases;
    const isCase = (c: unknown): c is DoubtCase => {
      if (typeof c !== "object" || c === null) return false;
      const { place, fact, value, taken_down_at: at, feedback_id: id } = c as Record<string, unknown>;
      return isPlaceId(place) && isDoubtFact(fact) && isValidFactValue(fact, value) && isIsoSeconds(at) && isFeedbackId(id);
    };
    if (!Array.isArray(cases) || cases.length === 0 || cases.length > MAX_REMOVE_IDS || !cases.every(isCase)) {
      return json(400, { error: "invalid", details: [`cases must be 1 to ${MAX_REMOVE_IDS} facts taken down after doubts`] }, cors);
    }
    const opened = await openDoubtCases(
      call.db,
      cases.map(({ place, fact, value, taken_down_at, feedback_id }) => ({ place, fact, value, taken_down_at, feedback_id })),
    );
    return json(200, { opened }, cors);
  }

  /**
   * `POST /v1/places/recent/freezes`, for the apply run: `{ "freezes": [{
   * "place", "fact", "frozen_at", "lifted_at"? }], "complete"? }`, the places
   * it froze over conflicting values in the last 90 days, with `lifted_at`
   * once the reviewer's value is in the data or the freeze expired, and
   * `authorization: Bearer <PLACES_TOKEN>`. A frozen place's fact changes
   * are held as `disputed` (see `recordFreezes`), and sending them again
   * changes nothing. With `complete: true` the list is all the apply holds
   * (it may be empty), and a freeze the intake found at send time that is
   * not on it is lifted once it is a day old (`liftUnheld`).
   */
  async function freezesRecent(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, MAX_BODY_BYTES * 16);
    if (call instanceof Response) return call;
    const { freezes, complete } = call.body;
    const isFreeze = (f: unknown): f is { place: string; fact: string; frozen_at: string; lifted_at?: string } => {
      if (typeof f !== "object" || f === null) return false;
      const { place, fact, frozen_at: frozenAt, lifted_at: liftedAt } = f as Record<string, unknown>;
      return isPlaceId(place) && isFactName(fact) && isIsoSeconds(frozenAt) && (liftedAt === undefined || isIsoSeconds(liftedAt));
    };
    const least = complete === true ? 0 : 1;
    if (
      (complete !== undefined && typeof complete !== "boolean") ||
      !Array.isArray(freezes) ||
      freezes.length < least ||
      freezes.length > MAX_REMOVE_IDS ||
      !freezes.every(isFreeze)
    ) {
      return json(400, { error: "invalid", details: [`freezes must be ${least} to ${MAX_REMOVE_IDS} frozen places`] }, cors);
    }
    const sent = freezes.map(({ place, fact, frozen_at, lifted_at }) => ({ place, fact, frozen_at, ...(lifted_at !== undefined ? { lifted_at } : {}) }));
    const written = await recordFreezes(call.db, sent);
    const lifted = complete === true ? await liftUnheld(call.db, sent, deps.now()) : 0;
    return json(200, { written, lifted }, cors);
  }

  /**
   * `GET /v1/feedback/progress?ids=fb_...,fb_...`: where each of 1 to 100
   * contributions is, by the id the intake answered when it was sent. Public,
   * like the recent list, and never cached at the edge. Answers `{ "items" }`
   * in the order asked, `{ id, state: "unknown" }` for an id it keeps nothing
   * for, and 400 when an id is not a feedback id.
   */
  async function getProgress(env: Env, url: URL, cors: Record<string, string>): Promise<Response> {
    if (!env.RECENT_LIST) return json(404, { error: "not_found" }, cors);
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter((id) => id !== "");
    if (ids.length === 0 || ids.length > MAX_PROGRESS_IDS || !ids.every(isFeedbackId)) {
      return json(400, { error: "invalid", details: [`ids must be 1 to ${MAX_PROGRESS_IDS} feedback ids, separated by commas`] }, cors);
    }
    return json(200, { items: await readProgress(env.RECENT_LIST, ids, deps.now()) }, cors);
  }

  /**
   * `POST /v1/feedback/progress`, for the apply run: `{ "items": [{ id,
   * state, reason?, by?, place?, decided_at?, in_data_at? }] }`, 1 to 500 of
   * them, with `authorization: Bearer <PLACES_TOKEN>`. `state` is `waiting`,
   * `accepted`, `held`, `refused` (with `by`: `rules` or `reviewer`) or
   * `in_data` (with `in_data_at`). See `recordProgress` for how a row moves.
   */
  async function postProgress(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    const call = await placesCall(request, env, cors, MAX_BODY_BYTES * 32);
    if (call instanceof Response) return call;
    const items = call.body.items;
    const isUpdate = (value: unknown): value is ProgressUpdate => {
      if (typeof value !== "object" || value === null) return false;
      const { id, state, reason, by, place, decided_at: decided, in_data_at: inData } = value as Record<string, unknown>;
      return (
        isFeedbackId(id) &&
        (PROGRESS_UPDATE_STATES as readonly unknown[]).includes(state) &&
        (reason === undefined || (typeof reason === "string" && reason.length <= 1000)) &&
        (state === "refused" ? by === "rules" || by === "reviewer" : by === undefined) &&
        (place === undefined || isPlaceId(place)) &&
        (decided === undefined || isIsoSeconds(decided)) &&
        (state === "in_data" ? isIsoSeconds(inData) : inData === undefined)
      );
    };
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_PROGRESS_ITEMS || !items.every(isUpdate)) {
      return json(400, { error: "invalid", details: [`items must be 1 to ${MAX_PROGRESS_ITEMS} progress updates`] }, cors);
    }
    return json(200, { updated: await recordProgress(call.db, items, deps.now()) }, cors);
  }

  /**
   * `GET /v1/photos/progress?ids=pho_...,pho_...`: where each of 1 to 100
   * photos is, by the photo id the upload answered. Only on a photo intake
   * (one with a photo bucket and RECENT_LIST). Public and never cached, as
   * for feedback, with the same answer: `{ "items" }` in the order asked,
   * `unknown` for an id it keeps nothing for, and 400 when an id is not a
   * photo id. Read from D1 only.
   */
  async function getPhotoProgress(env: Env, url: URL, cors: Record<string, string>): Promise<Response> {
    if (!env.RECENT_LIST || !env.PHOTOS_PENDING) return json(404, { error: "not_found" }, cors);
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter((id) => id !== "");
    if (ids.length === 0 || ids.length > MAX_PROGRESS_IDS || !ids.every(isPhotoId)) {
      return json(400, { error: "invalid", details: [`ids must be 1 to ${MAX_PROGRESS_IDS} photo ids, separated by commas`] }, cors);
    }
    return json(200, { items: await readProgress(env.RECENT_LIST, ids, deps.now()) }, cors);
  }

  /**
   * `POST /v1/photos/progress`, for the photo apply run: as
   * `POST /v1/feedback/progress`, with photo ids and `held_reason` on
   * `held`, and the feedback ids of photo reports and erasures, which apps
   * read with `GET /v1/feedback/progress`. Every update carries `run_at`,
   * the run's time. See `recordPhotoProgress` for how a row moves.
   */
  async function postPhotoProgress(request: Request, env: Env, cors: Record<string, string>): Promise<Response> {
    if (!env.PHOTOS_PENDING) return json(404, { error: "not_found" }, cors);
    const call = await placesCall(request, env, cors, MAX_BODY_BYTES * 32);
    if (call instanceof Response) return call;
    const items = call.body.items;
    const isUpdate = (value: unknown): value is PhotoProgressUpdate => {
      if (typeof value !== "object" || value === null) return false;
      const { id, state, reason, by, held_reason: held, place, decided_at: decided, in_data_at: inData, run_at: runAt } = value as Record<string, unknown>;
      // A photo's progress by its photo id, or a photo report's or erasure's by its feedback id.
      return (
        (isPhotoId(id) || isFeedbackId(id)) &&
        isIsoSeconds(runAt) &&
        (PROGRESS_UPDATE_STATES as readonly unknown[]).includes(state) &&
        (reason === undefined || (typeof reason === "string" && reason.length <= 1000)) &&
        (state === "refused" ? by === "rules" || by === "reviewer" : by === undefined) &&
        (held === undefined || (state === "held" && isPhotoId(id) && (PHOTO_HELD_REASONS as readonly unknown[]).includes(held))) &&
        (place === undefined || isPlaceId(place)) &&
        (decided === undefined || isIsoSeconds(decided)) &&
        (state === "in_data" ? isIsoSeconds(inData) : inData === undefined)
      );
    };
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_PROGRESS_ITEMS || !items.every(isUpdate)) {
      return json(400, { error: "invalid", details: [`items must be 1 to ${MAX_PROGRESS_ITEMS} photo progress updates`] }, cors);
    }
    return json(200, { updated: await recordPhotoProgress(call.db, items, deps.now()) }, cors);
  }

  /**
   * What the items of one request share: the app key, the client network, the
   * time, the daily counters and the decisions made so far.
   */
  interface IntakeShared {
    request: Request;
    env: Env;
    app: AppEntry;
    nowMs: number;
    received: string;
    day: string;
    origin: string | undefined;
    counts: CountSession;
    decided: DecidedInRequest;
    nextId: () => string;
    /** A test key's request (AppEntry.test): decided as any other, and nothing is written, counted or sent out. */
    test: boolean;
  }

  /**
   * One request's items. A single item has `text`, its body, whose
   * attestation is checked once the item is read. A batch has `batch.proof`,
   * its attestation already checked over the whole body.
   */
  type IntakeHow =
    | { text: string }
    | { batch: { proof: Proof | undefined } & Screened };
  type Intake = IntakeShared & IntakeHow;

  async function newIntake(request: Request, env: Env, app: AppEntry, nowMs: number, how: IntakeHow & { nextId: () => string }): Promise<Intake> {
    const received = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z");
    const day = received.slice(0, 10);
    // Cloudflare sets CF-Connecting-IP to the client address. Only a salted hash of its network is kept.
    const network = networkPrefix(request.headers.get("cf-connecting-ip") ?? "");
    const origin = network === undefined ? undefined : await hashDevice(env.DEVICE_SALT, `ip:${network}`);
    const test = app.test === true;
    const counts = test ? NO_COUNTS : countSession(countStore(env), day, nowMs);
    return { request, env, app, nowMs, received, day, origin, counts, decided: noneDecided(), test, ...how };
  }

  /**
   * Takes one feedback or owner submission, as `POST /v1/feedback` does and
   * as each item of `POST /v1/feedback/batch` does: checks it, counts it
   * against the daily limits and decides it at send time. Answers the item's
   * refusal, or what to store for it, which the caller stores. Nothing is
   * stored here, apart from the live change the checks take (`slot`).
   */
  async function admit(intake: Intake, body: unknown): Promise<Admitted | Dropped | ItemAnswer> {
    const { request, env, app, nowMs, received, day, origin } = intake;
    // Fee reports are no longer collected. Answered before validation, so a client of any SDK version gets the same refusal.
    if (typeof body === "object" && body !== null && (body as { type?: unknown }).type === "fee") {
      return { status: 410, body: { error: "fee_retired", details: [FEE_RETIRED] } };
    }
    const checked = validateSubmission(body, new Date(nowMs));
    if (!checked.ok) return { status: 400, body: { error: "invalid", details: checked.errors } };
    // Phone numbers are stored the standard way, whichever app sent them.
    const submission = formatSubmissionPhones(checked.value);
    if ("batch" in intake && (submission.type === "photo" || submission.type === "photo_hero" || isOwnerSubmission(submission))) {
      return { status: 400, body: { error: "type_not_allowed_in_batch" } };
    }
    if (submission.type === "photo") return { status: 400, body: { error: "invalid", details: ["photos are sent to /v1/photos"] } };
    // Photo items belong to a photo service, and some withhold a photo at once: a test key sends none.
    if (intake.test && (PHOTO_TYPES.has(submission.type) || isOwnerSubmission(submission))) return { status: 403, body: { error: "test_key_not_allowed" } };
    // The host rule binds a fact report's source only: on a closure or removal it is evidence for a person (`evidenceLinkProblem`).
    if (submission.type === "report" && submission.report.kind === "fact" && submission.report.source !== undefined) {
      const refused = await sourceRefusal(env.RECENT_LIST, submission.place, submission.report.source);
      if (refused) return refused;
    }
    // Photo reports, removals and erasures belong to a photo service: an intake with a photo bucket.
    if (
      (submission.type === "photo_report" ||
        submission.type === "photo_erasure" ||
        submission.type === "photo_removal" ||
        submission.type === "photo_vote" ||
        submission.type === "photo_hero") &&
      !env.PHOTOS_PENDING
    ) {
      return { status: 404, body: { error: "photos_not_served_here" } };
    }
    if (submission.type === "photo_hero" && (!env.OWNER_CHECK_URL || !env.OWNER_CHECK_KEY)) {
      return { status: 404, body: { error: "photo_hero_not_served_here" } };
    }
    const device = await hashDevice(env.DEVICE_SALT, submission.device);
    const isOwner = isOwnerSubmission(submission);
    const kind: SubmissionKind = isOwner ? "owner" : "feedback";
    if (app.kinds && !app.kinds.includes(kind)) return { status: 403, body: { error: "type_not_allowed_for_app_key" } };
    if (app.report_kinds && (submission.type !== "report" || !app.report_kinds.includes((submission as FeedbackSubmission & { type: "report" }).report.kind))) {
      return { status: 403, body: { error: "type_not_allowed_for_app_key" } };
    }
    if (app.requires_human_check && !humanCheckAllows(submission, app.human_check!)) {
      return { status: 403, body: { error: "type_not_allowed_for_app_key" } };
    }
    // The blocklist and the human check (`screen`). A batch was screened once for all its items.
    // An owner's hero photo is proved by the owner token, which the owner check tests, so it is not attested.
    // It is still screened, as an unattested item: one from a listed network is dropped before the owner check.
    const ownerProved = submission.type === "photo_hero";
    const screened =
      "batch" in intake
        ? intake.batch
        : isOwner
          ? NOT_SCREENED
          : await screen(request, env, app, intake.text, app.requires_attestation === true && !ownerProved);
    if ("status" in screened) return screened;
    const { standing, humanChecked, dropped } = screened;
    // A human-check key sends only reports (humanCheckAllows), so the submission is feedback.
    if (dropped) return dropSilently(intake, submission as FeedbackSubmission, dropped);

    let proof: Proof | undefined;
    let contributor: string | undefined;
    // The app sent the contributor, so the traveller is signed in: only such items earn and use trust.
    let signedIn = false;
    let attestKey: string | undefined;
    let target: StoredPlace | undefined;
    let owner: "mine" | "theirs" | "unknown" | "unreadable" | undefined;
    // Whether a photo report may withhold at once: not from a blocked contributor, and when the
    // served records say whose photo it is, only from an attested install or the photo's own app.
    let reportMayWithhold = true;
    let proved = false;
    const extra: { prefix: string; id: string; limit: number }[] = [];
    // A new place's count of the day's new places from its contributor, or its install without one.
    let newPlaceCounter: Counter | undefined;
    if (!isOwner) {
      const feedback = submission as FeedbackSubmission;
      if ("batch" in intake) proof = intake.batch.proof;
      else if (app.requires_attestation && !ownerProved) {
        const result = await attest(request, env, app, intake.text);
        if ("error" in result) {
          if (result.error === "unavailable") return { status: 503, body: { error: "unavailable" }, headers: { "retry-after": "60" } };
          if (result.error === "rate_limited") return rateLimited(result.retryAfter);
          return { status: 401, body: result as unknown as Record<string, unknown> };
        }
        proof = result;
      }
      if (feedback.contributor !== undefined) {
        contributor = await hashContributor(env.DEVICE_SALT, app.app, feedback.contributor);
        // A website's id is the browser's, which anyone can reset, so a human-checked item never counts as signed in.
        signedIn = !humanChecked;
      } else if (proof?.keyId) contributor = `ctr_${await saltedHash(env.DEVICE_SALT, `contributor-key:${proof.keyId}`)}`;
      if (proof?.keyId) attestKey = `ak_${await saltedHash(env.DEVICE_SALT, `key:${proof.keyId}`)}`;
      // A signed-out install attested by Play Integrity has neither. Its new places still need a
      // contributor to list and block them by, so the hashed install stands in.
      if (contributor === undefined && proof && feedback.type === "report" && feedback.report.kind === "new_place") {
        contributor = `ctr_${await saltedHash(env.DEVICE_SALT, `contributor-device:${device}`)}`;
      }
      if (contributor === undefined && ["review", "review_report", "photo_report", "photo_erasure", "photo_removal", "photo_vote", "review_erasure"].includes(feedback.type)) {
        return { status: 400, body: { error: "contributor_required" } };
      }
      // With a proof key, only the app's server can say the account is the contributor's: a removal or
      // erasure without its signed proof is refused before anything is looked up or withheld.
      if (app.contributor_proof_key && (feedback.type === "photo_removal" || feedback.type === "photo_erasure" || feedback.type === "review_erasure")) {
        if (feedback.contributor_proof === undefined) return { status: 401, body: { error: "proof_required" } };
        const verdict = await verifyContributorProof(app.contributor_proof_key, feedback.contributor_proof, {
          app: app.app,
          contributor: feedback.contributor!,
          action: feedback.type,
          photo: feedback.type === "photo_removal" ? feedback.photo_removal.photo : "*",
          now: nowMs,
        });
        if (verdict !== "ok") return { status: 401, body: { error: "proof_invalid" } };
      }
      // A review is taken with or without a proof, so apps that send none keep working. One that
      // checks out marks the item proved, which lets it replace the contributor's earlier review.
      // One that does not counts as none.
      proved =
        feedback.type === "review" &&
        app.contributor_proof_key !== undefined &&
        feedback.contributor_proof !== undefined &&
        (await verifyContributorProof(app.contributor_proof_key, feedback.contributor_proof, {
          app: app.app,
          contributor: feedback.contributor!,
          action: "review",
          photo: "*",
          now: nowMs,
        })) === "ok";
      // Only the photo's own contributor may remove it. When the served records say whose it is, the
      // intake answers at once; otherwise the apply run checks it against the photo lines.
      if (feedback.type === "photo_removal" && env.PHOTOS_SERVED) {
        owner = await photoOwner(env.PHOTOS_SERVED, feedback.place, feedback.photo_removal.photo, contributor!);
        if (owner === "theirs") return { status: 403, body: { error: "not_your_photo" } };
      }
      // A report withholds at once only a photo served for the place it names, and not the reporter's own.
      if (feedback.type === "photo_report" && env.PHOTOS_SERVED) {
        const served = await servedPhoto(env.PHOTOS_SERVED, feedback.place, feedback.photo_report.photo);
        owner = typeof served === "string" ? served : served.contributor === contributor ? "mine" : "theirs";
        if (typeof served !== "string" && proof === undefined && served.app !== app.app) reportMayWithhold = false;
      }
      // Nobody votes for their own photo. When the served records say whose it is, the intake answers at once;
      // otherwise the apply run checks it against the photo lines. A Commons file is nobody's own photo here.
      if (feedback.type === "photo_vote" && feedback.photo_vote.photo !== undefined && env.PHOTOS_SERVED) {
        if ((await photoOwner(env.PHOTOS_SERVED, feedback.place, feedback.photo_vote.photo, contributor!)) === "mine") {
          return { status: 403, body: { error: "own_photo" } };
        }
      }
      // Only the place's approved owner chooses its hero photo. Nothing is stored unless Open Camping DB's owner check says so.
      // Each device and client network may ask a few times a day, refusals included, so random tokens
      // can't use up the photo service's limit at the owner check. A check that can't be made gives the count back.
      if (feedback.type === "photo_hero") {
        const heroLimit = await intake.counts.check([
          { key: `hd:${day}:${device}`, limit: PHOTO_HERO_DAILY_LIMIT },
          ...(origin !== undefined ? [{ key: `hn:${day}:${origin}`, limit: PHOTO_HERO_DAILY_LIMIT }] : []),
        ]);
        if (!heroLimit.allowed) return rateLimited(heroLimit.retryAfter);
        const isOwner = await askOwnerCheck(deps.fetch, env.OWNER_CHECK_URL!, env.OWNER_CHECK_KEY!, feedback.place, feedback.token);
        if (isOwner === "unavailable") {
          await intake.counts.giveBack().catch(() => undefined);
          return { status: 503, body: { error: "owner_check_unavailable" }, headers: { "retry-after": "60" } };
        }
        if (!isOwner) return { status: 403, body: { error: "not_owner" } };
      }
      if (feedback.type === "photo_report" && env.RECENT_LIST && (await isBlocked(env.RECENT_LIST, contributor!).catch(() => false))) {
        reportMayWithhold = false;
      }
      if (feedback.type === "review" && app.requires_visited_nearby && feedback.review.visited_nearby !== true) {
        return { status: 400, body: { error: "visited_nearby_required" } };
      }
      if (contributor) extra.push({ prefix: "c", id: contributor, limit: app.contributor_daily_limit ?? CONTRIBUTOR_DAILY_LIMIT });
      if (attestKey) extra.push({ prefix: "k", id: attestKey, limit: ATTEST_KEY_DAILY_LIMIT });
      if (feedback.type === "photo_vote") extra.push({ prefix: "v", id: contributor!, limit: PHOTO_VOTE_DAILY_LIMIT });
      if (feedback.type === "report" && feedback.report.kind === "new_place") newPlaceCounter = { key: `np:${day}:${contributor ?? device}`, limit: NEW_PLACE_DAILY_LIMIT };
      if (env.RECENT_LIST && feedback.place !== null && ["check", "report", "withdraw"].includes(feedback.type)) {
        target = await getPlace(env.RECENT_LIST, feedback.place).catch(() => undefined);
      }
      // A withdraw is checked against the new place when the recent list has it. Otherwise the apply run checks it.
      if (feedback.type === "withdraw" && target) {
        if (target.device !== device || (target.attest_key !== undefined && target.attest_key !== attestKey)) {
          return { status: 403, body: { error: "not_your_place" } };
        }
        if (nowMs - Date.parse(target.added) > WITHDRAW_WINDOW_MS) return { status: 409, body: { error: "withdraw_window_closed" } };
      }
    }
    // A test key counts nothing (its requests are limited per network by PER_IP), so it is never over a
    // daily limit and never past the day's new places.
    let pastNewPlaceCap = false;
    if (!intake.test) {
      // A report about a place the intake knows (in the place index or the recent list) is part of
      // the device's edit of that place today: only the first counts against the device's and the
      // contributor's day. An intake without D1 cannot tell which places exist and gives it to every place.
      const reportPlace =
        !isOwner && (submission as FeedbackSubmission).type === "report" && typeof (submission as FeedbackSubmission).place === "string"
          ? ((submission as FeedbackSubmission).place as string)
          : undefined;
      // So is a report about a new place the device added today, listed or held.
      const known =
        reportPlace !== undefined &&
        (!env.RECENT_LIST ||
          target !== undefined ||
          (await getIndexedPlace(env.RECENT_LIST, reportPlace).catch(() => undefined)) !== undefined ||
          (await isOwnNewPlace(env.RECENT_LIST, day, device, reportPlace).catch(() => false)));
      const editedPlace = known ? reportPlace : undefined;
      const limit = await intake.counts.check(
        itemCounters(day, device, app.app, isOwner ? (app.owner_daily_limit ?? app.daily_limit) : app.daily_limit, kind, origin, extra),
        editedPlace === undefined ? undefined : { deviceHash: device, place: editedPlace },
      );
      if (!limit.allowed) return rateLimited(limit.retryAfter);
      // Past the day's new places, this count refuses nothing: the place is stored and held for review.
      // It is not counted then, so the count stays at the limit.
      pastNewPlaceCap = newPlaceCounter !== undefined && !(await intake.counts.check([newPlaceCounter])).allowed;
    }

    const id = `fb_${intake.nextId()}`;
    const fileFor = (stored: unknown) => ({ id, path: `pending/${day}/${id}.json`, content: `${JSON.stringify(stored, null, 2)}\n` });

    if (isOwner) {
      const secrets = submission.type === "owner_update" ? undefined : newOwnerSecrets(random);
      const stored = await storeOwner(submission, { id, received, app: app.app, device }, secrets);
      // The token is in this answer only. It is never stored or logged.
      const answer = secrets ? { id, code: secrets.code, token: secrets.token } : { id };
      return { file: fileFor(stored), writes: [], answer, after: async () => undefined };
    }

    const { type, place, location, app_version, consent, ...rest } = sanitise(submission as FeedbackSubmission);
    const stored = {
      id,
      received,
      app: app.app,
      type,
      place,
      ...(location ? { location } : {}),
      device,
      ...(origin ? { origin } : {}),
      ...(contributor ? { contributor } : {}),
      ...(signedIn ? { signed_in: true } : {}),
      ...(proof ? { attested: proof.attested } : {}),
      ...(humanChecked ? { human_checked: true } : {}),
      ...(attestKey ? { attest_key: attestKey } : {}),
      ...(proved ? { proved: true } : {}),
      app_version,
      consent,
      ...("report" in rest ? { report: rest.report } : {}),
      ...("review" in rest ? { review: rest.review } : {}),
      ...("check" in rest ? { check: rest.check } : {}),
      ...("review_report" in rest ? { review_report: rest.review_report } : {}),
      ...("photo_report" in rest ? { photo_report: rest.photo_report } : {}),
      ...("photo_removal" in rest ? { photo_removal: rest.photo_removal } : {}),
      // helpful goes beside vote, true only for a helpful vote, so an apply run older than SDK 0.41.0
      // (which counts every vote whose helpful is not false) never counts not_helpful or none.
      ...("photo_vote" in rest ? { photo_vote: { ...rest.photo_vote, helpful: rest.photo_vote.vote === "helpful" } } : {}),
      // The owner's token is never stored: only that the owner check passed.
      ...("photo_hero" in rest ? { photo_hero: rest.photo_hero, owner_checked: true } : {}),
    } as StoredFeedback;
    // A report for a reason on the withhold list, or a removal by the photo's own contributor,
    // stops the photo being served at once. The stored item says so, for the apply run. A report
    // withholds only someone else's photo served for the place it names, and never for a blocked contributor
    // or, when the records name the photo's app, for another app without attestation. An intake that has no
    // served records, or cannot read them, withholds for a limited time and leaves the rest to the apply run.
    const withhold =
      env.PHOTO_STATE !== undefined &&
      ((stored.type === "photo_report" &&
        reportMayWithhold &&
        withholdReasons(env.PHOTO_WITHHOLD_REASONS).has(stored.photo_report.reason) &&
        (!env.PHOTOS_SERVED || owner === "theirs" || owner === "unreadable")) ||
        (stored.type === "photo_removal" && owner === "mine") ||
        stored.type === "photo_erasure");
    if (withhold) stored.withheld = true;

    // The repeated text check, with the AI and VECTORIZE bindings and RECENT_LIST, run once for the item.
    // One source is one client network, or the device when the network is not known.
    let repeatedOnce: Promise<RepeatedResult> | undefined;
    // A test key leaves it out: it embeds the text with Workers AI and stores it in Vectorize and D1.
    const repeated =
      env.RECENT_LIST && env.AI && env.VECTORIZE && !intake.test
        ? () =>
            (repeatedOnce ??= checkRepeated(
              { ai: env.AI!, index: env.VECTORIZE!, db: env.RECENT_LIST!, now: deps.now },
              { id, source: stored.origin ?? stored.device, text: repeatedTextOf(submission as FeedbackSubmission) },
            ))
        : undefined;

    // Decided before the item is stored, and recorded in the same D1 batch that queues it. An
    // attested item from a network on the blocklist is held as network_reputation, and any item
    // whose network the intake could not look up (or before its first list) as check_unavailable.
    // Every item that can change the data carries the hold, whether the intake decides it or not,
    // so the apply sends it to the AI reviewer or a person, never into the data on its own.
    let decision: SendTimeDecision | undefined;
    const reputationHold = standing === "listed" ? "network_reputation" : standing === "unknown" ? "check_unavailable" : undefined;
    if (reputationHold && decidedHere(stored)) {
      decision = { answer: { state: "held", held_reason: reputationHold }, writes: () => [] };
      stored.intake = decision.answer;
    } else if (reputationHold && (stored.type === "report" || stored.type === "review" || stored.type === "check")) {
      stored.intake = { state: "held", held_reason: reputationHold };
    } else if (pastNewPlaceCap && !env.RECENT_LIST) {
      // Without D1 the intake decides nothing else, but the apply still needs to know the place is past the day's new places.
      decision = { answer: { state: "held", held_reason: "new_place_cap" }, writes: () => [] };
      stored.intake = decision.answer;
    } else if (env.RECENT_LIST && decidedHere(stored)) {
      const db = env.RECENT_LIST;
      // Without a contributor, the hashed install stands in for one, as it does for a signed-out install's new places.
      const who = contributor ?? `ctr_${await saltedHash(env.DEVICE_SALT, `contributor-device:${device}`)}`;
      // The links of an item the rules hold are looked up within a daily cap for the client network.
      const linkLookup =
        origin === undefined
          ? undefined
          : () =>
              checkCounters(countStore(env), day, [{ key: `ul:${day}:${origin}`, limit: LINK_LOOKUP_ORIGIN_DAILY_LIMIT }], nowMs).then(
                (r) => r.allowed,
                () => false,
              );
      // A test key's checks run the intake's own rules and read the day's live changes, and stop there:
      // without URLhaus and Workers AI (both outside, and the AI paid for) a link or free text is
      // answered as on an intake without them (`check_unavailable`), and the link lookup count, the
      // repeated text check and the live change an item that passes takes are left out, since they
      // write. An item the rules hold keeps the rules' reason: its links are not looked up, as when
      // URLhaus could not answer. A test key is never attested, so the rules hold almost every item
      // before the checks are reached.
      const checks = intake.test
        ? createChecks({ db, fetch: NO_OUTSIDE_CALLS, now: deps.now, dryRun: true })
        : createChecks({ db, fetch: deps.fetch, urlhausKey: env.URLHAUS_KEY, ai: env.AI, now: deps.now, linkLookup, repeated });
      decision = await decideAtSendTime({
        db,
        checks,
        item: stored,
        submission: submission as FeedbackSubmission,
        contributor: who,
        decided: intake.decided,
        // A test key reads no place's website: an attested contact waits for the apply (`contact_check`),
        // as when the website did not show it in time. A test key is never attested, so it never gets that far.
        ...(intake.test ? {} : { website: { fetch: (url: string, init?: RequestInit) => deps.fetch(url, init), timeoutMs: deps.contactCheckMs ?? SEND_TIME_BUDGET_MS } }),
        placeGeometry: (p) => geometryAt(env.PLACE_GEOMETRY, p),
        pastNewPlaceCap,
      }).catch((error: unknown) => {
        console.warn(`deciding ${id} failed: ${String(error)}`);
        return { answer: UNAVAILABLE, writes: () => [] };
      });
      // The apply reads it: an item held for a check goes to a person, never into the data on its own.
      const answer = decision.answer;
      stored.intake = decision.linksPassed && answer.state === "held" ? { ...answer, links: "passed" } : answer;
      // The items after it in a batch are decided as if it were stored already.
      decision.addToDecided?.(intake.decided);
    } else if (stored.type === "report" && stored.report.source !== undefined && stored.report.kind !== "fact" && !intake.test) {
      // The evidence link on a closure or removal: URLhaus, within the network's daily lookups. One listed,
      // or one URLhaus could not answer, holds the report for a person, who then sees the link unopened.
      const linkLookup =
        origin === undefined
          ? undefined
          : () =>
              checkCounters(countStore(env), day, [{ key: `ul:${day}:${origin}`, limit: LINK_LOOKUP_ORIGIN_DAILY_LIMIT }], nowMs).then(
                (r) => r.allowed,
                () => false,
              );
      const db = env.RECENT_LIST;
      const found = db
        ? await createChecks({ db, fetch: deps.fetch, urlhausKey: env.URLHAUS_KEY, now: deps.now, linkLookup }).links(submission as FeedbackSubmission)
        : "check_unavailable";
      if (found === "link_check" || found === "check_unavailable") stored.intake = { state: "held", held_reason: found };
    } else if (stored.type === "review" && !intake.test) {
      // A test key's review is not sent to Llama Guard (paid for). Its answer is the same either way:
      // the hold is stored with the item, never answered.
      // The apply decides a review. One repeated across sources, one Llama Guard calls unsafe (drugs,
      // violence, sexual content), or one a check could not read, goes to a person.
      const found = repeated ? await repeated() : undefined;
      const hold = found === "repeated_text" || found === "check_unavailable" ? found : await reviewHold(env.AI, stored.review.text);
      if (hold) stored.intake = { state: "held", held_reason: hold };
    }
    // An item decided without the checks still leaves its text for the items after it.
    if (repeated) await repeated();

    const writes = env.RECENT_LIST && !intake.test
      ? [
          ...(decision ? decision.writes(env.RECENT_LIST) : []),
          // Where the item is, for GET /v1/feedback/progress: written with it, in the same batch.
          receivedStatement(env.RECENT_LIST, { id, received, place: placeOf(stored) }, decision?.answer),
          // A new place: the device's reports about it today count as one edit.
          ...(stored.type === "report" && stored.report.kind === "new_place" ? [ownNewPlaceStatement(env.RECENT_LIST, day, device, newPlaceId(id))] : []),
        ]
      : [];
    const state: ItemState | undefined = decision?.answer;
    return {
      file: fileFor(stored),
      writes,
      ...(decision?.slot ? { slot: decision.slot } : {}),
      answer: state ? { id, ...state } : { id },
      // The item is stored already, so a failed write here still reaches the apply run.
      after: async () => {
        if (intake.test) return;
        if (env.RECENT_LIST) {
          await updateRecent(env.RECENT_LIST, submission as FeedbackSubmission, { id, received, device, origin: stored.origin, target }).catch(() => undefined);
        }
        // The photo is withheld before a person or the apply run sees the item. The item is
        // in the inbox already, so a failed write here still reaches the apply run.
        if (withhold && stored.type === "photo_report") {
          const value = JSON.stringify({ feedback: id, at: received, reason: stored.photo_report.reason });
          // Checked against the served records, the withhold lasts until a person decides. Unchecked, it expires.
          const options = owner === "theirs" ? undefined : { expirationTtl: UNCHECKED_REPORT_WITHHOLD_TTL_SECONDS };
          await env.PHOTO_STATE!.put(withheldKey(stored.photo_report.photo), value, options).catch(() => undefined);
        } else if (withhold && stored.type === "photo_erasure") {
          await withholdContributor(env.PHOTO_STATE!, stored.contributor!, id, received);
        } else if (withhold && stored.type === "photo_removal") {
          const value = JSON.stringify({ feedback: id, at: received, reason: "removed_by_contributor" });
          await env.PHOTO_STATE!.put(withheldKey(stored.photo_removal.photo), value, { expirationTtl: REMOVAL_WITHHOLD_TTL_SECONDS }).catch(() => undefined);
        }
      },
    };
  }

  /**
   * `POST /v1/photos/erase`, with `x-app-key` and `authorization: Bearer
   * <PHOTO_OPERATOR_TOKEN>`: `{ "contributor": "<the app's account id>" }`.
   * The photo service's own backend erases every photo from a contributor
   * whose account was deleted outside the app, where no install can send an
   * attested `photo_erasure`. It stores the same erasure an install sends,
   * marked `operator`, withholds the contributor's photos at once, and answers
   * `202 { "id" }`. Not counted against any limit. Erasing a contributor with
   * no photos succeeds too.
   */
  async function operatorErase(request: Request, env: Env, app: AppEntry, cors: Record<string, string>): Promise<Response> {
    if (!env.PHOTOS_PENDING || !env.PHOTO_OPERATOR_TOKEN) return json(404, { error: "not_found" }, cors);
    const given = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    if (!given || hex(await sha256(given)) !== hex(await sha256(env.PHOTO_OPERATOR_TOKEN))) return json(401, { error: "unauthorised" }, cors);
    const read = await readJsonBody(request, MAX_BODY_BYTES);
    if (!read.ok) return json(read.status, read.body, cors);
    const body = read.body as { contributor?: unknown } | null;
    if (typeof body !== "object" || body === null || Object.keys(body).some((k) => k !== "contributor") || !isContributor(body.contributor)) {
      return json(400, { error: "invalid", details: ["the body must be { contributor }, 16 to 128 characters of letters, digits, _ and -"] }, cors);
    }
    const nowMs = deps.now();
    const received = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, "Z");
    const id = `fb_${ulid(nowMs, deps.randomBytes)}`;
    const contributor = await hashContributor(env.DEVICE_SALT, app.app, body.contributor);
    const stored = {
      id,
      received,
      app: app.app,
      type: "photo_erasure",
      place: null,
      device: await hashDevice(env.DEVICE_SALT, "operator"),
      contributor,
      app_version: "operator",
      consent: true,
      operator: true,
      ...(env.PHOTO_STATE ? { withheld: true } : {}),
    } as StoredFeedback;
    const file = { id, path: `pending/${received.slice(0, 10)}/${id}.json`, content: `${JSON.stringify(stored, null, 2)}\n` };
    const writes = env.RECENT_LIST ? [receivedStatement(env.RECENT_LIST, { id, received, place: placeOf(stored) }, undefined)] : [];
    try {
      await storeAdmitted(env, [{ file, writes, answer: { id }, after: async () => undefined }]);
    } catch {
      return storageUnavailable(cors);
    }
    // Stored first, so a failed write here still reaches the apply run.
    if (env.PHOTO_STATE) await withholdContributor(env.PHOTO_STATE, contributor, id, received);
    return json(202, { id }, cors);
  }

  /**
   * Answers an item as `admit` answers an accepted one from the same key, but
   * stores nothing (silent.ts). It gets an id and, with RECENT_LIST, a
   * progress row, so its progress reads `received` and never moves on. An
   * item the intake decides at send time is answered as a human-checked one
   * is: held as `not_attested`, or `unknown_place` for a place the intake
   * does not know. Nothing is counted against a limit or as a source.
   */
  async function dropSilently(intake: Intake, submission: FeedbackSubmission, reason: SilentReason): Promise<Dropped> {
    const db = intake.env.RECENT_LIST;
    const id = `fb_${intake.nextId()}`;
    const place = typeof submission.place === "string" ? submission.place : null;
    let state: ItemState | undefined;
    if (db && decidedHere({ ...submission, id, received: intake.received } as unknown as StoredFeedback)) {
      const known = place !== null && (await getIndexedPlace(db, place).catch(() => undefined)) !== undefined;
      const commons = submission.type === "report" && submission.report.kind === "commons_mismatch";
      state = { state: "held", held_reason: commons ? "commons_report" : known ? "not_attested" : "unknown_place" };
    }
    return {
      dropped: reason,
      writes: db ? [receivedStatement(db, { id, received: intake.received, place }, state)] : [],
      answer: state ? { id, ...state } : { id },
    };
  }

  /**
   * Writes the progress rows of silently dropped items and counts them by
   * reason for `day`. A failure is logged and the items are answered as
   * accepted all the same.
   */
  async function storeDropped(env: Env, day: string, items: readonly Dropped[]): Promise<void> {
    if (items.length === 0) return;
    try {
      const db = env.RECENT_LIST;
      if (db) await db.batch(items.flatMap((item) => item.writes));
      await countSilentDrops(countStore(env), day, items.map((item) => item.dropped));
    } catch (error) {
      console.warn(`recording silent drops failed: ${String(error)}`);
    }
  }

  /**
   * Stores admitted items for the inbox. With RECENT_LIST they are queued, in
   * one D1 batch with their daily counts, decisions and progress rows, so
   * every item is stored or none is, and the scheduled job writes them to the
   * inbox within a minute (inbox-queue.ts). Without it (a single item only)
   * the item is written to the inbox at once, as one commit.
   */
  async function storeAdmitted(env: Env, items: readonly Admitted[]): Promise<void> {
    if (items.length === 0) return;
    const db = env.RECENT_LIST;
    if (db) {
      await db.batch(items.flatMap((item) => [queueStatement(db, item.file, deps.now()), ...item.writes]));
      return;
    }
    for (const item of items) await github.createFile(inboxConfig(env), env.INBOX_BRANCH ?? "main", item.file.path, item.file.content, `Add ${item.file.id}`);
  }

  /** Gives back the live changes the checks took for items that were not stored after all. */
  async function releaseSlots(env: Env, items: readonly Admitted[]): Promise<void> {
    const db = env.RECENT_LIST;
    if (!db) return;
    for (const item of items) if (item.slot) await releaseLive(db, item.slot).catch(() => undefined);
  }

  /**
   * `POST /v1/feedback/batch`: `{ "items": [<submission>, ...] }`, 1 to
   * MAX_BATCH_ITEMS feedback submissions sent together, with one attestation
   * over the whole body. Each item is taken as `POST /v1/feedback` takes it
   * (`admit`), in order, and the answer, 200, gives each item's own answer in
   * the same order: `{ "status": 202, "id", ... }` or `{ "status", "error",
   * "details"? }`, with `retry_after` in seconds on a 429. Owner submissions
   * and photos are refused per item, `type_not_allowed_in_batch`. A bad
   * attestation, a bad app key, a body that is not a batch or is too large,
   * and an app over its daily limit are answered for the whole batch as for
   * one item. The accepted items are stored in one D1 transaction, so a
   * storage failure stores none of them and answers 503. Needs RECENT_LIST:
   * without it each item is a commit of its own and could not be stored all
   * together, so the route answers 404 and the SDK sends one at a time.
   */
  async function feedbackBatch(
    request: Request,
    env: Env,
    app: AppEntry,
    cors: Record<string, string>,
    // A test key's further PER_IP tokens, one for each item past the first, so a batch costs what its items sent one by one would.
    takeTokens?: (count: number) => Promise<boolean>,
  ): Promise<Response> {
    if (!env.RECENT_LIST) return json(404, { error: "not_found" }, cors);
    const read = await readJsonBody(request, MAX_BATCH_BODY_BYTES);
    if (!read.ok) return json(read.status, read.body, cors);
    const { text, body } = read;
    const items = (body as { items?: unknown } | null)?.items;
    if (typeof body !== "object" || body === null || !Array.isArray(items) || items.length === 0 || items.length > MAX_BATCH_ITEMS) {
      return json(400, { error: "invalid", details: [`items must be 1 to ${MAX_BATCH_ITEMS} submissions`] }, cors);
    }
    if (takeTokens && !(await takeTokens(items.length - 1))) return limited(60, cors);
    // One idempotency key per item, in the same order, or none at all.
    const keys = (body as { keys?: unknown }).keys;
    if (
      keys !== undefined &&
      (!Array.isArray(keys) || keys.length !== items.length || !keys.every(isIdempotencyKey) || new Set(keys).size !== keys.length)
    ) {
      return json(400, { error: "invalid", details: ["keys must be one different idempotency key for each item, in order"] }, cors);
    }
    let proof: Proof | undefined;
    if (app.requires_attestation) {
      const result = await attest(request, env, app, text);
      if ("error" in result) return refusedOrUnavailable(result, cors);
      proof = result;
    }
    // Screened once for the whole batch (`screen`).
    const screened = await screen(request, env, app, text, proof !== undefined);
    if ("status" in screened) return json(screened.status, screened.body, { ...cors, ...screened.headers });
    const { humanChecked, dropped } = screened;
    const nowMs = deps.now();
    // Items sent before, whose answers were lost, are answered as they were the first time. A test key keeps none.
    const kept = keys && !app.test ? await keptAnswers(env.RECENT_LIST, app.app, keys as string[]) : new Map<string, never>();
    const intake = await newIntake(request, env, app, nowMs, { batch: { proof, ...screened }, nextId: orderedUlids(nowMs, deps.randomBytes) });
    // Each item is measured as sent, as POST /v1/feedback measures its body, so an item is too
    // large in a batch exactly when it would be alone.
    const sent = arrayElementTexts(text, "items");
    const answers: (Admitted | Dropped | ItemAnswer | undefined)[] = items.map((item, i) => {
      const key = (keys as string[] | undefined)?.[i];
      const before = key === undefined ? undefined : kept.get(key);
      if (before) return { status: before.status, body: before.body };
      const itemText = sent?.length === items.length ? sent[i]! : (JSON.stringify(item) ?? "");
      return utf8Length(itemText) > MAX_BODY_BYTES ? { status: 413, body: { error: "too_large" } } : undefined;
    });
    const waiting = answers.filter((a) => a === undefined).length;
    const at = new Date(nowMs).toISOString();
    const admitted: Admitted[] = [];
    const droppedItems: Dropped[] = [];
    /** Nothing is stored: every count and live change this request took is given back. */
    const notStored = async () => {
      await intake.counts.giveBack().catch(() => undefined);
      await releaseSlots(env, admitted);
      return storageUnavailable(cors);
    };
    try {
      // The network's and the app's counters are counted for every item at once, and what the items
      // do not use is given back, so batches that arrive together cannot pass either limit. The
      // network's comes first: a network at its limit holds nothing of the app's count, which every
      // other sender of the app shares, and its items are each refused as they would be alone.
      // An app over its daily limit is refused as a whole, as one item would be.
      // A batch dropped silently is counted against no limit, so it holds up no one else's count.
      // Nor is a test key's batch: it counts nothing (NO_COUNTS).
      let room = dropped || app.test ? 0 : waiting;
      if (room > 0 && intake.origin !== undefined) room = await intake.counts.reserve([{ key: `n:${intake.day}:${intake.origin}`, limit: ORIGIN_DAILY_LIMIT }], room);
      const appCounter = { key: `a:${intake.day}:${app.app}`, limit: app.daily_limit };
      if (room > 0 && (await intake.counts.reserve([appCounter], room)) === 0) {
        const wait = await intake.counts.retryAfter(appCounter);
        await intake.counts.giveBack();
        return limited(wait, cors);
      }
      for (const [i, item] of items.entries()) {
        if (answers[i] !== undefined) continue;
        const itemAnswer = await admit(intake, item);
        const answer = app.test ? itemAnswer : withKey(env.RECENT_LIST, app, (keys as string[] | undefined)?.[i], at, itemAnswer);
        answers[i] = answer;
        if ("file" in answer) admitted.push(answer);
        else if ("dropped" in answer) droppedItems.push(answer);
      }
    } catch (error) {
      if (error instanceof CountUnavailable) return notStored();
      await intake.counts.giveBack().catch(() => undefined);
      await releaseSlots(env, admitted);
      throw error;
    }
    const answerOf = (a: Admitted | Dropped | ItemAnswer | undefined) => {
      if (a === undefined) throw new Error("every item is answered");
      if ("file" in a || "dropped" in a) return { status: 202, ...a.answer };
      const retry = a.headers?.["retry-after"];
      return { status: a.status, ...a.body, ...(a.status === 429 && retry ? { retry_after: Number(retry) } : {}) };
    };
    // A test key's items are answered as they were decided, and nothing is stored.
    if (app.test) return json(200, { items: answers.map(answerOf) }, cors);
    try {
      await storeAdmitted(env, admitted);
    } catch {
      return notStored();
    }
    // What the reservations kept and no item used goes back for other requests.
    // A failed give-back is tried once more, then logged.
    await intake.counts
      .settle()
      .catch(() => intake.counts.settle())
      .catch((error: unknown) => console.warn(`giving back reserved counts failed: ${String(error)}`));
    for (const item of admitted) await item.after();
    await storeDropped(env, intake.day, droppedItems);
    return json(200, { items: answers.map(answerOf) }, cors);
  }

  // One GitHub App client for the isolate, so its installation token is kept between owner checks,
  // and each answer for a minute, by place and token hash, so a busy owner costs one read a minute.
  const ownerGitHub = new GitHubApp(deps.fetch, deps.now);
  const ownerAnswers = new Map<string, { owner: boolean; until: number }>();

  /**
   * `POST /v1/owner/check` with `{place, token}`: whether the token is the one
   * from the place's approved owner claim, as `owners/<place>.json` in the
   * inbox holds its SHA-256. Answers only `{owner: true | false}`, stores
   * nothing, is open only to app keys with `owner_check`, and is limited per
   * app key with the PER_IP binding (off without it).
   */
  async function ownerCheck(request: Request, env: Env, app: AppEntry, cors: Record<string, string>): Promise<Response> {
    if (!app.owner_check) return json(403, { error: "owner_check_not_allowed_for_app_key" }, cors);
    // Never unlimited: without the binding the check is off.
    if (!env.PER_IP) return json(503, { error: "owner_check_unavailable" }, { ...cors, "retry-after": "60" });
    const limitKey = await hashDevice(env.DEVICE_SALT, `owner-check:${app.app}`);
    if (!(await env.PER_IP.limit({ key: limitKey })).success) return limited(60, cors);
    const read = await readJsonBody(request, MAX_BODY_BYTES);
    if (!read.ok) return json(read.status, read.body, cors);
    const { place, token } = (read.body ?? {}) as { place?: unknown; token?: unknown };
    if (!isPlaceId(place) || typeof token !== "string" || !OWNER_TOKEN.test(token)) {
      return json(400, { error: "invalid", details: ["place must be an Open Camping DB id and token the 43 character token from the claim"] }, cors);
    }
    const tokenHash = await hashToken(token);
    const nowMs = deps.now();
    const cacheKey = `${place}:${tokenHash}`;
    const cached = ownerAnswers.get(cacheKey);
    if (cached && cached.until > nowMs) return json(200, { owner: cached.owner }, cors);
    let file: { text: string } | null;
    try {
      file = await ownerGitHub.readFile(inboxConfig(env), `owners/${place}.json`, env.INBOX_BRANCH ?? "main", CONTENTS_READ);
    } catch {
      return json(503, { error: "unavailable" }, { ...cors, "retry-after": "60" });
    }
    let kept: unknown;
    try {
      kept = file ? (JSON.parse(file.text) as { token_sha256?: unknown }).token_sha256 : undefined;
    } catch {
      kept = undefined;
    }
    const owner = typeof kept === "string" && sameText(tokenHash, kept);
    if (ownerAnswers.size >= OWNER_ANSWERS_KEPT) ownerAnswers.clear();
    ownerAnswers.set(cacheKey, { owner, until: nowMs + OWNER_ANSWER_TTL_MS });
    return json(200, { owner }, cors);
  }

  /** `POST /v1/feedback`: one feedback or owner submission, taken by `admit` and stored. */
  async function feedbackOne(request: Request, env: Env, app: AppEntry, cors: Record<string, string>): Promise<Response> {
    const read = await readJsonBody(request, MAX_BODY_BYTES);
    if (!read.ok) return json(read.status, read.body, cors);
    const { text, body } = read;
    const nowMs = deps.now();
    // A submission sent again after its answer was lost gets the first answer, and nothing is stored or counted.
    const key = requestKey(request);
    if (key === "invalid") return json(400, { error: "invalid", details: [INVALID_KEY] }, cors);
    // A test key keeps no answers, so it has none to give back.
    if (key && env.RECENT_LIST && !app.test) {
      const kept = (await keptAnswers(env.RECENT_LIST, app.app, [key])).get(key);
      if (kept) return json(kept.status, kept.body, cors);
    }
    const intake = await newIntake(request, env, app, nowMs, { text, nextId: () => ulid(nowMs, deps.randomBytes) });
    let admitted: Admitted | Dropped | ItemAnswer;
    try {
      admitted = await admit(intake, body);
    } catch (error) {
      await intake.counts.giveBack().catch(() => undefined);
      if (error instanceof CountUnavailable) return storageUnavailable(cors);
      throw error;
    }
    // A test key's item is answered as it was decided, and nothing is stored.
    if (app.test) {
      if ("file" in admitted || "dropped" in admitted) return json(202, admitted.answer, cors);
      return json(admitted.status, admitted.body, { ...cors, ...admitted.headers });
    }
    const item = withKey(env.RECENT_LIST, app, key, new Date(nowMs).toISOString(), admitted);
    if ("dropped" in item) {
      await storeDropped(env, intake.day, [item]);
      return json(202, item.answer, cors);
    }
    if (!("file" in item)) return json(item.status, item.body, { ...cors, ...item.headers });
    try {
      await storeAdmitted(env, [item]);
    } catch {
      // An item that is not stored gives its daily counts and its live change back.
      await intake.counts.giveBack().catch(() => undefined);
      await releaseSlots(env, [item]);
      return storageUnavailable(cors);
    }
    await item.after();
    return json(202, item.answer, cors);
  }

  /**
   * A request with a test key (AppEntry.test). Only the two feedback routes
   * take one, limited per client network with the PER_IP binding and never
   * without it. Every answer carries `"test": true`, as does each item of a
   * batch.
   */
  async function testRequest(request: Request, env: Env, app: AppEntry, route: string, cors: Record<string, string>): Promise<Response> {
    if (route !== "/v1/feedback" && route !== "/v1/feedback/batch") return json(403, { error: "test_key_not_allowed" }, cors);
    // Never unlimited: without the binding a test key is turned away, and it uses no daily counter.
    if (!env.PER_IP) return unavailable(cors);
    // The same network as the daily budgets and the public reads count, in a bucket of its own.
    const address = request.headers.get("cf-connecting-ip") ?? "";
    const limitKey = await hashDevice(env.DEVICE_SALT, `test:ip:${networkPrefix(address) ?? address}`);
    const perIp = env.PER_IP;
    if (!(await perIp.limit({ key: limitKey })).success) return limited(60, cors);
    if (route === "/v1/feedback") return feedbackOne(request, env, app, cors);
    return feedbackBatch(request, env, app, cors, async (count) => {
      for (let i = 0; i < count; i++) if (!(await perIp.limit({ key: limitKey })).success) return false;
      return true;
    });
  }

  return async function handle(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type, x-app-key, x-attest-platform, x-attest-key-id, x-attest-assertion, x-attest-token, x-human-check, x-photo-meta, idempotency-key",
          "access-control-max-age": "86400",
        },
      });
    }
    const route = url.pathname;
    // The public reads need no app key, so with a rate limit binding they are limited per client
    // network: the /24 or /48 the daily budgets count, so one network cannot spread its reads over
    // many addresses. The binding is given a salted hash of the network, never the address.
    if (request.method === "GET" && PUBLIC_READS.has(route) && env.PER_IP) {
      const address = request.headers.get("cf-connecting-ip") ?? "";
      if (address) {
        const key = await hashDevice(env.DEVICE_SALT, `ip:${networkPrefix(address) ?? address}`);
        if (!(await env.PER_IP.limit({ key })).success) return limited(60, cors);
      }
    }
    if (route === "/v1/places/recent") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "GET, OPTIONS" });
      return recentPlaces(request, env, url, cors);
    }
    if (route === "/v1/places/recent/remove") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });
      return removeRecent(request, env, cors);
    }
    if (route === "/v1/places/recent/in-data") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });
      return inDataRecent(request, env, cors);
    }
    if (route === "/v1/places/recent/overruled") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });
      return overruledRecent(request, env, cors);
    }
    if (route === "/v1/places/recent/doubt-cases") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });
      return doubtCasesRecent(request, env, cors);
    }
    if (route === "/v1/places/recent/freezes") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });
      return freezesRecent(request, env, cors);
    }
    if (route === "/v1/places/recent/block") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });
      return blockRecent(request, env, cors);
    }
    if (route === "/v1/places/recent/trust") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });
      return trustRecent(request, env, cors);
    }
    if (route === "/v1/feedback/progress") {
      if (request.method === "GET") return getProgress(env, url, cors);
      if (request.method === "POST") return postProgress(request, env, cors);
      return json(405, { error: "method_not_allowed" }, { ...cors, allow: "GET, POST, OPTIONS" });
    }
    if (route === "/v1/photos/progress") {
      if (request.method === "GET") return getPhotoProgress(env, url, cors);
      if (request.method === "POST") return postPhotoProgress(request, env, cors);
      return json(405, { error: "method_not_allowed" }, { ...cors, allow: "GET, POST, OPTIONS" });
    }
    const review = REVIEW_ROUTE.exec(route);
    if (review) {
      if (request.method !== "GET" && request.method !== "HEAD") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "GET" });
      return reviewPreview(env, url, review[1]!, review[2] as "full" | "thumb");
    }
    if (route === "/v1/health/queue") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "GET" });
      return queueHealth(request, env, cors);
    }
    if (route === "/v1/place-index/cells") {
      if (request.method !== "GET") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "GET" });
      return placeIndexCells(request, env, cors);
    }
    if (route === "/v1/release") {
      if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST" });
      return announceRelease(request, env, cors);
    }
    if (route === "/v1/place-index") {
      if (request.method !== "PUT") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "PUT" });
      return putPlaceIndex(request, env, cors);
    }
    if (
      route !== "/v1/feedback" &&
      route !== "/v1/feedback/batch" &&
      route !== "/v1/photos" &&
      route !== "/v1/photos/pass" &&
      route !== "/v1/photos/erase" &&
      route !== "/v1/attest/challenge" &&
      route !== "/v1/attest/register" &&
      route !== "/v1/owner/check"
    ) {
      return json(404, { error: "not_found" }, cors);
    }
    if (request.method !== "POST") return json(405, { error: "method_not_allowed" }, { ...cors, allow: "POST, OPTIONS" });

    let apps: Map<string, AppEntry>;
    try {
      apps = parseAppKeys(env.APP_KEYS);
    } catch {
      return json(500, { error: "misconfigured" }, cors);
    }
    const app = apps.get(request.headers.get("x-app-key") ?? "");
    if (!app) return json(401, { error: "invalid_app_key" }, cors);
    if (app.test) return markTest(await testRequest(request, env, app, route, cors), route === "/v1/feedback/batch");

    if (route === "/v1/owner/check") return ownerCheck(request, env, app, cors);
    if (route === "/v1/photos") return photo(request, env, app, cors);
    if (route === "/v1/photos/erase") return operatorErase(request, env, app, cors);
    if (route === "/v1/feedback/batch") return feedbackBatch(request, env, app, cors);
    if (declaredTooLarge(request, MAX_BODY_BYTES)) return json(413, { error: "too_large" }, cors);
    if (route === "/v1/attest/challenge") return challenge(request, env, app, cors);
    if (route === "/v1/attest/register" || route === "/v1/photos/pass") {
      const read = await readBody(request, MAX_BODY_BYTES);
      if (!read.ok) return json(read.status, read.body, cors);
      return route === "/v1/attest/register" ? register(request, env, app, read.text, cors) : photoPass(request, env, app, read.text, cors);
    }

    return feedbackOne(request, env, app, cors);
  };
}

/**
 * Adds a check, removal report or withdraw on a new place the recent list
 * holds as evidence of its own. New places go on the list through the
 * send-time decision (decide.ts).
 */
async function updateRecent(
  db: D1Like,
  submission: FeedbackSubmission,
  item: { id: string; received: string; device: string; origin: string | undefined; target: StoredPlace | undefined },
): Promise<void> {
  const { id, received, device, origin, target } = item;
  if (!target) return;
  // Evidence from one client network counts once in the standing, whatever device ids it carries.
  const source = origin !== undefined ? { source: origin } : {};
  if (submission.type === "check") {
    // A check carries no location: only the app's word that the phone was near the place.
    const check = { device, ...source, stillThere: submission.check.still_there, nearby: submission.check.nearby === true, day: received };
    await insertEvidence(db, target.id, id, { kind: "check", check });
  } else if (submission.type === "report" && submission.report.kind === "remove" && submission.report.reason) {
    const report = { device, ...source, reason: submission.report.reason as NewPlaceReportReason, day: received };
    await insertEvidence(db, target.id, id, { kind: "removal_report", report });
  } else if (submission.type === "withdraw") {
    await insertEvidence(db, target.id, id, { kind: "withdraw", at: received });
  }
}

const handle = createHandler({
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  ...(typeof caches === "undefined" ? {} : { cache: (caches as unknown as { default: CacheLike }).default }),
});

const scheduled = createScheduled({ fetch: (input, init) => fetch(input, init), now: () => Date.now() });

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return withRequestLog(request, () => handle(request, env));
  },
  /** The cron trigger in wrangler.toml, every minute. */
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    await scheduled(env);
  },
};
