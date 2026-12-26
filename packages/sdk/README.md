# @opencampingdb/feedback

> **This package is now part of [`@opencampingdb/ocdb-js`](https://github.com/opencampingdb/ocdb-js#readme), as `@opencampingdb/ocdb-js/feedback`.** The calls are the same and only the import name changes: see [Moving from the two packages](https://github.com/opencampingdb/ocdb-js/blob/main/docs/moving.md). This package keeps working, and 0.48.3 is its last planned version.

Client for sending reports, reviews, checks and photos about places in Open Camping DB, and for keeping an app's copy of the data current. Works in React Native, Expo and the browser, with no dependencies.

Install it from npm with `npm install @opencampingdb/feedback`. Each version is published from a tagged commit with npm provenance, so npm shows the commit and workflow that built it. The full guide, with a quick start, is [docs/integration.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/integration.md).

```ts
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createFeedbackClient } from "@opencampingdb/feedback";

const feedback = createFeedbackClient({
  endpoint: "https://ocdb-feedback-intake.scrytch.workers.dev",
  appKey: "your-app-key",
  appVersion: "1.0.0",
  storage: AsyncStorage,
});

// After the traveller agreed to CONSENT_TEXT:
await feedback.review({ place: "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZA", review: { stars: 5, text: "Quiet and shady", visited: "2026-10" }, contributor, consent: true });
// When the app comes back to the foreground:
await feedback.flush();
```

## What it does

- Nothing is sent unless `consent: true` is passed. Show `CONSENT_TEXT` first, and `ATTRIBUTION` wherever the data appears.
- Every call checks its input first and throws `FeedbackValidationError` (or `ConsentRequiredError`) before anything is queued.
- Submissions are saved in the storage you pass, sent, and retried with backoff. A call answers `sent`, `queued` or `rejected`. Only the intake's own JSON refusal drops an item: offline, a timeout, 408, 429, 5xx and a refused proof keep it.
- Make one client for each storage prefix (`ocdb.feedback` by default) and keep it for the life of the app. The keys under the prefix are private to the SDK and may change in any release.
- `flush()` sends due items in batches of up to 50 (`maxBatchSize`) in one `POST /v1/feedback/batch`, with one `attest` call over each batch, so an Android app spends one Play Integrity token a batch.
- Every send carries an idempotency key that stays the same when the SDK sends an item again, so the intake stores it once.

## Calls

**Feedback client** (`createFeedbackClient(options)`):

| Call | What it does |
| --- | --- |
| `report(input, { wait? })` | A report about a place: a fact, a doubt, a contact, closed or reopened, a new place and the other `REPORT_KINDS`. |
| `reportFacts({ place, facts, first_hand?, ref? }, { wait? })` | A traveller's edit of one place, every fact they set, checked together and sent in one batch. Resolves with each fact's result. |
| `review(input, { wait? })`, `check(input, { wait? })` | A review (1 to 5 stars, text, month of visit, and an optional `contributorProof` from your server) and a check that the place is still there. |
| `reportReview(input)`, `eraseReviews({ contributor })` | Reports a published review, and removes every review a contributor wrote. |
| `withdraw({ place })` | Takes back a new place this install sent, within 24 hours. |
| `ownerClaim`, `ownerListing`, `ownerUpdate` | Owner requests, sent at once and never queued. They throw `OwnerTermsRequiredError` or `OwnerRequestError`. |
| `flush({ ignoreBackoff? })`, `pending()` | Sends due items (or every item, skipping the client's own backoff), and counts what is waiting. |
| `queueSummary()`, `queuedRefs()` | How the queue stands, in counts and times only, and the `ref` of each item still with the SDK. |
| `newPlace(ref)` | Where a new place a `new_place` report's `ref` names stands. |
| `progress(ids)` | What became of each contribution, by the id the intake answered (`PROGRESS_STATES`). Throws `ProgressRequestError`. |

`report`, `reportFacts`, `check` and `review` take `{ wait: false }` to resolve as soon as the input is saved, with the outcome sent to `onAnswered`. A place the traveller has just added can be named as `{ newPlace: <its report's ref> }` in `report`, `reportFacts`, `check` and `review`: the items wait unsent until the new place has its id.

**Photo client** (`createPhotoClient(options)`, for an app's own photo service, [docs/photos.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/photos.md)): `photo` (with an optional `focus`, `caption` and `taken`), `photoPass`, `reportPhoto`, `votePhoto`, `setHeroPhoto`, `removePhoto`, `erasePhotos`, `flush`, `pending`, `queueSummary`, `queuedRefs` and `progress`. `photo` removes the Exif, XMP, IPTC and comment metadata, the multi-picture index, every other application segment a decoder does not need and anything after the end of the image from both JPEGs before it uploads them. `stripJpegMetadata(bytes)` does the same for any JPEG, and `jpegMetadata(bytes)` names what a JPEG still carries. Where it meets a segment it can't read, it removes the metadata before that point and keeps the rest.

**Release updater** (`createReleaseUpdater({ adapter, readableLayouts, readableFormats, gunzip?, fetch?, storage? })`): `update({ knownDataVersion })` keeps the app's SQLite copy of the release database current, by a chain of changesets in one transaction or a whole new database. It answers `up_to_date`, `updated`, `replaced`, `older_release`, `layout_unsupported`, `format_unsupported` or `failed` (with a `reason` and a `cause`), and never throws. Data releases are at format 13 and layout 3. See [docs/integration.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/integration.md#10-keeping-the-data-current) section 10 for the adapter, a worked Expo SQLite adapter and the phone's peak memory.

**Helpers**: `tidyName`, `tidyText`, `tidyCaption`, `textProblem`, `firstProblem` and `hasLoneSurrogate` for text, `factFreeText` and `FREE_TEXT_FACTS` for the free words in a fact value, `isCommonsFileName` for a `commons_mismatch` report's file, `contactProblem` and `addressProblems` for contacts and addresses, `sourceLinkProblem`, `MAX_SOURCE_LENGTH` and `websiteHost` for a fact report's source link, `openingHoursProblem`, `openMonths`, `withOpenMonths` and `withoutOpenMonths` for `opening_hours`, `parseCharge` and `chargeConditions` for charges, `monthsInRange` for `pets_months`, `withRecentChanges`, `dataVersionTime` and `dataVersionProblem` for the recent list and release names, `photoTakenMonth`, `photoCaptionProblem` and `photoTakenProblem` for a photo's caption and month, `FACT_SOURCES` and `isFactSource` for where a place's value came from (its `fact_sources` entry), `progressInRelease`, `newPlaceId` and `sdkCoordinate`.

## Options

`endpoint`, `appKey`, `appVersion` and `storage` are required. The others:

- `attest({ body, bodySha256 })` returns the App Attest or Play Integrity headers for an app key that requires them, and `onAttestationRejected(error, refusal?)` hears of a refused proof ([Refused proof](#refused-proof)).
- `humanCheck({ body, bodySha256 })` returns a fresh Cloudflare Turnstile token, made with `bodySha256` as its `cData`, for a website's app key that requires a human check. It is sent in `x-human-check`. If it throws, the item stays queued. A token the intake does not take is dropped silently: the intake answers as if it took the item, which is lost (docs/integration.md, "Websites: a human check").
- `onAnswered({ ref, type, outcome })` is called once for each queued item when it is settled, after the queue is saved. Give each submission a `ref` (1 to 100 characters, or 1 to 90 on `reportFacts`) to connect the answer to your own record.
- `onQueueUnreadable({ keptAt })` is called when the stored queue can't be read: its text is moved to `<storagePrefix>.queue.corrupt` and its items are not sent.
- `deviceId` (a UUID) sends a caller's own device id in place of the stored one, for a server with one client per install. It is never written to storage.
- `timeoutMs` (default 30,000) gives up on a request or `attest` call, which then counts as offline.
- `maxQueueLength` (default 100) drops the oldest item past it, but never an erasure (`eraseReviews`, `erasePhotos`, `removePhoto`). `maxQueueAgeMs` (default 30 days) drops older items unsent.
- `maxBatchSize` (1 to 50, default 50), `storagePrefix`, `fetch`, `randomUUID`, `now` and `random`.

## Refused proof

When the intake refuses an item's proof it answers `401` with `attestation_required` (no proof was sent) or `attestation_invalid`. For `attestation_invalid` it also sends a `reason` code and readable `details`, and the client passes both to your hook. The item stays queued either way. A `503 unavailable` is a storage error at the intake, not a refusal: the item waits, the hook is not called and the key is kept.

```ts
import { createFeedbackClient, keyIsUnusable } from "@opencampingdb/feedback";

const feedback = createFeedbackClient({
  ...options,
  onAttestationRejected: async (error, refusal) => {
    report(error, refusal?.reason, refusal?.details);
    if (keyIsUnusable(refusal?.reason)) await dropStoredKey(); // register a new key before the next try
  },
});
```

`keyIsUnusable(reason)` is the one rule for dropping the key: it is true only for the codes marked below, and false when there is no reason. Every other refusal keeps the key, so it does not spend one of the network's daily key registrations. A hook written for one argument still works.

| `reason` | Meaning | Drops the key |
| --- | --- | --- |
| `unknown_key` | The intake has no usable registered key with this id: none was registered, or its record is from before records named the build environment. | Yes |
| `wrong_app` | The key is registered for another app key. | Yes |
| `bad_signature` | The assertion's signature does not verify against the registered key over this body. | Yes |
| `counter_not_increased` | The assertion's counter is not above the last one seen, as with a replay or a send that arrived out of order. | No |
| `category_not_accepted` | The build's launch category is not accepted for this app key's environment. | No |
| `malformed` | The proof could not be read. | No |
| `integrity_not_met` | Android: the Play Integrity verdict falls short of what the app key requires. | No |

Key registration refusals use the same codes. Registration also answers `malformed` for an unknown or used challenge (`401`) and for a key that is already registered (`409`), `counter_not_increased` when a new key's counter is not 0, and `category_not_accepted` when the key is not from this app key's environment. The reason type is exported as `RefusalReason`, and the hook's second argument as `AttestationRefusal`. A code this version does not know is left out of `reason`, and its `details` still reach the hook.

## Versions

A patch version (0.28.1) is a fix or a small change to an existing call. A minor version (0.32.0) adds a call, option, field or type, and before 1.0.0 may also mark a breaking change, which its release notes spell out. [docs/integration.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/integration.md#what-changed-by-version), "What changed by version", lists the recent ones.

This is 0.48.3, which fixes how erasures, corrections and waiting photos are sent ([What changed by version](https://github.com/opencampingdb/feedback-engine/blob/main/docs/integration.md#what-changed-by-version)). 0.48.2: `ATTRIBUTION` is the full line the data asks for, with the credit for G-NAF and Geoscape's suburb boundaries. 0.48.1: `photo()` refuses a damaged JPEG, which a photo service would refuse, and `contactProblem` reads a host with a final dot as the same host. 0.48.0 fixed the queue, the hooks and photo metadata, as below. 0.47.0: a `closed` or `remove` report may carry `source`, a link that shows it. 0.46.0: `FACT_SOURCES`, `isFactSource` and `FactSource` take `gnaf`, the source of an address the release completes from G-NAF and Geoscape's suburb boundaries (data format 13.6), and a released address may hold only `suburb`, `state` and `postcode`. 0.45.0: `createFeedbackClient` and `createPhotoClient` throw when `endpoint` is not https to a host name (plain http only on localhost, 127.0.0.1 or [::1]), and `createReleaseUpdater` throws when `manifestUrl` is not https. 0.44.1: an apply that throws after its commit went through answers `updated` when the database is on the manifest's release, instead of downloading the whole database. What an app moving to 0.44.0 needed to know (0.38.0 to 0.40.0 are in [What changed by version](https://github.com/opencampingdb/feedback-engine/blob/main/docs/integration.md#what-changed-by-version)):

- When the adapter's `applyChangesets` throws, the release updater downloads the whole database in its place instead of stopping with `failed` and `apply`, and the new result field `applyError` holds the error. A manifest whose chain failed is not applied again: later runs take its whole database, and do not download that again after it was downloaded in full and failed for good, such as a read or replace failure on two runs in a row, or a download longer than the manifest says (`WholeDatabaseHeld`).

What an app moving to 0.48.0 needs to know:

- `onAttestationRejected` and `onPhotoSettled` are called once the flush or upload that led to them is over, and may call the client themselves. Before, a hook that waited for the client's own `flush()` never ended.
- A new item is saved at once while a flush is under way, so `{ wait: false }` never waits for the network.
- A call whose items are saved answers `queued` when a later save fails, in place of rejecting.
- `photo()` also removes a maker's own segments, C2PA content credentials and embedded thumbnails, which `jpegMetadata` names `other`.

What an app moving to 0.43.0 needed to know:

- The release updater reads `unpacked_bytes` from the manifest (data format 13.5) and downloads the whole database when a chain's changesets add up unpacked to at least the database's.
- `createReleaseUpdater` takes `maxChangesetUnpackedBytes`: a path with a changeset larger than that once gunzipped downloads the whole database instead. Pass it on Android, where expo-sqlite's `applyChangesetAsync` copies the whole changeset onto the Java heap.

What an app moving to 0.42.0 needed to know:

- A contributor's first 50 new places of the UTC day (an install's, without a contributor) are decided as usual, up from 10. From the 51st the intake takes the place and answers `held` with the new code `new_place_cap`, instead of `429` (it still counts against the 200 a day limits): the AI reviewer checks it before it is listed. A new place held as `daily_cap` goes to the AI reviewer the same way.
- An install's reports about a new place it added that UTC day, listed or held, count as one edit against the install's and the contributor's daily limits.
- Move both SHAs of the apply engine in the inbox's `apply-feedback.yml` to the 0.42.0 commit before deploying the intake: an older apply would publish a place held as `new_place_cap`.

What an app moving to 0.41.0 needed to know:

- `votePhoto` takes `vote`: `helpful`, `not_helpful` or `none` (takes the vote back), and may name a Commons file matched to the place with `commons` in place of `photo`. `helpful: true | false` still works. Records carry `not_helpful` and `not_helpful_12m` next to `helpful` and `helpful_12m`, and the photo server serves each place's Commons vote counts at `/v1/places/<place id>/commons.ndjson` ([docs/photos.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/photos.md#photo-votes)).
- `setHeroPhoto(token, { place, photo | commons | none, consent })` lets a place's verified owner choose its hero photo, sent at once. The photo intake checks the token with Open Camping DB's owner check first. Records gain `hero: true` ([docs/photos.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/photos.md#an-owners-hero-photo)).
- Move the apply pin, then the photo server and the Photo sync, then the photo intake to 0.41.0 before an app sends these: an older intake refuses them with `400`.

What an app moving to 0.37.0 needed to know:

- A place's `fact_sources` may name a new source, `overture`: a value from Overture Maps that fills a gap no other source fills, such as a name, website, phone or address. `FACT_SOURCES`, `isFactSource` and the `FactSource` type list every source, so an app can label where a value came from. Any other source replaces an `overture` value, doubts and contact reports take it down as they do a traveller's value, and it never goes to OpenStreetMap. Nothing an app sends changes.

What an app moving to 0.36.0 needed to know:

- `photo()` takes an optional `caption` (at most 200 characters, one line) and `taken` (`YYYY-MM`, read from the original file's Exif with `photoTakenMonth` before the SDK removes the metadata). Records carry both, and a caption that fails the review text checks is left out while the photo is published.
- `votePhoto({ place, photo, helpful, contributor, consent })` marks someone else's photo helpful or takes it back, queued like a report. Records carry `helpful` and `helpful_12m`. The photo intake refuses a vote on the voter's own photo with `403 own_photo`. Deploy the photo intake and move the apply pin to 0.36.0 first: an older intake refuses these with `400` ([docs/photos.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/photos.md#photo-votes)).

What an app moving to 0.35.0 needed to know:

- A `clear` report takes a value off a place: `{ kind: "clear", fact }`, with no `value`, for any reportable fact, contacts, the address and `brand` among them. When the install that set the place's current value sends it, with attestation, it goes live at once as a correction would: the intake answers `live` and the recent list carries the fact with `value: null`. A clear of a value another traveller set, or one the intake cannot tie to the install, is held for a person with the new held reason `not_own_value`, and a value from OSM, the owner or a data rule is never cleared this way. Deploy the intake and move the inbox's apply pin to 0.35.0 before an app sends a clear: an older intake refuses it with `400`.

What an app moving to 0.34.0 needed to know:

- `formatPhone(text)` writes a phone number the standard Australian way: landlines `02 6123 4567` or `+61 2 6123 4567`, mobiles `0412 345 678` or `+61 412 345 678`, `1300 123 456`, `1800 123 456` and `13 12 34`. Domestic numbers stay domestic and +61 numbers stay +61, and a trunk 0 after +61 is dropped. Anything else, such as an overseas number, comes back with its spacing tidied and nothing more. Run it on a phone field when it loses focus and before sending. `formatSubmissionPhones(submission)` runs it on every phone number in a submission (a `phone` or `phone_2` fact report, a new place's `contacts.phone`, an owner's listing or update facts), and an intake at 0.34.0 runs it on everything that arrives, so a number from any app is stored the same way.

What an app moving to 0.33.0 needed to know:

- `photo()` takes an optional `focus`, the photo's point of interest (`{ x, y }`, each 0 to 1 from the top left), and published photo records carry it when it was sent. `isPhotoFocus` and the `PhotoFocus` type are new. Deploy the photo intake at 0.33.0 before an app sends `focus`: an older intake refuses it ([docs/photos.md](https://github.com/opencampingdb/feedback-engine/blob/main/docs/photos.md#a-photos-point-of-interest)).

What an app moving to 0.32.0 needed to know:

- A review can carry a contributor proof (`contributorProof`, action `review`). A review that replaces the contributor's earlier review of a place from another install is held for a person unless the intake checked such a proof.
- `photo()` removes all the metadata listed above, not only Exif and XMP, and `jpegMetadata` is new. A photo service may refuse uploads that still carry metadata, so move every build that uploads photos to this version.
- The release updater refuses a manifest whose `data_version` is not a release name or is dated more than 7 days ahead of the phone's clock (`dataVersionProblem`).
- `jpegMetadata` reads a JPEG whose image data runs to the end of the file, with no end of image marker, as complete, so every file a camera or picker makes passes a photo service's metadata check once `photo()` has cleaned it. A file still `unreadable` after `stripJpegMetadata` is damaged and needs encoding again.
- A Commons file name's length is counted in characters (code points), as the data repository counts it, and `PYTHON_SPACE` is exported.
- An intake asks a batch refused while other batches hold the app's daily count to try again in 60 seconds, not at midnight.
- Texts other than notes, review text and descriptions must be on one line, no text may hold a lone surrogate, and an App Attest key id may be sent in any base64 spelling of its 32 bytes. A key registered under another spelling answers `unknown_key` once, and `keyIsUnusable` says to register a new one.

Licence: Apache 2.0.
