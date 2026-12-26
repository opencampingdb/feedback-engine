import type {
  FactName,
  FactValue,
  PlaceFacts,
  AcceptedResponse,
  CheckBody,
  FeedbackSubmission,
  LatLon,
  OwnerClaimResponse,
  OwnerContact,
  OwnerListingSubmission,
  OwnerUpdate,
  ReportBody,
  ReviewBody,
  ReviewReportReason,
  PhotoReportReason,
  PhotoVoteValue,
  PhotoFocus,
  FirstHand,
} from "./types.js";
import { isFeedbackId, readProgress, type Progress } from "./progress.js";
import { sha256Hex, sha256HexBytes } from "./sha256.js";
import { jpegMetadata, stripJpegMetadata } from "./jpeg.js";
import {
  IDEMPOTENCY_HEADER,
  MAX_PHOTO_BYTES,
  MAX_THUMB_BYTES,
  isContributor,
  isIdempotencyKey,
  isPhotoId,
  isPlaceId,
  newPlaceId,
  photoCaptionProblem,
  photoTakenProblem,
  validateSubmission,
} from "./validate.js";
import { tidyCaption } from "./tidy.js";

/** Storage the client keeps its queue and device id in. AsyncStorage matches this shape. */
export interface StorageAdapter {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export type FetchLike = (input: string, init: {
  method: string;
  headers: Record<string, string>;
  body: string;
  /** Aborted when the request runs past `timeoutMs`. A fetch that ignores it is still given up on. */
  signal?: AbortSignal;
}) => Promise<{ status: number; json(): Promise<unknown>; headers: { get(name: string): string | null } }>;

/** The fetch a photo upload uses: the same as FetchLike, with the files as the body. */
export type PhotoFetchLike = (input: string, init: {
  method: string;
  headers: Record<string, string>;
  body: Uint8Array;
  /** Aborted when the upload runs past 30 minutes. A fetch that ignores it is still given up on. */
  signal?: AbortSignal;
}) => ReturnType<FetchLike>;

export interface FeedbackClientOptions {
  /** Base URL of the intake, for example `https://feedback.example.org`. */
  endpoint: string;
  /** App key issued by whoever runs the intake. */
  appKey: string;
  /** Version of the app sending feedback. */
  appVersion: string;
  storage: StorageAdapter;
  /** Defaults to the global `fetch`. `progress()` calls it with method `GET` and no body. */
  fetch?: FetchLike;
  /** Fetch for photo uploads. Defaults to the global `fetch`. */
  fetchPhoto?: PhotoFetchLike;
  /** Source of random UUIDs. Defaults to `crypto.randomUUID`. */
  randomUUID?: () => string;
  /** Clock, in milliseconds. Defaults to `Date.now`. */
  now?: () => number;
  /** Random number in [0, 1) used for backoff jitter. Defaults to `Math.random`. */
  random?: () => number;
  /**
   * Longest wait, in milliseconds, for one request to the intake, including
   * reading its answer, and for one attestation. Past it the request is
   * aborted and treated as offline, so the queue moves on. Default 30 000.
   */
  timeoutMs?: number;
  /**
   * The device id to send, a UUID, in place of the one the client keeps in
   * storage. For a server that sends on behalf of many installs, with one
   * client each: pass each install's own id here. It is never written to
   * storage, and the stored id, if any, is left alone.
   */
  deviceId?: string;
  /**
   * Most items kept in the queue. Past this the oldest item is dropped,
   * except an erasure (`eraseReviews`, `erasePhotos` or `removePhoto`): the
   * oldest item of any other kind goes instead, and when only erasures are
   * left, all of them are kept. Default 100.
   */
  maxQueueLength?: number;
  /** Items older than this are dropped unsent. Default 30 days. */
  maxQueueAgeMs?: number;
  /** Prefix for storage keys. Default `ocdb.feedback`. */
  storagePrefix?: string;
  /**
   * Most queued items sent together in one `POST /v1/feedback/batch`, with
   * one attestation over the batch, from 1 to MAX_BATCH_SIZE. Default
   * MAX_BATCH_SIZE. A flush sends one item alone to `POST /v1/feedback`, and
   * sends every item alone when the intake has no batch route.
   */
  maxBatchSize?: number;
  /**
   * Proves the install to an intake whose app key requires attestation.
   * Called each time a report, review, check or review report is sent,
   * and once for each batch of them, with the exact body text and its SHA-256
   * (lower case hex). Return the
   * attestation headers: on iOS `x-attest-platform: ios`, `x-attest-key-id`
   * and `x-attest-assertion` (an App Attest assertion over the body's
   * SHA-256); on Android `x-attest-platform: android` and `x-attest-token` (a
   * Play Integrity standard token with the body's SHA-256 as its
   * requestHash). If it throws, the item stays queued and is tried later.
   */
  attest?: (request: { body: string; bodySha256: string }) => Promise<Record<string, string>>;
  /**
   * Called when the intake refuses an item's attestation (401
   * `attestation_required` or `attestation_invalid`). The item stays queued and
   * is tried again with backoff. On `attestation_invalid` the second argument
   * carries the intake's `reason` code and readable `details`, when it sent
   * them. Drop the stored key and register a new one only when
   * `keyIsUnusable(refusal.reason)` is true.
   */
  onAttestationRejected?: (error: AttestationError, refusal?: AttestationRefusal) => Promise<void> | void;
  /**
   * Gives a human check to an intake whose app key requires one: a website,
   * which cannot attest. Called each time a report, review, check or review
   * report is sent, and once for each batch of them, with the exact body text
   * and its SHA-256 (lower case hex). Return a fresh Cloudflare Turnstile
   * token from the app key's widget, made with the body's SHA-256 as its
   * `cData`, for example from `turnstile.execute` on a widget rendered with
   * `cData: bodySha256`. The token goes in `x-human-check`. Each token works
   * once, so return a new one on every call. If it throws, the item stays
   * queued and is tried later. A missing token, or one Turnstile refuses or
   * that was made for another site, body or form, is dropped silently: the
   * intake answers as if it took the item, so the SDK settles it as sent and
   * it is lost. A human check is not attestation: the intake weighs these
   * items as unattested ones.
   */
  humanCheck?: (request: { body: string; bodySha256: string }) => Promise<string>;
  /**
   * Called once for each queued item when it is settled: sent, or dropped
   * without being sent. It runs whether the call that queued the item sent it
   * or a later `flush` did, after the queue is saved. Errors it throws are
   * caught and never stop the queue. Connect the answer to the app's own
   * record with `ref`, not by comparing content.
   */
  onAnswered?: (answer: Answer) => Promise<void> | void;
  /**
   * Called when the stored queue can't be read (cut short, or not a list),
   * after its text is moved to the key `keptAt` (`<storagePrefix>.queue.corrupt`,
   * which keeps the latest such text) and the queue starts again empty. The
   * items in it are not sent, and `onAnswered` is not called for them. It is
   * not waited for, and errors it throws are caught.
   */
  onQueueUnreadable?: (unreadable: QueueUnreadable) => Promise<void> | void;
}

/** What `onQueueUnreadable` is told: the storage key the unreadable queue text was moved to. */
export interface QueueUnreadable {
  keptAt: string;
}

/** Why the intake refused an item's attestation. */
export type AttestationError = "attestation_required" | "attestation_invalid";

/**
 * The intake's codes for a refused key registration or assertion. Adding a
 * code is additive; renaming or removing one is a breaking change.
 */
const REFUSAL_REASONS = [
  "unknown_key",
  "wrong_app",
  "bad_signature",
  "counter_not_increased",
  "category_not_accepted",
  "malformed",
  "integrity_not_met",
] as const;

/** The intake's code for a refused key registration or assertion. */
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/** What the intake said about a refusal, as passed to `onAttestationRejected`. */
export interface AttestationRefusal {
  /** The refusal's code, when the intake sent one this SDK knows. */
  reason?: RefusalReason;
  /** Readable text about what failed. */
  details?: string[];
}

const KNOWN_REASONS: ReadonlySet<string> = new Set<string>(REFUSAL_REASONS);

const UNUSABLE_KEY_REASONS: ReadonlySet<string> = new Set<RefusalReason>(["unknown_key", "wrong_app", "bad_signature"]);

/**
 * Whether a refusal means the app's key can no longer be used, so the app
 * should drop it and make a new key registration. False for every other
 * reason, and when there is none: the key is kept and the item tried again.
 */
export function keyIsUnusable(reason: RefusalReason | undefined): boolean {
  return reason !== undefined && UNUSABLE_KEY_REASONS.has(reason);
}

/** The attestation error in a `401` answer, or undefined when the answer is not an attestation refusal. */
function attestationErrorIn(status: number, answer: unknown): AttestationError | undefined {
  if (status !== 401) return undefined;
  const error = (answer as { error?: unknown } | null | undefined)?.error;
  return error === "attestation_required" || error === "attestation_invalid" ? error : undefined;
}

/** The header that carries a human check token. */
export const HUMAN_CHECK_HEADER = "x-human-check";

/**
 * What an intake from before silent drops answers when a human check is
 * missing or does not pass. A current intake drops such an item silently and
 * answers as if it took it.
 */
export type HumanCheckError = "human_check_required" | "human_check_failed";

/** The human check error in a `401` answer, or undefined when the answer is not one. */
export function humanCheckErrorIn(status: number, answer: unknown): HumanCheckError | undefined {
  if (status !== 401) return undefined;
  const error = (answer as { error?: unknown } | null | undefined)?.error;
  return error === "human_check_required" || error === "human_check_failed" ? error : undefined;
}

/** The reason and details from a refusal's body, or undefined when it has neither. */
function readRefusal(answer: unknown): AttestationRefusal | undefined {
  if (typeof answer !== "object" || answer === null) return undefined;
  const { reason, details } = answer as { reason?: unknown; details?: unknown };
  const refusal: AttestationRefusal = {};
  if (typeof reason === "string" && KNOWN_REASONS.has(reason)) refusal.reason = reason as RefusalReason;
  if (Array.isArray(details) && details.every((d) => typeof d === "string")) refusal.details = details;
  return refusal.reason === undefined && refusal.details === undefined ? undefined : refusal;
}

/** Calls the app's `onAttestationRejected` hook with the error, and the refusal when the intake said why. */
async function callRefusalHook(
  hook: FeedbackClientOptions["onAttestationRejected"],
  error: AttestationError,
  answer: unknown,
): Promise<void> {
  if (!hook) return;
  const refusal = readRefusal(answer);
  try {
    if (refusal) await hook(error, refusal);
    else await hook(error);
  } catch {
    // The app's own clean-up failing must not lose the item or change the answer.
  }
}

/**
 * A place the traveller has just added and that is still waiting for its id:
 * `newPlace` is the `ref` given to that `new_place` report. Items naming it
 * wait in the queue, unsent, until the new place is sent; then they get its
 * `ocdb_` id and are sent in order. If the new place is dropped, so are they.
 */
export interface NewPlaceRef {
  newPlace: string;
}

/** A released place's `ocdb_` id, or a new place still waiting for its id. */
export type PlaceTarget = string | NewPlaceRef;

export interface ReportInput {
  /** The place, a new place waiting for its id, or null for a `new_place` report. */
  place: PlaceTarget | null;
  location?: LatLon;
  report: ReportBody;
  /** The signed-in traveller's opaque account id, when there is one. */
  contributor?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

/** A traveller's edit of one released place: every fact they set, in one call. */
export interface FactsInput {
  place: PlaceTarget;
  /** The facts the traveller set, each with its new value. A fact left undefined is skipped. */
  facts: { [F in FactName]?: PlaceFacts[F] | undefined };
  /** The signed-in traveller's opaque account id, when there is one. */
  contributor?: string;
  consent: boolean;
  /**
   * The caller's own id for this edit, 1 to 90 characters. Each fact's report
   * is queued with the ref `<ref>:<fact>`, passed back to `onAnswered`.
   */
  ref?: string;
  /** Marks every fact of the edit first-hand, as `report.first_hand` does on a single report. */
  first_hand?: FirstHand;
  /** A page that shows the edit's values, sent with every fact as `report.source` is on a single report. */
  source?: string;
}

/** How a queued call resolves. */
export interface SubmitOptions {
  /**
   * `true` (the default) resolves once a send has been tried, with `sent`,
   * `rejected` or `queued`. `false` resolves `{ status: "queued" }` as soon as
   * the item is checked and saved, and starts a send without waiting for it:
   * the outcome reaches `onAnswered`. A refused input still throws first.
   */
  wait?: boolean;
}

/** What one fact of a `reportFacts` edit came to. */
export interface FactResult {
  fact: FactName;
  result: SubmitResult;
}

export interface ReviewInput {
  place: PlaceTarget;
  review: ReviewBody;
  /** The signed-in traveller's opaque account id (a keyed hash, never a name or email). */
  contributor?: string;
  /**
   * A proof from your app's server that the signed-in account is this
   * contributor (`signContributorProof` with action `review` and photo
   * `"*"`). Optional: a review without one is taken as before. When the app
   * key has `contributor_proof_key` and the proof checks out, a review that
   * replaces the contributor's earlier review on the place applies without
   * waiting for a person. Make it right before the call: it lives at most an
   * hour, and one that has expired when the review is sent counts as none.
   */
  contributorProof?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

export interface CheckInput {
  place: PlaceTarget;
  check: CheckBody;
  contributor?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

export interface WithdrawInput {
  /** The new place's id: `newPlaceId` of the id `report` answered with. */
  place: string;
  contributor?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

export interface ReviewReportInput {
  /** The review's place. */
  place: string;
  /** Id of the published review, `rev_<ulid>`. */
  review: string;
  reason: ReviewReportReason;
  contributor?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

export interface PhotoInput {
  /**
   * The place, or a new place still waiting for its id (`{ newPlace: <ref> }`).
   * For a waiting place the photo is not uploaded yet: the client keeps a small
   * record with `key` and uploads the files `loadPhoto(key)` gives it once the
   * new place has its id (on `flush`).
   */
  place: PlaceTarget;
  /** The app's own key for these files, for `loadPhoto` and `onPhotoSettled`. Required when `place` is a new place. */
  key?: string;
  /** The signed-in traveller's opaque account id. Required for photos. */
  contributor: string;
  consent: boolean;
  /** Full size JPEG, about 1600 px on the long side, EXIF removed. At most 1.5 MB. */
  full: ArrayBuffer | Uint8Array;
  /** Thumbnail JPEG, about 400 px on the long side. At most 200 KB. */
  thumb: ArrayBuffer | Uint8Array;
  /**
   * The photo's point of interest, each value 0 to 1 from the top left of the
   * full size photo, so an app showing it cropped can keep that point in view.
   * Rounded to 3 decimal places. Leave it out when there is none.
   */
  focus?: PhotoFocus;
  /**
   * A short caption the traveller wrote, at most 200 characters. The client
   * tidies it onto one line (`tidyCaption`) and leaves it out when nothing is
   * left. The apply run checks it as it checks a review: a caption that fails
   * is left out of the record, and the photo is published without it.
   */
  caption?: string;
  /**
   * The month the photo was taken, `YYYY-MM`. Read it from the original file's
   * Exif before the metadata is removed, with `photoTakenMonth`. Never in the
   * future, and not before 1990.
   */
  taken?: string;
}

/** What a vote is on: a published traveller photo or a Commons file matched to the place, exactly one. */
export type PhotoVoteTarget =
  | {
      /** Id of the published photo, `pho_<ulid>`. The intake refuses the traveller's own photo. */
      photo: string;
      commons?: never;
    }
  | {
      /** A Wikimedia Commons file matched to the place, its name without `File:`. */
      commons: string;
      photo?: never;
    };

/** The vote, as `vote`, or as `helpful` from code written for an SDK before 0.41.0. Never both. */
export type PhotoVoteChoice =
  | {
      /** `helpful`, `not_helpful`, or `none` to take back an earlier vote. */
      vote: PhotoVoteValue;
      helpful?: never;
    }
  | {
      /** @deprecated Use `vote`. True is `helpful`, false is `none`. */
      helpful: boolean;
      vote?: never;
    };

export type PhotoVoteInput = PhotoVoteTarget &
  PhotoVoteChoice & {
    /** The photo's place. */
    place: string;
    /** The signed-in traveller's account id. Required for votes. */
    contributor: string;
    consent: boolean;
    /**
     * The caller's own id for this submission, 1 to 100 characters. Kept with
     * the queued item and passed back to `onAnswered`. Never sent to the intake.
     */
    ref?: string;
  };

/** An owner's hero photo choice: exactly one of `photo`, `commons` or `none`. */
export type HeroPhotoInput = {
  place: string;
  consent: boolean;
} & (
  | {
      /** A published photo of the place, `pho_<ulid>`. */
      photo: string;
      commons?: never;
      none?: never;
    }
  | {
      /** A Commons file matched to the place, its name without `File:`. */
      commons: string;
      photo?: never;
      none?: never;
    }
  | {
      /** Clears the owner's choice. */
      none: true;
      photo?: never;
      commons?: never;
    }
);

export interface PhotoReportInput {
  /** The photo's place. */
  place: string;
  /** Id of the published photo, `pho_<ulid>`. */
  photo: string;
  reason: PhotoReportReason;
  contributor?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

export interface PhotoRemovalInput {
  /** The photo's place. */
  place: string;
  /** Id of the contributor's own photo, `pho_<ulid>`. */
  photo: string;
  /** The signed-in traveller's account id: the one that sent the photo. */
  contributor: string;
  /**
   * A proof from your app's server that the signed-in account is this
   * contributor (`signContributorProof`). Needed when the app key has
   * `contributor_proof_key`; the intake answers 401 `proof_required` or
   * `proof_invalid` without it. Make it right before the call: it lives at
   * most an hour, and a queued item sent later than that is refused.
   */
  contributorProof?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

/** What `eraseReviews` takes: the same as `erasePhotos`. */
export interface ReviewErasureInput {
  /** The account id whose reviews are removed: the `contributor` its reviews were sent with. */
  contributor: string;
  /**
   * A proof from your app's server that the signed-in account is this
   * contributor (`signContributorProof` with action `review_erasure` and
   * photo `"*"`). Needed when the app key has `contributor_proof_key`; the
   * intake answers 401 `proof_required` or `proof_invalid` without it. Make it
   * right before the call: it lives at most an hour, and a queued item sent
   * later than that is refused.
   */
  contributorProof?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

export interface PhotoErasureInput {
  /** The account id whose photos are removed. */
  contributor: string;
  /**
   * A proof from your app's server that the signed-in account is this
   * contributor (`signContributorProof`). Needed when the app key has
   * `contributor_proof_key`; the intake answers 401 `proof_required` or
   * `proof_invalid` without it. Make it right before the call: it lives at
   * most an hour, and a queued item sent later than that is refused.
   */
  contributorProof?: string;
  consent: boolean;
  /**
   * The caller's own id for this submission, 1 to 100 characters. Kept with
   * the queued item and passed back to `onAnswered`. Never sent to the intake.
   */
  ref?: string;
}

/**
 * What a photo upload came to. Photos are never queued, because the files are
 * too big for the queue's storage: on `offline` the app keeps the files and
 * calls `photo` again later. `error` is the intake's reason on a refusal, such
 * as `rate_limited`, `attestation_invalid` or `not_jpeg`, or, with
 * `httpStatus` 0, `erased`: `erasePhotos` was called for its contributor
 * before it went. It is `offline` too while an earlier request to erase the
 * contributor's photos has not been sent, as it would be erased with them.
 */
export type PhotoResult =
  | { status: "sent"; id: string }
  /** The place is a new place still waiting for its id. The photo goes on a later `flush`; keep the files until `onPhotoSettled`. */
  | { status: "waiting" }
  | { status: "rejected"; httpStatus: number; error?: string }
  /**
   * The photo service takes photos only from a newer version of the app
   * (`403 app_update_required`). `minimum` is the lowest version it takes,
   * when it says. Ask the traveller to update the app to add photos. A photo
   * waiting for a new place stays waiting, so it goes from the updated app.
   */
  | { status: "update_required"; minimum?: string }
  | { status: "offline" };

/** Where a new place a ref names stands: still `waiting` to be sent, `sent` with its `ocdb_` id, `dropped`, or `unknown`. */
export type NewPlaceStatus = { status: "waiting" } | { status: "sent"; place: string } | { status: "dropped" } | { status: "unknown" };

/**
 * What became of a photo that waited for a new place's id. `sent` carries the
 * photo id. `dropped` says why: `new_place_dropped` (the new place was dropped
 * or refused), `photo_missing` (`loadPhoto` gave null), `rejected` (the photo
 * service refused it, with `httpStatus` and `error`), `expired` (it waited
 * longer than `maxQueueAgeMs`) or `erased` (`erasePhotos` was called for its
 * contributor before it went). Either way the app can delete its files.
 */
export interface PhotoSettled {
  key: string;
  /** The ref of the new place the photo waited for. */
  newPlace: string;
  outcome:
    | { status: "sent"; id: string; place: string }
    | { status: "dropped"; reason: "new_place_dropped" | "photo_missing" | "rejected" | "expired" | "erased"; httpStatus?: number; error?: string };
}

/**
 * A photo pass for the photo server's `x-photo-pass` header, or why there is
 * none. `expires` is ISO 8601 UTC.
 */
export type PhotoPassResult =
  | { status: "ok"; pass: string; expires: string }
  | { status: "rejected"; httpStatus: number; error?: string }
  | { status: "offline" };

/**
 * What a report, review, check, review report or withdraw came to. On
 * `sent`, `state` and `heldReason` are the intake's decision (`ItemDecision`).
 */
export type SubmitResult =
  | ({ status: "sent"; id: string } & ItemDecision)
  | { status: "queued" }
  | { status: "rejected"; httpStatus: number };

/** How a `flush` picks the items it tries. */
export interface FlushOptions {
  /**
   * `true` tries every item now, skipping the client's own backoff after a
   * failed try. Each item waits out the wait the intake gave it (a 429 with
   * `Retry-After`, or a batch item's `retry_after`), so an item the intake has
   * not yet answered is tried once, and an item waiting
   * for a new place's id still waits for it. Items older than
   * `maxQueueAgeMs` are still dropped.
   */
  ignoreBackoff?: boolean;
}

/**
 * How the queue stands, in counts and times only: never what a traveller
 * wrote, the device or the contributor, so it can go to an error tracker.
 */
export interface QueueSummary {
  items: number;
  /** Items tried at least once. */
  tried: number;
  /** When the oldest item was queued, in milliseconds, or null for an empty queue. */
  oldestQueuedAt: number | null;
  mostAttempts: number;
  /** The submission types in the queue, sorted, each once. */
  types: string[];
  /**
   * When the next item is due, in milliseconds, or null when none is waiting:
   * every item is due now or waits for a new place's id.
   */
  nextAttemptAt: number | null;
  /** The end of the longest wait the intake asked for that is not over yet, or null. */
  intakeWaitUntil: number | null;
  /** Items waiting for a new place's id. */
  waitingForNewPlace: number;
}

/** What `queuedRefs` answers on the feedback client. */
export interface QueuedRefs {
  refs: string[];
}

/** What `queuedRefs` answers on the photo client. */
export interface PhotoQueuedRefs extends QueuedRefs {
  /** The `key` of each photo waiting for a new place's id. */
  waitingPhotoKeys: string[];
}

export interface FlushResult {
  sent: number;
  dropped: number;
  remaining: number;
}

export interface OwnerClaimInput {
  place: string;
  owner: OwnerContact;
  /** https page on the owner's own website or Facebook page where they will show the code. */
  proofUrl: string;
  /** The owner ticked the box agreeing to the owner terms. */
  termsAccepted: boolean;
}

export interface OwnerListingInput {
  location: LatLon;
  owner: OwnerContact;
  proofUrl: string;
  listing: OwnerListingSubmission["listing"];
  termsAccepted: boolean;
}

export interface OwnerUpdateInput {
  place: string;
  update: OwnerUpdate;
  termsAccepted: boolean;
}

export interface FeedbackClient {
  /**
   * Queues a report and tries to send it. Resolves once the send has been
   * tried, or with `{ wait: false }` as soon as it is saved (`SubmitOptions`).
   */
  report(input: ReportInput, options?: SubmitOptions): Promise<SubmitResult>;
  /**
   * Sends a traveller's edit of one place: one fact report for each fact, in
   * the order given, each queued and retried like `report`. Every fact is
   * checked first, so one refused fact throws before anything is queued. The
   * facts are then queued together and sent in one batch with one
   * attestation. The intake counts an install's reports about one place in a
   * day once against its daily limits, so a full edit costs no more than one
   * fact. Resolves with each fact's result, in the same order.
   */
  reportFacts(input: FactsInput, options?: SubmitOptions): Promise<FactResult[]>;
  review(input: ReviewInput, options?: SubmitOptions): Promise<SubmitResult>;
  check(input: CheckInput, options?: SubmitOptions): Promise<SubmitResult>;
  /** Reports a published review. Queued and retried like the others. */
  reportReview(input: ReviewReportInput): Promise<SubmitResult>;
  /**
   * Asks for every review the contributor sent to be removed from the data,
   * for example when the traveller deletes their account or their data. The
   * next apply run takes their reviews out of the data and its ratings, and
   * drops any still waiting for a person. Queued and retried, like feedback.
   */
  eraseReviews(input: ReviewErasureInput): Promise<SubmitResult>;
  /**
   * Takes back a new place this install sent. Within 24 hours of the report
   * the place comes down; after that the intake counts it as a report.
   * Queued and retried like the others.
   */
  withdraw(input: WithdrawInput): Promise<SubmitResult>;
  /**
   * Claims an existing place for its owner. Sent at once, never queued, because
   * the token in the answer is shown only once. Show `code` and `token` to the
   * owner straight away.
   */
  ownerClaim(input: OwnerClaimInput): Promise<OwnerClaimResponse>;
  /** Lists a private property (farm stay) that is not in the data yet. Sent at once. */
  ownerListing(input: OwnerListingInput): Promise<OwnerClaimResponse>;
  /** Sends an owner's change, with the token from their approved claim. Sent at once. */
  ownerUpdate(token: string, input: OwnerUpdateInput): Promise<AcceptedResponse>;
  /**
   * Sends queued items that are due. Call when the app comes to the foreground
   * or regains a connection. With `ignoreBackoff`, every item is tried now
   * (`FlushOptions`).
   */
  flush(options?: FlushOptions): Promise<FlushResult>;
  /** Number of items waiting to be sent. */
  pending(): Promise<number>;
  /**
   * How this client's queue stands (`QueueSummary`). Sees every item queued
   * by an earlier call. Makes no request and changes nothing in the queue. The
   * only write it can cause is the one-off save of new idempotency keys, when
   * it is the client's first call over a stored queue holding an item whose
   * key the intake would refuse.
   */
  queueSummary(): Promise<QueueSummary>;
  /**
   * The `ref` of each item still queued, in queue order, then of each item
   * already settled whose answer `onAnswered` has not finished with yet, so an
   * app can tell an item still with the SDK from one that is lost. An item
   * queued without a ref is left out. Sees every item queued by an earlier call.
   * Makes no request and changes nothing in the queue. The only write it can
   * cause is the one-off save of new idempotency keys, when it is the client's
   * first call over a stored queue holding an item whose key the intake would
   * refuse.
   */
  queuedRefs(): Promise<QueuedRefs>;
  /**
   * Where the new place a `new_place` report's ref names stands: `waiting`,
   * `sent` with its `ocdb_` id, `dropped`, or `unknown`. Pass it to a photo
   * client as `resolveNewPlace`, so photos of a new place can wait for its id.
   */
  newPlace(ref: string): Promise<NewPlaceStatus>;
  /**
   * Where each contribution is, by the id the intake answered when it was
   * sent (`outcome.id` in `onAnswered`, or `id` in a `sent` result). Asks
   * `GET /v1/feedback/progress` at once, never queued, in calls of up to 100
   * ids, and answers one `Progress` for each id in the order given. An id
   * that is not a feedback id (such as a photo's `pho_` id, which `photos.progress` answers) is answered
   * `unknown` without asking. Throws `ProgressRequestError` when the intake
   * cannot be reached or refuses the call.
   */
  progress(ids: readonly string[]): Promise<Progress[]>;
}

/**
 * The client for an app's own photo service: the Open Camping DB photo kit
 * (packages/intake with a photo bucket, packages/photos and the apply photo
 * rules) run by the app's developer. Open Camping DB itself holds no photos.
 */
export interface PhotoClient {
  /**
   * Uploads a photo of a place, sent at once and never queued. The answer's
   * id is the photo's, `pho_<ulid>`. The photo stays private until a person
   * or the apply rules accept it and its record is merged.
   */
  photo(input: PhotoInput): Promise<PhotoResult>;
  /**
   * A photo pass to send in `x-photo-pass` with every photo request. Kept in
   * memory and reused until five minutes before it expires, so call it before
   * each photo request. Pass `renew: true` after the photo server answers
   * `401 invalid_pass`, to drop the kept pass and get a new one. Needs an app
   * key that requires attestation, or one allowed unattested passes.
   */
  photoPass(options?: { renew?: boolean }): Promise<PhotoPassResult>;
  /** Reports a published photo. Queued and retried, like feedback. */
  reportPhoto(input: PhotoReportInput): Promise<SubmitResult>;
  /**
   * Votes a published traveller photo, or a Commons file matched to the
   * place, helpful or not helpful, or takes the vote back (`none`). One vote
   * per traveller per photo counts, the latest one, and the photo's record (or
   * the place's Commons counts) carries the counts from the next apply run.
   * Keep the traveller's own votes on the phone to show them. Queued and
   * retried, like feedback.
   */
  votePhoto(input: PhotoVoteInput): Promise<SubmitResult>;
  /**
   * Sets the place's hero photo for its verified owner, with the token from
   * their approved claim: a traveller photo, a Commons file, or `none` to
   * clear the choice. Sent at once, never queued. The photo intake checks the
   * token with Open Camping DB's owner check first, and throws
   * `OwnerRequestError` with 403 when it is not the place's owner's, or 503
   * when the check can't be made. The records carry `hero: true` from the
   * next apply run.
   */
  setHeroPhoto(token: string, input: HeroPhotoInput): Promise<AcceptedResponse>;
  /**
   * Asks for one of the contributor's own photos to be removed. The photo
   * service stops serving it at once when it can confirm the photo is theirs,
   * and the next apply run deletes its record and files. Queued and retried,
   * like feedback.
   */
  removePhoto(input: PhotoRemovalInput): Promise<SubmitResult>;
  /**
   * Asks for every photo from the contributor to be removed. Call it before
   * deleting the account. Queued and retried, like feedback. Their photos
   * still waiting for a new place are never sent: `onPhotoSettled` hears of
   * each as `erased`. While one of their photos is uploading, the request is
   * saved and goes once that is over: the answer is then `queued`.
   */
  erasePhotos(input: PhotoErasureInput): Promise<SubmitResult>;
  /** Sends queued reports and erasures that are due, as the feedback client's `flush` does. Call when the app comes to the foreground. */
  flush(options?: FlushOptions): Promise<FlushResult>;
  /** Number of items waiting to be sent. */
  pending(): Promise<number>;
  /**
   * How this client's queue stands, as the feedback client's `queueSummary`
   * answers, with the same single write it can cause as its first call. On this
   * client `waitingForNewPlace` is always 0, because photos waiting for a new
   * place are not queue items: they are in `queuedRefs().waitingPhotoKeys`.
   */
  queueSummary(): Promise<QueueSummary>;
  /**
   * The `ref` of each item still queued or settled with its answer not yet
   * given to `onAnswered`, as the feedback client's `queuedRefs` answers, and the `key` of each photo still waiting for a new
   * place's id, in the order they were taken: keep those files. Causes the same
   * single write as `queueSummary` when it is the client's first call.
   */
  queuedRefs(): Promise<PhotoQueuedRefs>;
  /**
   * Where each photo is, by the `pho_` id its upload answered (`id` in a
   * `sent` result or in `onPhotoSettled`). Asks the photo intake's
   * `GET /v1/photos/progress` at once, in calls of up to 100 ids, and answers
   * one `Progress` for each id in the order given, as the feedback client's
   * `progress` does: `received`, `waiting`, `accepted`, `held` (with
   * `held_reason`, one of `PHOTO_HELD_REASONS`), `refused` (with `by` and
   * `reason`), `in_data` (published in the photo records, with `in_data_at`)
   * or `unknown`. Unlike feedback, a photo can leave `in_data`: hidden after
   * reports it is `held`, removed it is `refused`. An id that is not a photo
   * id is answered `unknown` without asking. Throws `ProgressRequestError`
   * when the photo intake cannot be reached or refuses the call.
   */
  progress(ids: readonly string[]): Promise<Progress[]>;
}

/** Options for a photo client: as for feedback, with the photo service's endpoint and app key. */
export interface PhotoClientOptions extends FeedbackClientOptions {
  /**
   * Where a new place stands, for photos of a place still waiting for its id:
   * pass the feedback client's `newPlace`. Needed to photograph a new place.
   */
  resolveNewPlace?: (ref: string) => Promise<NewPlaceStatus>;
  /** The files the app kept under `key`, or null when it no longer has them. Needed to photograph a new place. */
  loadPhoto?: (key: string) => Promise<{ full: ArrayBuffer | Uint8Array; thumb: ArrayBuffer | Uint8Array } | null>;
  /** Called once for each photo that waited for a new place, when it was uploaded or dropped. Errors in it are caught. */
  onPhotoSettled?: (settled: PhotoSettled) => Promise<void> | void;
}

export class ConsentRequiredError extends Error {
  constructor() {
    super("Sending needs consent: true, given after the user agreed to CONSENT_TEXT, or to the app's own photo terms for photos");
    this.name = "ConsentRequiredError";
  }
}

export class OwnerTermsRequiredError extends Error {
  constructor() {
    super("Owner submissions need termsAccepted: true, given after the owner agreed to the owner terms");
    this.name = "OwnerTermsRequiredError";
  }
}

/** The intake refused an owner submission, or could not be reached (httpStatus 0). Nothing was queued. */
export class OwnerRequestError extends Error {
  readonly httpStatus: number;
  readonly details: string[];
  constructor(httpStatus: number, details: string[] = []) {
    super(
      httpStatus === 0
        ? "The intake could not be reached. Nothing was sent; try again when online."
        : `The intake refused the owner submission with ${httpStatus}${details.length ? `: ${details.join("; ")}` : ""}`,
    );
    this.name = "OwnerRequestError";
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

/** `progress()` could not ask the intake (httpStatus 0), or the intake refused the call with httpStatus. */
export class ProgressRequestError extends Error {
  readonly httpStatus: number;
  constructor(httpStatus: number) {
    super(httpStatus === 0 ? "The intake could not be reached. Try again when online." : `The intake refused the progress call with ${httpStatus}`);
    this.name = "ProgressRequestError";
    this.httpStatus = httpStatus;
  }
}

/** Most ids in one `GET /v1/feedback/progress` call. */
export const MAX_PROGRESS_IDS = 100;

export class FeedbackValidationError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`Feedback is not valid: ${errors.join("; ")}`);
    this.name = "FeedbackValidationError";
    this.errors = errors;
  }
}

interface QueueItem {
  /** The item's own id, kept across restarts. Sent as its idempotency key, so a send the intake already took is not stored again. */
  localId: string;
  /** The caller's own ref, kept here and never sent. Items queued before 0.8.0 have none. */
  ref?: string;
  body: FeedbackSubmission;
  queuedAt: number;
  attempts: number;
  nextAttemptAt: number;
  /**
   * The end of a wait the intake asked for (a 429 with `Retry-After`, or a
   * batch item's `retry_after`), in milliseconds. `nextAttemptAt` is set to the
   * same time, so a client that does not know this field waits as before.
   * Removed once the wait is over. Items queued before 0.29.0 have none.
   */
  intakeWaitUntil?: number;
  /** The ref of the new place this item waits for. While set, `body.place` is a placeholder and the item is never sent. */
  waitsFor?: string;
}

/** What became of a new place a ref names, kept so items queued later or after a restart can follow it. */
interface NewPlaceRecord {
  place?: string;
  dropped?: true;
  at: number;
}

/** Stands in for a new place's id in a waiting item, so the item validates. Never sent. */
const PENDING_PLACE = "ocdb_00000000000000000000000000";

/**
 * What became of a queued item. `id` is the intake's id for it (for a new
 * place, the id to pass to `newPlaceId`), and `state` and `heldReason` say
 * whether it went live or is held (`ItemDecision`). `httpStatus` is the intake's refusal,
 * or 0 when the SDK dropped the item unsent because it grew too old, the
 * queue was full, or (with `reason`) the new place it waited for was dropped.
 */
export type AnswerOutcome =
  | ({ kind: "sent"; id: string } & ItemDecision)
  | {
      kind: "dropped";
      httpStatus: number;
      /** `new_place_dropped`: the item waited for a new place (`NewPlaceRef`) that was dropped or refused, so it was never sent. */
      reason?: "new_place_dropped";
    };

/**
 * The codes for why an item is held: most are given by the intake at send
 * time, and some (`ai_cap`) only later, on the item's progress. Adding a code
 * is additive; renaming or removing one is a breaking change.
 *
 * - `not_attested`: the report was not from an attested install, so a person
 *   reads it (a contact), the next apply run puts it in the data as a gap fill
 *   (a fixed-value fact the place has no value for), or a second device has to
 *   agree (any other fact). On a doubt or a confirmation of a value doubts took
 *   down, none of the reports counted was attested.
 * - `owner_value`: the place's owner set the value.
 * - `disagreement`: another source sent a different value within 90 days, or as
 *   many sources confirm a doubted fact as doubt it.
 * - `link_check`: a link failed the link rules or the malware check.
 * - `text_check`: free text failed the text checks.
 * - `unconfirmed`: a contact report from one source, or with none attested.
 * - `no_contributor`: a new place sent without a contributor.
 * - `daily_cap`: the contributor has had 50 live changes this UTC day.
 * - `ai_check`: the AI check flagged free text.
 * - `repeated_text`: free text nearly the same as text three other sources
 *   sent in the last 30 days, so the AI reviewer reads it.
 * - `check_unavailable`: a check could not run, so the item waits.
 * - `unknown_place`: the intake does not have the place yet.
 * - `blocked`: the contributor is blocked.
 * - `no_value`: a contact report or doubt about a fact the place does not have.
 * - `invalid_value`: not a valid value for the fact.
 * - `single_doubt`: one traveller doubts the fact, so a reviewer reads it. The fact stays.
 * - `protected_source`: a doubt about a fact from OSM or the owner, which doubts never take down.
 * - `taken_down`: a report of a value doubts took down, which returns when two new travellers confirm it.
 * - `not_seasonal`: `pets_months` for a place whose `pets` is not `seasonal`, so a person checks it.
 * - `unlikely_charge`: a `charge` or `charge_powered` over 250 AUD a night, or more than 50% above or
 *   below the place's current charge, so a person checks it before it is published.
 * - `commons_report`: a report that a Commons photo is not of the place. The app hides it for the
 *   traveller at once, a reviewer gets the case, and two sources hide it for everyone.
 * - `not_own_value`: a `clear` of a value another traveller set, or one the intake cannot tie to
 *   this install, so a person decides.
 * - `source_link`: a fact report without attestation that carries a source link. The apply run
 *   reads the page, and the value goes live when the page shows it or a second source agrees.
 * - `disputed`: the place is frozen because three or more sources sent conflicting values for one of
 *   its facts within 24 hours. No fact on it changes until a reviewer settles the value, or for
 *   14 days when no one does.
 * - `ai_cap`: never given at send time. On an item's progress: the AI reviewer was unsure, and its
 *   second model's monthly spending cap was reached, so a person decides.
 * - `contact_check`: a contact the automatic contact checks have not passed yet. At send time an
 *   attested contact goes live only when the place's own website shows it; otherwise the apply run
 *   checks it in full, and one that fails a check goes to the AI reviewer.
 * - `network_reputation`: an attested item from a network on the intake's blocklist, which the AI
 *   reviewer reads before it counts. The intake gives it at send time only on the items it decides.
 * - `implausible_location`: a new place the map data puts in the sea or a lake, on a major road's
 *   carriageway or inside a building footprint, so the AI reviewer checks it before it is listed.
 *   Remoteness is never a reason.
 * - `waiting_value`: a doubt about a fact while another source's report of a new value for it waits
 *   for a second source (an unconfirmed value on the recent list). It counts against that report,
 *   and the place's fact stays.
 * - `new_place_cap`: a new place past the contributor's first 50 new places this UTC day (per install
 *   without a contributor). It is stored rather than refused by that count, though the daily limits
 *   still apply, and the AI reviewer checks it before it is listed, then a person when the reviewer
 *   is unsure.
 */
export const HELD_REASONS = [
  "not_attested",
  "owner_value",
  "disagreement",
  "link_check",
  "text_check",
  "unconfirmed",
  "no_contributor",
  "daily_cap",
  "ai_check",
  "check_unavailable",
  "unknown_place",
  "blocked",
  "no_value",
  "invalid_value",
  "single_doubt",
  "protected_source",
  "taken_down",
  "not_seasonal",
  "unlikely_charge",
  "commons_report",
  "not_own_value",
  "ai_cap",
  "repeated_text",
  "contact_check",
  "network_reputation",
  "source_link",
  "disputed",
  "implausible_location",
  "waiting_value",
  "new_place_cap",
] as const;

/** Why an item is held: at send time by the intake, or later on its progress (`ai_cap`). */
export type HeldReason = (typeof HELD_REASONS)[number];

const KNOWN_HELD_REASONS: ReadonlySet<string> = new Set<string>(HELD_REASONS);

/**
 * What the intake decided about a sent item. `state` is `live` when the change
 * shows at once (on the recent list), or `held` when it waits for a reviewer,
 * with `heldReason`. Both are absent when the intake did not decide the item at
 * send time (the apply decides it later), and from intakes older than 0.10.0.
 * `heldReason` is also absent when the intake sent a code this SDK does not know.
 */
export interface ItemDecision {
  state?: "live" | "held";
  heldReason?: HeldReason;
}

/** The decision in an accepted item's answer, as `ItemDecision`. Empty when the answer has none this SDK can read. */
export function itemDecision(answer: unknown): ItemDecision {
  if (typeof answer !== "object" || answer === null) return {};
  const { state, held_reason } = answer as { state?: unknown; held_reason?: unknown };
  if (state === "live") return { state: "live" };
  if (state !== "held") return {};
  return typeof held_reason === "string" && KNOWN_HELD_REASONS.has(held_reason) ? { state: "held", heldReason: held_reason as HeldReason } : { state: "held" };
}

/** What `onAnswered` is told when a queued item is settled. */
export interface Answer {
  /** The `ref` the caller gave the submission. Absent when it had none. */
  ref?: string;
  /** The submission's type, such as `report` or `check`. */
  type: FeedbackSubmission["type"];
  outcome: AnswerOutcome;
}

type Outcome = AnswerOutcome;

/** Most items in one batch: the intake's limit for `POST /v1/feedback/batch`. */
export const MAX_BATCH_SIZE = 50;

/** Longest `ref` a caller can give a submission. */
export const MAX_REF_LENGTH = 100;

const BASE_DELAY_MS = 30_000;
/** A photo pass is renewed when it has less than this left. */
const PASS_REFRESH_MS = 5 * 60 * 1000;
const MAX_DELAY_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest wait an intake's `Retry-After` or `retry_after` sets: a day. */
const MAX_INTAKE_WAIT_MS = DAY_MS;
/** Kinds kept when the queue is full: a request to erase or remove what a contributor sent. */
const ERASURES: ReadonlySet<string> = new Set(["review_erasure", "photo_erasure", "photo_removal"]);
/** Default longest wait for one request or attestation (`timeoutMs`). */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** A request or attestation that ran past `timeoutMs`. */
class RequestTimeoutError extends Error {
  constructor() {
    super("the request ran past its timeout");
    this.name = "RequestTimeoutError";
  }
}

function defaultRandomUUID(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") {
    c.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A JPEG starts with the SOI marker and another marker: FF D8 FF. */
/**
 * A photo focus as the client sends it: `x` and `y` rounded to 3 decimal
 * places, or a problem when either is not a number from 0 to 1.
 */
function photoFocusOf(value: PhotoFocus | undefined, problems: string[]): PhotoFocus | undefined {
  if (value === undefined) return undefined;
  const { x, y } = (value ?? {}) as Partial<PhotoFocus>;
  const ok = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  if (!ok(x) || !ok(y)) {
    problems.push("focus must have x and y, each a number from 0 to 1");
    return undefined;
  }
  return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
}

export function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function base64Url(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += alphabet[(n >> 18) & 63]! + alphabet[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += alphabet[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += alphabet[n & 63]!;
  }
  return out;
}

/** Whether an answer is the intake's own refusal: JSON with a string `error`. */
function isIntakeRefusal(answer: unknown): boolean {
  return answer !== null && typeof answer === "object" && typeof (answer as { error?: unknown }).error === "string";
}

/** Delay before the next try after `attempts` failures, with jitter between half and all of it. */
export function backoffDelay(attempts: number, random: () => number = Math.random): number {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(ceiling * (0.5 + random() * 0.5));
}

/** For a photo that goes no further, such as when the signal is gone: an upload holds back a request to erase. */
const LONGEST_UPLOAD_MS = 30 * 60_000;

/** The answer for a photo whose contributor asked for their photos to be erased before it went. */
const ERASED: PhotoResult = { status: "rejected", httpStatus: 0, error: "erased" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request that takes back each kind of contribution. */
const TAKEN_BACK_BY: Partial<Record<FeedbackSubmission["type"], FeedbackSubmission["type"]>> = { review: "review_erasure", photo_vote: "photo_erasure" };

const contributorOf = (item: QueueItem) => (item.body as { contributor?: string }).contributor;

function createClient(
  options: PhotoClientOptions,
): FeedbackClient & Omit<PhotoClient, "progress" | "queuedRefs"> & { photoProgress: PhotoClient["progress"]; photoQueuedRefs: PhotoClient["queuedRefs"] } {
  const {
    appKey,
    appVersion,
    storage,
    maxQueueLength = 100,
    maxQueueAgeMs = 30 * DAY_MS,
    storagePrefix = "ocdb.feedback",
    maxBatchSize = MAX_BATCH_SIZE,
  } = options;
  if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1 || maxBatchSize > MAX_BATCH_SIZE) {
    throw new Error(`maxBatchSize must be a whole number from 1 to ${MAX_BATCH_SIZE}`);
  }
  if (!isIntakeEndpoint(options.endpoint)) {
    throw new Error("endpoint must be an https URL with no user name, password, query or fragment (http only on localhost, 127.0.0.1 or [::1])");
  }
  const url = `${options.endpoint.replace(/\/+$/, "")}/v1/feedback`;
  const batchUrl = `${url}/batch`;
  // An intake without the batch route (404 or 405) is sent one item at a time from then on.
  let batchRoute = true;
  const photoUrl = `${options.endpoint.replace(/\/+$/, "")}/v1/photos`;
  const passUrl = `${photoUrl}/pass`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!(timeoutMs > 0)) throw new Error("timeoutMs must be above 0");
  /** Runs `work`, aborting it and rejecting with RequestTimeoutError past `limit`, whether or not it heeds the signal. */
  function withTimeout<T>(work: (signal?: AbortSignal) => Promise<T>, limit = timeoutMs): Promise<T> {
    const controller = typeof AbortController === "function" ? new AbortController() : undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort();
        reject(new RequestTimeoutError());
      }, limit);
    });
    return Promise.race([work(controller?.signal), late]).finally(() => clearTimeout(timer));
  }
  const rawFetch: FetchLike =
    options.fetch ?? ((input, init) => (globalThis.fetch as unknown as FetchLike)(input, init));
  const doFetch: FetchLike = (input, init) => withTimeout((signal) => rawFetch(input, signal ? { ...init, signal } : init));
  const doFetchPhoto: PhotoFetchLike =
    options.fetchPhoto ?? ((input, init) => (globalThis.fetch as unknown as PhotoFetchLike)(input, init));
  const randomUUID = options.randomUUID ?? defaultRandomUUID;
  if (options.deviceId !== undefined && !UUID.test(options.deviceId)) {
    throw new Error("deviceId must be a UUID");
  }
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const deviceKey = `${storagePrefix}.device`;
  const queueKey = `${storagePrefix}.queue`;
  const corruptQueueKey = `${queueKey}.corrupt`;
  const newPlacesKey = `${storagePrefix}.newplaces`;
  const waitingPhotosKey = `${storagePrefix}.waitingphotos`;

  if (!appKey) throw new Error("appKey is required");
  if (!appVersion) throw new Error("appVersion is required");

  // The parsed queue, read from storage on the first operation, not when the
  // client is made, and kept in step with every save.
  let cachedQueue: QueueItem[] | undefined;

  // Every read-modify-write of the queue runs through this chain, one at a time.
  // The in-memory queue changes only once a save has gone through, or in a step
  // that can't fail, so a task that fails leaves it right.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task, task);
    chain = run.catch(() => undefined);
    return run;
  }

  // Flushes run one at a time through a chain of their own, and hold the queue's chain only to read and save it,
  // never during a request, so a new item is saved at once while a flush is under way.
  let flushes: Promise<unknown> = Promise.resolve();
  function oneFlush<T>(task: () => Promise<T>): Promise<T> {
    const run = flushes.then(task, task);
    flushes = run.catch(() => undefined);
    return run;
  }

  // Refused proofs for onAttestationRejected, told once the send that met them is over, so the hook may call the client.
  const refusals: { error: AttestationError; answer: unknown }[] = [];
  let tellingRefusals = false;
  /** One hook call at a time, so two refusals do not both register a new key. A call made meanwhile leaves its refusal to the one telling. */
  async function tellRefusals(): Promise<void> {
    if (tellingRefusals) return;
    tellingRefusals = true;
    for (let refusal = refusals.shift(); refusal; refusal = refusals.shift()) {
      await callRefusalHook(options.onAttestationRejected, refusal.error, refusal.answer);
    }
    tellingRefusals = false;
  }

  // The device id, read or made on the first operation that needs it, then kept.
  let deviceId: string | undefined = options.deviceId;
  async function device(): Promise<string> {
    if (deviceId) return deviceId;
    const existing = await storage.getItem(deviceKey);
    // The intake refuses everything from an id that is not a UUID, so a damaged one is made again.
    if (existing && UUID.test(existing)) {
      deviceId = existing;
      return existing;
    }
    const id = randomUUID();
    await storage.setItem(deviceKey, id);
    deviceId = id;
    return id;
  }

  async function readQueue(): Promise<QueueItem[]> {
    cachedQueue ??= await readQueueFromStorage();
    return cachedQueue;
  }

  async function readQueueFromStorage(): Promise<QueueItem[]> {
    const raw = await storage.getItem(queueKey);
    if (!raw) return [];
    let queue: QueueItem[] | undefined;
    let changed = false;
    try {
      const parsed: unknown = JSON.parse(raw);
      // An item with no type is not one a client saved, and nothing could be done with it.
      if (Array.isArray(parsed)) queue = (parsed as (QueueItem | null)[]).filter((item): item is QueueItem => typeof item?.body?.type === "string");
    } catch {
      // Unreadable: kept aside below.
    }
    if (!queue) {
      // Moved aside before anything is saved over it, so the text is not lost. A failed move rejects the operation.
      await storage.setItem(corruptQueueKey, raw);
      await storage.removeItem(queueKey);
      const hook = options.onQueueUnreadable;
      if (hook) {
        void Promise.resolve()
          .then(() => hook({ keptAt: corruptQueueKey }))
          .catch(() => undefined);
      }
      return [];
    }
    try {
      // Every item needs a key the intake takes. One queued without (or with one it would refuse) gets a new one, kept from now on.
      for (const item of queue) {
        if (!isIdempotencyKey(item.localId)) {
          item.localId = newKey();
          changed = true;
        }
      }
    } catch {
      return [];
    }
    // Saved outside the try, so a failed save rejects the operation and nothing is cached over the stored items.
    if (changed) await writeQueue(queue);
    return queue;
  }

  // What became of new places that items can wait for, by the new place's ref.
  let newPlaces: Map<string, NewPlaceRecord> | undefined;
  /** Whether `newPlaces` holds something storage does not. It is saved before the queue, so a sent place's id is never lost with its item. */
  let newPlacesChanged = false;
  async function readNewPlaces(): Promise<Map<string, NewPlaceRecord>> {
    if (newPlaces) return newPlaces;
    const raw = await storage.getItem(newPlacesKey);
    const map = new Map<string, NewPlaceRecord>();
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object") for (const [k, v] of Object.entries(parsed as Record<string, NewPlaceRecord>)) map.set(k, v);
    } catch {
      // An unreadable record is treated as empty.
    }
    newPlaces = map;
    return map;
  }
  async function writeNewPlaces(): Promise<void> {
    if (!newPlaces) return;
    const t = now();
    for (const [k, v] of newPlaces) if (t - v.at > maxQueueAgeMs) newPlaces.delete(k);
    if (newPlaces.size === 0) await storage.removeItem(newPlacesKey);
    else await storage.setItem(newPlacesKey, JSON.stringify(Object.fromEntries(newPlaces)));
    newPlacesChanged = false;
  }
  const isNewPlaceItem = (item: QueueItem) =>
    item.ref !== undefined && item.body.type === "report" && (item.body as { report?: { kind?: string } }).report?.kind === "new_place";

  async function writeQueue(items: QueueItem[]): Promise<void> {
    if (items.length === 0) await storage.removeItem(queueKey);
    else await storage.setItem(queueKey, JSON.stringify(items));
    cachedQueue = items;
  }

  type Sent = "sent" | "drop" | "stop";
  /** `wait` is how long, in milliseconds, the intake asked for a kept item to wait. */
  type Settled = { result: Sent; outcome?: Outcome; wait?: number };

  /**
   * What one item's answer means: `sent`, `drop`, or `stop` (kept, and the
   * flush stops). Network errors, 408, 429, 5xx and a refused assertion keep
   * it. Any other refusal drops it. A 429 with a retry-after waits that long.
   * The outcome is given back to be recorded, in order, by the caller.
   */
  function settle(status: number, answer: unknown, retryAfter: number): Settled {
    if (status >= 200 && status < 300) {
      const id = (answer as { id?: unknown } | null | undefined)?.id;
      // A 2xx without a readable body still means the intake has it.
      return { result: "sent", outcome: { kind: "sent", id: typeof id === "string" ? id : "", ...itemDecision(answer) } };
    }
    if (status === 429) {
      return settleKept(status, retryAfter);
    }
    if (status >= 500 || status === 408) return { result: "stop" };
    // A refused assertion keeps the item: the next try brings a fresh
    // assertion or token. Any other 401 (an unknown app key) drops it.
    const error = attestationErrorIn(status, answer);
    if (error) {
      refusals.push({ error, answer });
      return { result: "stop" };
    }
    // A refused human check keeps the item too: the next try brings a fresh token.
    if (humanCheckErrorIn(status, answer)) return { result: "stop" };
    // Only the intake's own refusal (JSON with a string `error`) drops an item. Anything
    // else, such as a firewall's or proxy's HTML page or an unbound route, is kept to try again.
    if (!isIntakeRefusal(answer)) return { result: "stop" };
    return { result: "drop", outcome: { kind: "dropped", httpStatus: status } };
  }

  /** A new idempotency key: a UUID, or 32 random hex characters when `randomUUID` gives something the intake would refuse. */
  function newKey(): string {
    const id = randomUUID();
    if (isIdempotencyKey(id)) return id;
    return sha256Hex(`${id}:${now()}:${Math.random()}`).slice(0, 32);
  }

  /** Posts `body` with its attestation or human check. Undefined when it could not be proven or sent: try again later. */
  async function post(to: string, body: string, key?: string): Promise<{ status: number; answer: unknown; retryAfter: number } | undefined> {
    let attestation: Record<string, string> = {};
    if (options.attest) {
      try {
        const attest = options.attest;
        attestation = await withTimeout(() => Promise.resolve(attest({ body, bodySha256: sha256Hex(body) })));
      } catch {
        return undefined; // the platform could not attest now, so try again later
      }
    }
    if (options.humanCheck) {
      try {
        const check = options.humanCheck;
        const token = await withTimeout(() => Promise.resolve(check({ body, bodySha256: sha256Hex(body) })));
        if (typeof token !== "string" || token.length === 0) return undefined;
        attestation = { ...attestation, [HUMAN_CHECK_HEADER]: token };
      } catch {
        return undefined; // no human check now, so try again later
      }
    }
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await doFetch(to, {
        method: "POST",
        headers: { ...attestation, "content-type": "application/json", "x-app-key": appKey, ...(key ? { [IDEMPOTENCY_HEADER]: key } : {}) },
        body,
      });
    } catch {
      return undefined; // offline or the host is unreachable
    }
    let answer: unknown;
    try {
      answer = await withTimeout(() => res.json());
    } catch (error) {
      // An answer that stalls part way is treated as no answer at all: try again later.
      if (error instanceof RequestTimeoutError) return undefined;
      answer = undefined;
    }
    return { status: res.status, answer, retryAfter: Number(res.headers.get("retry-after")) };
  }

  /** Sends one item to `POST /v1/feedback`. */
  async function sendOne(item: QueueItem): Promise<Settled> {
    const res = await post(url, JSON.stringify(item.body), item.localId);
    if (!res) return { result: "stop" };
    return settle(res.status, res.answer, res.retryAfter);
  }

  /**
   * Sends items together to `POST /v1/feedback/batch`, with one attestation
   * over the whole body, and settles each by its own answer. A failure of
   * the whole batch settles each item as that answer would settle it alone:
   * offline, 408, 429, 5xx and a refused assertion keep them all (the hook
   * is called once), and 401 `invalid_app_key` drops them all. "fallback"
   * when the intake has no batch route (404, 405). "singly" when it refused
   * the batch itself (400, 403, 413), which says nothing of each item: they
   * are sent one at a time so each gets its own answer.
   */
  async function sendBatch(items: readonly QueueItem[]): Promise<Settled[] | "fallback" | "singly"> {
    const res = await post(batchUrl, JSON.stringify({ items: items.map((item) => item.body), keys: items.map((item) => item.localId) }));
    if (!res) return items.map(() => ({ result: "stop" as const }));
    if (res.status === 404 || res.status === 405) return "fallback";
    // A 400, 403 or 413 that is not the intake's own (a firewall's page, say) says nothing about the batch: keep every item.
    if ((res.status === 400 || res.status === 403 || res.status === 413) && !isIntakeRefusal(res.answer)) {
      return items.map(() => ({ result: "stop" as const }));
    }
    if (res.status === 400 || res.status === 403 || res.status === 413) return "singly";
    const answers = (res.answer as { items?: unknown } | null | undefined)?.items;
    if (res.status === 200 && Array.isArray(answers) && answers.length === items.length) {
      return answers.map((given: unknown) => {
        const answer = given as { status?: unknown; retry_after?: unknown } | null;
        // An item answer without a numeric status says nothing about the item: keep it to try again.
        return typeof answer?.status === "number" ? settle(answer.status, answer, Number(answer.retry_after)) : { result: "stop" as const };
      });
    }
    if (res.status >= 200 && res.status < 300) return items.map(() => settle(res.status, undefined, NaN));
    const first = settle(res.status, res.answer, res.retryAfter);
    // The rest of a batch kept as a whole, without noting the refused proof again.
    return items.map((_, i) => (i === 0 || first.result !== "stop" ? first : settleKept(res.status, res.retryAfter)));
  }

  /** A kept item, with the wait a 429 asked for when it gave one in seconds, for at most a day. */
  function settleKept(status: number, retryAfter: number): Settled {
    if (status !== 429 || !(Number.isFinite(retryAfter) && retryAfter > 0)) return { result: "stop" };
    return { result: "stop", wait: Math.min(retryAfter * 1000, MAX_INTAKE_WAIT_MS) };
  }

  // Outcomes are kept only for items a report(), review(), check() or reportReview() call is waiting on.
  const waiting = new Set<string>();
  const outcomes = new Map<string, Outcome>();
  // Answers for onAnswered, told in order once the flush or save that settled them is over.
  const answers: Answer[] = [];
  // Answers taken from `answers` whose onAnswered call has not returned or thrown yet.
  const telling = new Set<Answer>();
  function record(item: QueueItem, outcome: Outcome): void {
    if (waiting.has(item.localId)) outcomes.set(item.localId, outcome);
    // A new place's answer settles the items waiting for it (`NewPlaceRef`).
    if (isNewPlaceItem(item) && newPlaces) {
      // A new place sent without a readable id can't be followed, so its items are dropped too.
      const place = outcome.kind === "sent" ? newPlaceId(outcome.id) : undefined;
      newPlaces.set(item.ref!, place !== undefined && isPlaceId(place) ? { place, at: now() } : { dropped: true, at: now() });
      newPlacesChanged = true;
    }
    if (options.onAnswered) answers.push({ ...(item.ref !== undefined ? { ref: item.ref } : {}), type: item.body.type, outcome });
  }

  async function tellAnswers(): Promise<void> {
    const hook = options.onAnswered;
    if (!hook) return;
    for (let answer = answers.shift(); answer; answer = answers.shift()) {
      telling.add(answer);
      try {
        await hook(answer);
      } catch {
        // The app's own record keeping failing must not stop the queue.
      } finally {
        telling.delete(answer);
      }
    }
  }

  /**
   * Sends the due items, in queue order, in batches of up to maxBatchSize.
   * An item waiting for a new place's id joins a batch once the id is known,
   * which can be from an earlier batch of the same flush. The flush stops
   * after the first answer that keeps an item to try again. What is sent
   * about a place stays in order: an earlier item goes along with a later
   * one that is due, and a later one waits with an earlier one that is not.
   * What a contributor sent after a request to erase waits for a flush after
   * the one that sends the request, as the intake erases what it receives in
   * the same second.
   * `onlyErasureOf` sends that contributor's request to erase their photos and nothing else, so no other item is in its way.
   */
  async function flushNow(flushOptions: FlushOptions = {}, onlyErasureOf?: string): Promise<FlushResult> {
    try {
      return await oneFlush(() => flushQueue(flushOptions.ignoreBackoff === true, onlyErasureOf));
    } finally {
      await tellRefusals();
      await tellAnswers();
    }
  }

  /** The place an item is about, once that has an id. */
  function placeOf(item: QueueItem, known: ReadonlyMap<string, NewPlaceRecord>): string | undefined {
    if (item.waitsFor !== undefined) return known.get(item.waitsFor)?.place;
    const place = (item.body as { place?: unknown }).place;
    return typeof place === "string" ? place : undefined;
  }

  // How many uploads are under way for each contributor. A request to erase their photos waits for them.
  const uploads = new Map<string, number>();
  let erasureHeld = false;
  /** Runs an upload. A request to erase the contributor's photos that was held back for it goes once it is over. */
  async function uploading<T>(contributor: string, work: () => Promise<T>): Promise<T> {
    uploads.set(contributor, (uploads.get(contributor) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = uploads.get(contributor)! - 1;
      if (left > 0) uploads.set(contributor, left);
      else uploads.delete(contributor);
      if (erasureHeld && left === 0) {
        erasureHeld = false;
        void flushNow().catch(() => undefined);
      }
    }
  }

  /** The items a flush is sending or has settled, which a full queue does not drop. */
  const sending = new Set<string>();

  async function flushQueue(ignoreBackoff: boolean, onlyErasureOf?: string): Promise<FlushResult> {
    const t = now();
    // By key, as other calls replace the queue while a request is under way.
    const done = new Set<string>();
    const tried = new Set<string>();
    // The requests to erase this flush has met, as `<type> <contributor>`.
    const erasing = new Set<string>();
    let sent = 0;
    let dropped = 0;
    let stopped = false;
    try {
      for (;;) {
        // Outcomes are recorded in queue order within each round.
        const outcomes = new Map<string, Outcome>();
        const due = await serial(async () => {
          const queue = await readQueue();
          const known = await readNewPlaces();
          if (tried.size === 0 && done.size === 0) mendTimes(queue, t);
          const found: QueueItem[] = [];
          const dueAt = (item: QueueItem) => (ignoreBackoff ? (item.intakeWaitUntil ?? 0) : item.nextAttemptAt);
          // The last item due by its own time, for each place.
          const lastDue = new Map<string, number>();
          queue.forEach((item, i) => {
            const place = placeOf(item, known);
            if (place !== undefined && dueAt(item) <= t) lastDue.set(place, i);
          });
          // The places with an item that must wait: those after it wait too, or an older report would follow its correction.
          const held = new Set<string>();
          for (const [i, item] of queue.entries()) {
            const contributor = contributorOf(item);
            const takenBackBy = TAKEN_BACK_BY[item.body.type];
            if (item.body.type === "review_erasure" || item.body.type === "photo_erasure") erasing.add(`${item.body.type} ${contributor}`);
            if (done.has(item.localId) || tried.has(item.localId)) continue;
            const drop = (outcome: Outcome) => {
              outcomes.set(item.localId, outcome);
              done.add(item.localId);
              dropped += 1;
            };
            if (t - item.queuedAt > maxQueueAgeMs) {
              drop({ kind: "dropped", httpStatus: 0 });
              continue;
            }
            if (takenBackBy && contributor !== undefined && queue.some((later, j) => j > i && later.body.type === takenBackBy && contributorOf(later) === contributor)) {
              // Sent after the request to erase them, it would be a new review or vote.
              drop({ kind: "dropped", httpStatus: 0 });
              continue;
            }
            if (onlyErasureOf !== undefined && (item.body.type !== "photo_erasure" || contributor !== onlyErasureOf)) continue;
            if (takenBackBy && erasing.has(`${takenBackBy} ${contributor}`)) {
              const place = placeOf(item, known);
              if (place !== undefined) held.add(place);
              continue;
            }
            if (item.body.type === "photo_erasure" && contributor !== undefined && uploads.has(contributor)) {
              // A photo on its way would arrive after the request, and stay. The end of the upload sends it.
              erasureHeld = true;
              continue;
            }
            if (item.waitsFor !== undefined) {
              const target = known.get(item.waitsFor);
              if (target?.dropped) {
                drop({ kind: "dropped", httpStatus: 0, reason: "new_place_dropped" });
                continue;
              }
              // Still waiting for its new place: kept unsent, and never in the way of the items after it.
              if (!target?.place) continue;
              (item.body as { place: string }).place = target.place;
              delete item.waitsFor;
            }
            if (item.intakeWaitUntil !== undefined && item.intakeWaitUntil <= t) delete item.intakeWaitUntil;
            const place = placeOf(item, known);
            // One held back by the client's own backoff goes with a later one about its place, and before it.
            const goesAlong = item.intakeWaitUntil === undefined && place !== undefined && (lastDue.get(place) ?? -1) > i;
            if ((!goesAlong && dueAt(item) > t) || (place !== undefined && held.has(place))) {
              if (place !== undefined) held.add(place);
              continue;
            }
            if (stopped || found.length >= maxBatchSize) continue;
            found.push(item);
          }
          for (const item of found) sending.add(item.localId);
          return found;
        });
        const results = new Map<string, Settled>();
        (await sendDue(due)).forEach((one, i) => results.set(due[i]!.localId, one));
        for (const [key, one] of results) {
          tried.add(key);
          if (one.outcome) outcomes.set(key, one.outcome);
          if (one.result === "stop") {
            stopped = true;
            continue;
          }
          done.add(key);
          if (one.result === "sent") sent += 1;
          else dropped += 1;
        }
        await serial(async () => {
          const queue = await readQueue();
          for (const item of queue) {
            const outcome = outcomes.get(item.localId);
            if (outcome) record(item, outcome);
            const one = results.get(item.localId);
            if (one?.result !== "stop") continue;
            item.attempts += 1;
            if (one.wait === undefined) {
              item.nextAttemptAt = t + backoffDelay(item.attempts, random);
            } else {
              item.nextAttemptAt = now() + one.wait;
              item.intakeWaitUntil = item.nextAttemptAt;
            }
          }
          // Later ones about a kept one's place wait with it. One due sooner would take it along, and one that always fails would then stop every flush.
          const known = await readNewPlaces();
          const isKept = (item: QueueItem) => results.get(item.localId)?.result === "stop";
          queue.forEach((item, i) => {
            const place = isKept(item) ? placeOf(item, known) : undefined;
            if (place === undefined) return;
            for (const later of queue.slice(i + 1)) {
              if (!isKept(later) && placeOf(later, known) === place) later.nextAttemptAt = Math.max(later.nextAttemptAt, item.nextAttemptAt);
            }
          });
          for (const key of results.keys()) if (!done.has(key)) sending.delete(key);
          // Settled items leave the queue now, so a call made before the flush ends neither counts nor saves them.
          cachedQueue = queue.filter((item) => !done.has(item.localId));
        });
        if (results.size === 0) break;
      }
      return await serial(() => saveFlushed(done, sent, dropped));
    } finally {
      sending.clear();
    }
  }

  /** Saves the queue without what a flush settled. */
  async function saveFlushed(done: ReadonlySet<string>, sent: number, dropped: number): Promise<FlushResult> {
    const kept = (await readQueue()).filter((item) => !done.has(item.localId));
    try {
      await writeNewPlaces();
      await writeQueue(kept);
    } catch (error) {
      // Nothing settled: the failed save is the answer.
      if (done.size === 0) throw error;
      // Items were sent or dropped, so their outcomes stand. The stored queue still holds them, and a later save
      // (or a resend under the same idempotency key, after a restart) puts it right.
      cachedQueue = kept;
    }
    return { sent, dropped, remaining: kept.length };
  }

  /** Sends items together, or one at a time up to the first that is kept. */
  async function sendDue(due: readonly QueueItem[]): Promise<Settled[]> {
    if (due.length > 1 && batchRoute) {
      const batch = await sendBatch(due);
      if (batch !== "fallback" && batch !== "singly") return batch;
      // Without a batch route, from now on. After a refused batch, only for this round.
      if (batch === "fallback") batchRoute = false;
    }
    const results: Settled[] = [];
    for (const item of due) {
      const one = await sendOne(item);
      results.push(one);
      if (one.result === "stop") break;
    }
    return results;
  }

  /**
   * Mends times saved under a wrong clock. A queuedAt ahead of now came from a clock that was ahead, as did the
   * item's next try, so it is due now. No other wait runs past the longest backoff, or a day for the intake's.
   */
  function mendTimes(queue: readonly QueueItem[], t: number): void {
    for (const item of queue) {
      if (item.queuedAt > t) {
        item.queuedAt = t;
        item.nextAttemptAt = Math.min(item.nextAttemptAt, t);
        if (item.intakeWaitUntil !== undefined) item.intakeWaitUntil = Math.min(item.intakeWaitUntil, t);
      }
      const longest = t + (item.intakeWaitUntil !== undefined ? MAX_INTAKE_WAIT_MS : MAX_DELAY_MS);
      if (item.nextAttemptAt > longest) item.nextAttemptAt = longest;
      if (item.intakeWaitUntil !== undefined && item.intakeWaitUntil > t + MAX_INTAKE_WAIT_MS) item.intakeWaitUntil = t + MAX_INTAKE_WAIT_MS;
    }
  }

  type Call = { input: Record<string, unknown> & { consent: boolean }; ref?: string | undefined };

  /** Checks consent and the ref before anything is queued. */
  function checkCall({ input, ref }: Call): void {
    if (input.consent !== true) throw new ConsentRequiredError();
    if (ref !== undefined && (typeof ref !== "string" || ref.length < 1 || ref.length > MAX_REF_LENGTH)) {
      throw new FeedbackValidationError([`ref must be a string of 1 to ${MAX_REF_LENGTH} characters`]);
    }
  }

  /** Validates one call into a queue item, without saving it. Runs inside `serial`, with the queue already read. */
  async function prepareItem(queue: readonly QueueItem[], { input, ref }: Call, type: FeedbackSubmission["type"], deviceId: string): Promise<QueueItem> {
    // A place still waiting for its id: follow its new place, or wait for it in the queue.
    let waitsFor: string | undefined;
    const target = input.place;
    if (target !== null && typeof target === "object") {
      const newPlace = (target as Partial<NewPlaceRef>).newPlace;
      if (typeof newPlace !== "string" || newPlace.length < 1 || newPlace.length > MAX_REF_LENGTH) {
        throw new FeedbackValidationError([`place.newPlace must be the ref of a new_place report, 1 to ${MAX_REF_LENGTH} characters`]);
      }
      const known = (await readNewPlaces()).get(newPlace);
      if (known?.dropped) throw new FeedbackValidationError([`the new place ${newPlace} was dropped, so nothing can be sent about it`]);
      if (known?.place) input = { ...input, place: known.place };
      else if (queue.some((q) => q.ref === newPlace && isNewPlaceItem(q))) {
        waitsFor = newPlace;
        input = { ...input, place: PENDING_PLACE };
      } else throw new FeedbackValidationError([`no new_place report with the ref ${newPlace} is queued or was sent`]);
    }
    const body = { ...input, type, device: deviceId, app_version: appVersion, consent: true };
    const checked = validateSubmission(body, new Date(now()));
    if (!checked.ok) throw new FeedbackValidationError(checked.errors);
    return {
      localId: newKey(),
      ...(ref !== undefined ? { ref } : {}),
      body: checked.value as FeedbackSubmission,
      queuedAt: now(),
      attempts: 0,
      nextAttemptAt: 0,
      ...(waitsFor !== undefined ? { waitsFor } : {}),
    };
  }

  /**
   * Validates every call, then queues them all with one write, and sends
   * them in one flush. Nothing is queued when any call is refused. Resolves
   * with each call's result, in order. With `wait: false`, each is `queued`
   * as soon as it is saved, and the flush runs without being waited for.
   * `alongside` runs once the calls are validated and before they are saved,
   * with nothing else reading or saving meanwhile.
   */
  async function submitAll(calls: readonly Call[], type: FeedbackSubmission["type"], wait: boolean, alongside?: () => Promise<void>): Promise<SubmitResult[]> {
    for (const call of calls) checkCall(call);
    if (calls.length === 0) return [];
    const ids = await serial(async () => {
      const queue = [...(await readQueue())];
      await readNewPlaces();
      const deviceId = await device();
      const items: QueueItem[] = [];
      for (const call of calls) items.push(await prepareItem(queue, call, type, deviceId));
      await alongside?.();
      queue.push(...items);
      // Past the limit the oldest item goes, but never an erasure: when only erasures are left, they all stay.
      // Items being sent are not counted, as they are on their way out.
      const pushedOut: QueueItem[] = [];
      while (queue.reduce((n, item) => n + (sending.has(item.localId) ? 0 : 1), 0) > maxQueueLength) {
        const oldest = queue.findIndex((item) => !ERASURES.has(item.body.type) && !sending.has(item.localId));
        if (oldest < 0) break;
        pushedOut.push(...queue.splice(oldest, 1));
      }
      if (newPlacesChanged) await writeNewPlaces();
      await writeQueue(queue);
      if (wait) for (const item of items) waiting.add(item.localId);
      // Only once the save has gone through, as a failed one leaves these items in the queue.
      for (const item of pushedOut) record(item, { kind: "dropped", httpStatus: 0 });
      // The items are saved, so a failure here is left to the next flush, which saves this again.
      if (pushedOut.length > 0) await writeNewPlaces().catch(() => undefined);
      return items.map((item) => item.localId);
    });
    if (!wait) {
      // The answer reaches onAnswered. A failed flush is tried again by the next call or flush().
      void flushNow().catch(() => undefined);
      return ids.map(() => ({ status: "queued" }) as const);
    }
    // The items are saved, so a failed flush leaves them queued: an error here would have the app send them twice.
    await flushNow().catch(() => undefined);
    for (const id of ids) waiting.delete(id);
    return ids.map((localId) => {
      const outcome = outcomes.get(localId);
      outcomes.delete(localId);
      if (!outcome) return { status: "queued" } as const;
      if (outcome.kind === "sent") {
        const { kind: _kind, ...sent } = outcome;
        return { status: "sent", ...sent } as const;
      }
      return { status: "rejected", httpStatus: outcome.httpStatus } as const;
    });
  }

  async function submit(
    { ref, ...input }: { consent: boolean; ref?: string | undefined } & Record<string, unknown>,
    type: FeedbackSubmission["type"],
    submitOptions?: SubmitOptions,
    alongside?: () => Promise<void>,
  ): Promise<SubmitResult> {
    const [result] = await submitAll([{ input, ref }], type, submitOptions?.wait !== false, alongside);
    return result!;
  }

  /** Sends an owner submission straight away and returns the intake's answer. */
  async function sendOwner(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (body.terms_accepted !== true) throw new OwnerTermsRequiredError();
    return sendNow(body);
  }

  /** Validates and sends one item at once, never queued, and gives the intake's answer or throws `OwnerRequestError`. */
  async function sendNow(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const full = { ...body, device: await serial(device), app_version: appVersion };
    const checked = validateSubmission(full);
    if (!checked.ok) throw new FeedbackValidationError(checked.errors);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-app-key": appKey },
        body: JSON.stringify(checked.value),
      });
    } catch {
      throw new OwnerRequestError(0);
    }
    let answer: Record<string, unknown> = {};
    try {
      const parsed: unknown = await res.json();
      if (parsed && typeof parsed === "object") answer = parsed as Record<string, unknown>;
    } catch {
      // Leave the answer empty.
    }
    if (res.status < 200 || res.status >= 300) {
      const details = Array.isArray(answer.details) ? answer.details.map(String) : [];
      throw new OwnerRequestError(res.status, details);
    }
    return answer;
  }

  /**
   * A photo's files without Exif and XMP (camera, time, GPS position) or any
   * other metadata, whatever the app did. Adds to `problems` why they can't be
   * sent. What is left of a damaged file can still say where it was taken, and
   * a photo service refuses it.
   */
  function cleanPhotoFiles(input: Pick<PhotoInput, "full" | "thumb">, problems: string[]): { full: Uint8Array; thumb: Uint8Array } {
    const clean = (name: "full" | "thumb") => {
      const given = input[name];
      const file = stripJpegMetadata(given instanceof Uint8Array ? given : new Uint8Array(given));
      if (!isJpeg(file)) problems.push(`${name} is not a JPEG`);
      else if (jpegMetadata(file).length > 0) problems.push(`${name} is damaged: decode it and encode it again`);
      return file;
    };
    const files = { full: clean("full"), thumb: clean("thumb") };
    if (files.full.length > MAX_PHOTO_BYTES) problems.push(`full is over ${MAX_PHOTO_BYTES} bytes`);
    if (files.thumb.length > MAX_THUMB_BYTES) problems.push(`thumb is over ${MAX_THUMB_BYTES} bytes`);
    return files;
  }

  /** Sends a photo's meta in a header and both files, full then thumb, as the body. */
  async function photoAnswer(input: Omit<PhotoInput, "place" | "key"> & { place: string }): Promise<PhotoResult> {
    if (input.consent !== true) throw new ConsentRequiredError();
    const problems: string[] = [];
    // The meta describes the bytes sent.
    const { full, thumb } = cleanPhotoFiles(input, problems);
    const focus = photoFocusOf(input.focus, problems);
    const caption = input.caption === undefined ? "" : tidyCaption(input.caption);
    if (problems.length > 0) throw new FeedbackValidationError(problems);
    const meta = {
      type: "photo",
      place: input.place,
      contributor: input.contributor,
      device: await serial(device),
      app_version: appVersion,
      consent: true,
      photo: {
        full_sha256: sha256HexBytes(full),
        full_bytes: full.length,
        thumb_sha256: sha256HexBytes(thumb),
        thumb_bytes: thumb.length,
        ...(focus ? { focus } : {}),
        ...(caption ? { caption } : {}),
        ...(input.taken !== undefined ? { taken: input.taken } : {}),
      },
    };
    const checked = validateSubmission(meta, new Date(now()));
    if (!checked.ok) throw new FeedbackValidationError(checked.errors);
    const text = JSON.stringify(checked.value);
    let attestation: Record<string, string> = {};
    if (options.attest) {
      try {
        const attest = options.attest;
        attestation = await withTimeout(() => Promise.resolve(attest({ body: text, bodySha256: sha256Hex(text) })));
      } catch {
        return { status: "offline" };
      }
    }
    const body = new Uint8Array(full.length + thumb.length);
    body.set(full);
    body.set(thumb, full.length);
    let status: number;
    let answer: { id?: unknown; error?: unknown; minimum?: unknown } = {};
    try {
      const init = {
        method: "POST",
        headers: {
          ...attestation,
          "content-type": "application/octet-stream",
          "x-app-key": appKey,
          "x-photo-meta": base64Url(new TextEncoder().encode(text)),
          // The same photo of the same place from this install has the same key, so a resend after a lost answer is not stored again.
          [IDEMPOTENCY_HEADER]: sha256Hex(`photo:${input.place}:${input.contributor}:${meta.device}:${meta.photo.full_sha256}:${meta.photo.thumb_sha256}`),
        },
        body,
      };
      status = await withTimeout(async (signal) => {
        const res = await doFetchPhoto(photoUrl, signal ? { ...init, signal } : init);
        try {
          answer = ((await res.json()) ?? {}) as typeof answer;
        } catch {
          // Leave the answer empty.
        }
        return res.status;
      }, LONGEST_UPLOAD_MS);
    } catch {
      return { status: "offline" };
    }
    if (status >= 200 && status < 300) return { status: "sent", id: typeof answer.id === "string" ? answer.id : "" };
    if (status === 403 && answer.error === "app_update_required") {
      return { status: "update_required", ...(typeof answer.minimum === "string" ? { minimum: answer.minimum } : {}) };
    }
    const refused = attestationErrorIn(status, answer);
    if (refused) refusals.push({ error: refused, answer });
    return { status: "rejected", httpStatus: status, ...(typeof answer.error === "string" ? { error: answer.error } : {}) };
  }

  /** How many times `erasePhotos` was called for each contributor, to tell whether it was while a photo was on its way. */
  const erasures = new Map<string, number>();
  const erasuresOf = (contributor: string) => erasures.get(contributor) ?? 0;
  /** Whether a request to erase the contributor's photos is still queued. A photo sent before it would go with the others. */
  const isErasureQueued = (contributor: string) =>
    serial(async () => (await readQueue()).some((item) => item.body.type === "photo_erasure" && contributorOf(item) === contributor));

  async function uploadPhoto(input: Omit<PhotoInput, "place" | "key"> & { place: string }, erasuresBefore: number): Promise<PhotoResult> {
    // First, as an app sends one answered `offline` again, and that one would follow the request.
    if (erasuresOf(input.contributor) !== erasuresBefore) return ERASED;
    if (await isErasureQueued(input.contributor)) {
      await flushNow({ ignoreBackoff: true }, input.contributor).catch(() => undefined);
      if (await isErasureQueued(input.contributor)) return { status: "offline" };
    }
    if (erasuresOf(input.contributor) !== erasuresBefore) return ERASED;
    const result = await uploading(input.contributor, () => photoAnswer(input));
    await tellRefusals();
    return result;
  }

  /** Where the new place `ref` names stands (the feedback client's `newPlace`). */
  function newPlace(ref: string): Promise<NewPlaceStatus> {
    return serial(async () => {
      const known = (await readNewPlaces()).get(ref);
      if (known?.dropped) return { status: "dropped" } as const;
      if (known?.place) return { status: "sent", place: known.place } as const;
      return (await readQueue()).some((q) => q.ref === ref && isNewPlaceItem(q)) ? ({ status: "waiting" } as const) : ({ status: "unknown" } as const);
    });
  }

  function queueSummary(): Promise<QueueSummary> {
    return serial(async () => {
      const queue = await readQueue();
      const t = now();
      const types = new Set<string>();
      const summary: QueueSummary = {
        items: queue.length,
        tried: 0,
        oldestQueuedAt: null,
        mostAttempts: 0,
        types: [],
        nextAttemptAt: null,
        intakeWaitUntil: null,
        waitingForNewPlace: 0,
      };
      for (const item of queue) {
        types.add(item.body.type);
        if (item.attempts > 0) summary.tried += 1;
        summary.mostAttempts = Math.max(summary.mostAttempts, item.attempts);
        summary.oldestQueuedAt = Math.min(summary.oldestQueuedAt ?? item.queuedAt, item.queuedAt);
        if (item.waitsFor !== undefined) {
          summary.waitingForNewPlace += 1;
          continue;
        }
        if (item.nextAttemptAt > t) summary.nextAttemptAt = Math.min(summary.nextAttemptAt ?? item.nextAttemptAt, item.nextAttemptAt);
        if (item.intakeWaitUntil !== undefined && item.intakeWaitUntil > t) {
          summary.intakeWaitUntil = Math.max(summary.intakeWaitUntil ?? item.intakeWaitUntil, item.intakeWaitUntil);
        }
      }
      summary.types = [...types].sort();
      return summary;
    });
  }

  // The refs of the queued items in queue order, then of the settled items whose
  // answer onAnswered has not finished with yet, in the order they are told. No ref twice.
  const refsIn = (queue: readonly QueueItem[]) => {
    const refs = new Set<string>();
    for (const item of queue) if (item.ref !== undefined) refs.add(item.ref);
    for (const answer of [...telling, ...answers]) if (answer.ref !== undefined) refs.add(answer.ref);
    return [...refs];
  };
  const queuedRefs = (): Promise<QueuedRefs> => serial(async () => ({ refs: refsIn(await readQueue()) }));
  const photoQueuedRefs = (): Promise<PhotoQueuedRefs> =>
    serial(async () => ({ refs: refsIn(await readQueue()), waitingPhotoKeys: (await readWaitingPhotos()).map((w) => w.key) }));

  /** A photo kept until its new place has an id: the app keeps the files under `key`. */
  interface WaitingPhoto {
    key: string;
    newPlace: string;
    contributor: string;
    queuedAt: number;
    focus?: PhotoFocus;
    caption?: string;
    taken?: string;
  }
  /** Photos settled but still in the stored list, as the entry's text: a key alone can name another photo by now. */
  const settledEntries = new Set<string>();
  /** The photos still waiting. A list storage can't read rejects, so nothing is saved over it. */
  async function readWaitingPhotos(): Promise<WaitingPhoto[]> {
    const stored = (await storage.getItem(waitingPhotosKey)) ?? "[]";
    try {
      const parsed: unknown = JSON.parse(stored);
      return Array.isArray(parsed) ? (parsed as WaitingPhoto[]).filter((w) => !settledEntries.has(JSON.stringify(w))) : [];
    } catch {
      return [];
    }
  }
  async function writeWaitingPhotos(list: WaitingPhoto[]): Promise<void> {
    if (list.length === 0) await storage.removeItem(waitingPhotosKey);
    else await storage.setItem(waitingPhotosKey, JSON.stringify(list));
    settledEntries.clear();
  }
  async function isWaiting(photo: WaitingPhoto): Promise<boolean> {
    const entry = JSON.stringify(photo);
    return (await readWaitingPhotos()).some((w) => JSON.stringify(w) === entry);
  }

  async function settlePhoto(settled: PhotoSettled): Promise<void> {
    try {
      await options.onPhotoSettled?.(settled);
    } catch {
      // The app's own clean-up failing must not stop the others.
    }
  }

  /** Uploads a photo, or keeps it until its new place has an id. */
  async function sendPhoto(input: PhotoInput): Promise<PhotoResult> {
    if (input.consent !== true) throw new ConsentRequiredError();
    const { place, key, ...rest } = input;
    const erasuresBefore = erasuresOf(input.contributor);
    if (typeof place === "string") return uploadPhoto({ ...rest, place }, erasuresBefore);
    const ref = (place as Partial<NewPlaceRef> | null)?.newPlace;
    const problems: string[] = [];
    if (typeof ref !== "string" || ref.length < 1 || ref.length > MAX_REF_LENGTH) problems.push(`place.newPlace must be the ref of a new_place report, 1 to ${MAX_REF_LENGTH} characters`);
    if (typeof key !== "string" || key.length < 1 || key.length > 200) problems.push("key must be the app's own key for the files, 1 to 200 characters, for a new place");
    if (typeof input.contributor !== "string" || input.contributor.length === 0) problems.push("contributor is required for photos");
    else if (!isContributor(input.contributor)) problems.push("contributor must be 16 to 128 characters of letters, digits, _ and -");
    const focus = photoFocusOf(input.focus, problems);
    const caption = input.caption === undefined ? "" : tidyCaption(input.caption);
    const captionProblem = caption ? photoCaptionProblem(caption) : null;
    if (captionProblem) problems.push(`caption ${captionProblem}`);
    const takenProblem = input.taken === undefined ? null : photoTakenProblem(input.taken, new Date(now()));
    if (takenProblem) problems.push(`taken ${takenProblem}`);
    if (problems.length > 0) throw new FeedbackValidationError(problems);
    if (!options.resolveNewPlace || !options.loadPhoto) {
      throw new Error("Photos of a new place need the photo client's resolveNewPlace and loadPhoto options");
    }
    const status = await options.resolveNewPlace(ref!);
    if (status.status === "sent") return uploadPhoto({ ...rest, place: status.place }, erasuresBefore);
    if (status.status === "dropped") throw new FeedbackValidationError([`the new place ${ref} was dropped, so its photo can't be sent`]);
    if (status.status === "unknown") throw new FeedbackValidationError([`no new_place report with the ref ${ref} is queued or was sent`]);
    // Said now, while the app still has the picture, not once the place has its id.
    cleanPhotoFiles(input, problems);
    if (problems.length > 0) throw new FeedbackValidationError(problems);
    return serial(async () => {
      if (erasuresOf(input.contributor) !== erasuresBefore) return ERASED;
      const list = await readWaitingPhotos();
      if (!list.some((w) => w.key === key)) list.push({
          key: key!,
          newPlace: ref!,
          contributor: input.contributor,
          queuedAt: now(),
          ...(focus ? { focus } : {}),
          ...(caption ? { caption } : {}),
          ...(input.taken !== undefined ? { taken: input.taken } : {}),
        });
      await writeWaitingPhotos(list);
      return { status: "waiting" };
    });
  }

  /**
   * Uploads the waiting photos whose new place now has an id, in the order
   * they were taken, and drops those whose new place was dropped, whose files
   * are gone or that waited too long. A photo that can't go now (offline,
   * a passing refusal) stays for the next flush without holding up the rest.
   */
  let photoFlush: Promise<void> | undefined;
  /** One run of `uploadWaitingPhotos` at a time: a flush during a run waits for it, so each photo is settled once. */
  function flushWaitingPhotos(): Promise<void> {
    photoFlush ??= uploadWaitingPhotos().finally(() => {
      photoFlush = undefined;
    });
    const run = photoFlush;
    return (async () => {
      try {
        await run;
      } finally {
        // Told once the run is over, so a hook may flush again.
        await tellRefusals();
        await tellSettledPhotos();
      }
    })();
  }
  const settledPhotos: PhotoSettled[] = [];
  async function tellSettledPhotos(): Promise<void> {
    for (let settled = settledPhotos.shift(); settled; settled = settledPhotos.shift()) await settlePhoto(settled);
  }

  /** Takes the contributor's waiting photos off the list, so none is sent after the request to erase them. Runs inside `serial`. */
  async function eraseWaitingPhotos(contributor: string): Promise<void> {
    erasures.set(contributor, erasuresOf(contributor) + 1);
    const list = await readWaitingPhotos();
    const erased = list.filter((w) => w.contributor === contributor);
    if (erased.length === 0) return;
    await writeWaitingPhotos(list.filter((w) => w.contributor !== contributor));
    for (const w of erased) settledPhotos.push({ key: w.key, newPlace: w.newPlace, outcome: { status: "dropped", reason: "erased" } });
  }

  async function uploadWaitingPhotos(): Promise<void> {
    const list = await serial(readWaitingPhotos);
    if (list.length === 0 && settledEntries.size === 0) return;
    try {
      for (const w of list) {
        const settleOnce = (outcome: PhotoSettled["outcome"]) =>
          serial(async () => {
            // One erased meanwhile has been told as such.
            if (!(await isWaiting(w))) return;
            settledPhotos.push({ key: w.key, newPlace: w.newPlace, outcome });
            settledEntries.add(JSON.stringify(w));
          });
        const drop = (reason: "new_place_dropped" | "photo_missing" | "rejected" | "expired", extra: { httpStatus?: number; error?: string } = {}) =>
          settleOnce({ status: "dropped", reason, ...extra });
        if (now() - w.queuedAt > maxQueueAgeMs) {
          await drop("expired");
          continue;
        }
        let status: NewPlaceStatus = { status: "waiting" };
        try {
          if (options.resolveNewPlace) status = await options.resolveNewPlace(w.newPlace);
        } catch {
          continue; // the app could not look the place up now; try again next flush
        }
        if (status.status === "dropped" || status.status === "unknown") {
          await drop("new_place_dropped");
          continue;
        }
        if (status.status !== "sent" || (await isErasureQueued(w.contributor))) continue;
        let files: Awaited<ReturnType<NonNullable<PhotoClientOptions["loadPhoto"]>>> = null;
        try {
          files = options.loadPhoto ? await options.loadPhoto(w.key) : null;
        } catch {
          continue; // the app could not read its files now; try again next flush
        }
        if (!files) {
          await drop("photo_missing");
          continue;
        }
        const { full, thumb } = files;
        const { place } = status;
        let result: PhotoResult | undefined;
        try {
          result = await uploading(w.contributor, async () => {
            // Asked once the upload counts as under way, so a request to erase it either takes it off first or follows it.
            if (!(await serial(() => isWaiting(w)))) return undefined;
            return photoAnswer({ place, contributor: w.contributor, consent: true, full, thumb,
              ...(w.focus ? { focus: w.focus } : {}),
              ...(w.caption ? { caption: w.caption } : {}),
              ...(w.taken !== undefined ? { taken: w.taken } : {}),
            });
          });
        } catch (error) {
          // Anything else, such as full storage, says nothing about the files.
          if (!(error instanceof FeedbackValidationError)) throw error;
          await drop("rejected", { httpStatus: 0, error: "invalid_files" });
          continue;
        }
        if (result?.status === "sent") {
          await settleOnce({ status: "sent", id: result.id, place });
        } else if (
          result?.status === "rejected" &&
          // A page that is not the service's own, such as a firewall's, has no error code and says nothing about the photo.
          result.error !== undefined &&
          !(result.httpStatus === 429 || result.httpStatus >= 500 || result.httpStatus === 408 || result.error.startsWith("attestation"))
        ) {
          await drop("rejected", { httpStatus: result.httpStatus, error: result.error });
        }
        // offline, rate limited, busy, a refused assertion or an app too old for photos: it stays for the next flush
      }
    } finally {
      // What is settled comes off the list even when a later photo throws, so the app is told of each once.
      if (settledEntries.size > 0) await serial(async () => writeWaitingPhotos(await readWaitingPhotos()));
    }
  }

  // The current pass, and a request for a new one already under way.
  let currentPass: { pass: string; expires: string } | undefined;
  let passRequest: Promise<PhotoPassResult> | undefined;

  async function requestPass(): Promise<PhotoPassResult> {
    const body = JSON.stringify({
      type: "photo_pass",
      device: await serial(device),
      app_version: appVersion,
      time: new Date(now()).toISOString(),
    });
    let attestation: Record<string, string> = {};
    if (options.attest) {
      try {
        const attest = options.attest;
        attestation = await withTimeout(() => Promise.resolve(attest({ body, bodySha256: sha256Hex(body) })));
      } catch {
        return { status: "offline" };
      }
    }
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await doFetch(passUrl, { method: "POST", headers: { ...attestation, "content-type": "application/json", "x-app-key": appKey }, body });
    } catch {
      return { status: "offline" };
    }
    let answer: { pass?: unknown; expires?: unknown; error?: unknown } = {};
    try {
      answer = ((await res.json()) ?? {}) as typeof answer;
    } catch {
      // Leave the answer empty.
    }
    if (res.status === 200 && typeof answer.pass === "string" && typeof answer.expires === "string") {
      currentPass = { pass: answer.pass, expires: answer.expires };
      return { status: "ok", ...currentPass };
    }
    const refused = attestationErrorIn(res.status, answer);
    if (refused) refusals.push({ error: refused, answer });
    return { status: "rejected", httpStatus: res.status, ...(typeof answer.error === "string" ? { error: answer.error } : {}) };
  }

  function photoPass(passOptions: { renew?: boolean } = {}): Promise<PhotoPassResult> {
    if (passOptions.renew) currentPass = undefined;
    if (currentPass && Date.parse(currentPass.expires) - now() > PASS_REFRESH_MS) return Promise.resolve({ status: "ok", ...currentPass });
    passRequest ??= requestPass().finally(() => {
      passRequest = undefined;
    });
    const request = passRequest;
    return (async () => {
      const result = await request;
      await tellRefusals();
      return result;
    })();
  }

  /** Each id's progress at `path`, asked for in calls of up to MAX_PROGRESS_IDS ids that `isId` accepts. */
  async function progressAt(path: string, isId: (id: string) => boolean, ids: readonly string[]): Promise<Progress[]> {
    const progressUrl = `${options.endpoint.replace(/\/+$/, "")}${path}`;
    const asked = [...new Set(ids.filter(isId))];
    const found = new Map<string, unknown>();
    for (let start = 0; start < asked.length; start += MAX_PROGRESS_IDS) {
      const part = asked.slice(start, start + MAX_PROGRESS_IDS);
      let res: Awaited<ReturnType<FetchLike>>;
      try {
        // A GET carries no body.
        res = await doFetch(`${progressUrl}?ids=${part.join(",")}`, { method: "GET", headers: { accept: "application/json" } } as unknown as Parameters<FetchLike>[1]);
      } catch {
        throw new ProgressRequestError(0);
      }
      if (res.status < 200 || res.status >= 300) throw new ProgressRequestError(res.status);
      let answer: unknown;
      try {
        answer = await res.json();
      } catch {
        answer = undefined;
      }
      const items = (answer as { items?: unknown } | undefined)?.items;
      if (!Array.isArray(items)) throw new ProgressRequestError(res.status);
      for (const item of items) {
        const id = (item as { id?: unknown } | null)?.id;
        if (typeof id === "string" && part.includes(id)) found.set(id, item);
      }
    }
    return ids.map((id) => readProgress(id, found.get(id)));
  }
  const progress = (ids: readonly string[]) => progressAt("/v1/feedback/progress", isFeedbackId, ids);
  const photoProgress = (ids: readonly string[]) => progressAt("/v1/photos/progress", isPhotoId, ids);

  const claimResponse = (answer: Record<string, unknown>): OwnerClaimResponse => ({
    id: String(answer.id ?? ""),
    code: String(answer.code ?? ""),
    token: String(answer.token ?? ""),
  });

  return {
    ownerClaim: async (input) =>
      claimResponse(
        await sendOwner({
          type: "owner_claim",
          place: input.place,
          terms_accepted: input.termsAccepted,
          owner: input.owner,
          claim: { proof_url: input.proofUrl },
        }),
      ),
    ownerListing: async (input) =>
      claimResponse(
        await sendOwner({
          type: "owner_listing",
          place: null,
          location: input.location,
          terms_accepted: input.termsAccepted,
          owner: input.owner,
          claim: { proof_url: input.proofUrl },
          listing: input.listing,
        }),
      ),
    ownerUpdate: async (token, input) => {
      const answer = await sendOwner({
        type: "owner_update",
        place: input.place,
        terms_accepted: input.termsAccepted,
        token,
        update: input.update,
      });
      return { id: String(answer.id ?? "") };
    },
    report: (input, submitOptions) => submit({ ...input }, "report", submitOptions),
    reportFacts: async ({ place, facts, contributor, consent, ref, first_hand, source }, submitOptions) => {
      if (ref !== undefined && (ref.length < 1 || ref.length > 90)) throw new RangeError("ref must be 1 to 90 characters");
      const set = (Object.entries(facts) as [FactName, FactValue | undefined][]).filter(([, value]) => value !== undefined);
      const calls: Call[] = set.map(([fact, value]) => ({
        input: {
          place,
          report: { kind: "fact", fact, value, ...(first_hand !== undefined ? { first_hand } : {}), ...(source !== undefined ? { source } : {}) },
          ...(contributor !== undefined ? { contributor } : {}),
          consent,
        },
        ...(ref !== undefined ? { ref: `${ref}:${fact}` } : {}),
      }));
      const results = await submitAll(calls, "report", submitOptions?.wait !== false);
      return set.map(([fact], i) => ({ fact, result: results[i]! }));
    },
    review: ({ contributorProof, ...input }, submitOptions) =>
      submit({ ...input, ...(contributorProof !== undefined ? { contributor_proof: contributorProof } : {}) }, "review", submitOptions),
    check: (input, submitOptions) => submit({ ...input }, "check", submitOptions),
    reportReview: ({ place, review, reason, contributor, consent, ref }) =>
      submit(
        { place, review_report: { review, reason }, ...(contributor !== undefined ? { contributor } : {}), consent, ref },
        "review_report",
      ),
    withdraw: ({ place, contributor, consent, ref }) =>
      submit({ place, ...(contributor !== undefined ? { contributor } : {}), consent, ref }, "withdraw"),
    photo: sendPhoto,
    photoPass,
    reportPhoto: ({ place, photo, reason, contributor, consent, ref }) =>
      submit(
        { place, photo_report: { photo, reason }, ...(contributor !== undefined ? { contributor } : {}), consent, ref },
        "photo_report",
      ),
    setHeroPhoto: async (token, { place, photo, commons, none, consent }) => {
      if (consent !== true) throw new ConsentRequiredError();
      const photo_hero = { ...(photo !== undefined ? { photo } : {}), ...(commons !== undefined ? { commons } : {}), ...(none !== undefined ? { none } : {}) };
      const answer = await sendNow({ type: "photo_hero", place, token, photo_hero, consent });
      return { id: String(answer.id ?? "") };
    },
    votePhoto: ({ place, photo, commons, vote, helpful, contributor, consent, ref }) =>
      submit(
        {
          place,
          photo_vote: { ...(photo !== undefined ? { photo } : {}), ...(commons !== undefined ? { commons } : {}), ...(vote !== undefined ? { vote } : {}), ...(helpful !== undefined ? { helpful } : {}) },
          contributor,
          consent,
          ref,
        },
        "photo_vote",
      ),
    removePhoto: ({ place, photo, contributor, contributorProof, consent, ref }) =>
      submit({ place, photo_removal: { photo }, contributor, ...(contributorProof !== undefined ? { contributor_proof: contributorProof } : {}), consent, ref }, "photo_removal"),
    eraseReviews: ({ contributor, contributorProof, consent, ref }) =>
      submit({ place: null, contributor, ...(contributorProof !== undefined ? { contributor_proof: contributorProof } : {}), consent, ref }, "review_erasure"),
    erasePhotos: async ({ contributor, contributorProof, consent, ref }) => {
      try {
        return await submit(
          { place: null, contributor, ...(contributorProof !== undefined ? { contributor_proof: contributorProof } : {}), consent, ref },
          "photo_erasure",
          undefined,
          () => eraseWaitingPhotos(contributor),
        );
      } finally {
        // Also when the request could not be saved, as the photos are off the list by then.
        await tellSettledPhotos();
      }
    },
    flush: async (flushOptions) => {
      const result = await flushNow(flushOptions);
      await flushWaitingPhotos();
      return result;
    },
    pending: () => serial(async () => (await readQueue()).length),
    queueSummary,
    queuedRefs,
    photoQueuedRefs,
    newPlace,
    progress,
    photoProgress,
  };
}

/**
 * Whether `endpoint` is an intake address the client may send to: https to an
 * ASCII host name (an international name in its xn-- form), with no user name,
 * password, query or fragment, and a port from 1 to 65535 if any. A host whose
 * last label is a number (decimal, or hex such as 0x7f) is an IP address to
 * `fetch`, as the URL standard reads it, and is refused. Plain http is allowed
 * only on this machine (localhost, 127.0.0.1 or [::1]), for an intake run
 * locally. Plain string checks, not URL, so it reads the same on every engine.
 */
function isIntakeEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== "string" || endpoint.length > 2048) return false;
  const https =
    /^https:\/\/((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?::(\d{1,5}))?(?:\/[^\s?#@\\\u0000-\u001f\u007f]*)?$/i.exec(endpoint);
  const local = https ? null : /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(?:\/[^\s?#@\\\u0000-\u001f\u007f]*)?$/i.exec(endpoint);
  if (https) {
    const last = https[1]!.slice(https[1]!.lastIndexOf(".") + 1);
    if (/^(?:\d+|0x[0-9a-f]*)$/i.test(last)) return false;
  }
  const port = (https ? https[2] : local?.[1]) ?? undefined;
  if (!https && !local) return false;
  return port === undefined || (Number(port) >= 1 && Number(port) <= 65535);
}

/** A client for Open Camping DB's feedback intake: reports, reviews, checks and owner requests. */
export function createFeedbackClient(options: FeedbackClientOptions): FeedbackClient {
  const { photo: _photo, photoPass: _pass, reportPhoto: _report, votePhoto: _vote, setHeroPhoto: _hero, removePhoto: _remove, erasePhotos: _erase, photoQueuedRefs: _refs, ...feedback } = createClient(options as PhotoClientOptions);
  return feedback;
}

/**
 * A client for an app's own photo service. Its storage keys default to the
 * `ocdb.photos` prefix, so its queue stays apart from the feedback client's.
 */
export function createPhotoClient(options: PhotoClientOptions): PhotoClient {
  const client = createClient({ storagePrefix: "ocdb.photos", ...options });
  return {
    photo: client.photo,
    photoPass: client.photoPass,
    reportPhoto: client.reportPhoto,
    votePhoto: client.votePhoto,
    setHeroPhoto: client.setHeroPhoto,
    removePhoto: client.removePhoto,
    erasePhotos: client.erasePhotos,
    flush: client.flush,
    pending: client.pending,
    queueSummary: client.queueSummary,
    queuedRefs: client.photoQueuedRefs,
    progress: client.photoProgress,
  };
}
