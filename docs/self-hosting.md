# Self-hosting the intake and the apply workflow

This guide sets up the whole feedback path: the intake Worker and its D1 database on Cloudflare, a private `inbox` repository, two GitHub Apps, and the workflow in `inbox` that applies feedback to `data` as pull requests. The intake starts that workflow a few minutes after new feedback arrives, and an hourly schedule runs it as a back-up. A small intake fits the Cloudflare Workers free plan. [limits.md](limits.md) lists the limits a busy one runs into.

You need Node 22.12 or later, a Cloudflare account, a GitHub organisation that holds both `inbox` and `data` (the workflow expects them in the same organisation), and this repository cloned. Every command below runs from `packages/intake` unless it says otherwise.

## 1. Install and sign in

From the repository root:

```sh
npm ci
npm approve-scripts workerd esbuild   # only if npm asks to approve install scripts
cd packages/intake
npx wrangler login
```

## 2. Create the Cloudflare resources

```sh
npx wrangler kv namespace create RATE_LIMIT
npx wrangler kv namespace create ATTEST
npx wrangler d1 create ocdb-recent-list
```

Note each `id` and the `database_id` they print. Never commit them to this repository.

- `RATE_LIMIT` (KV) is a required binding. With `RECENT_LIST` bound it is never read or written, because the daily counters live in D1. Without `RECENT_LIST` the counters live here.
- `ATTEST` (KV) holds registered App Attest keys and their challenges. It is needed only when an app key has `ios`. Without one, skip it and delete the `ATTEST` block from your deploy copy in step 3.
- `RECENT_LIST` (D1) holds the recent list, the place index, the daily counters, the idempotency keys, the inbox queue and each item's progress. Any intake that serves a public app needs it.
- `VECTORIZE` (a Vectorize index, optional) turns on the repeated text check ([Repeated text](#repeated-text)). Create it with 768 dimensions and the cosine metric, then its two metadata indexes, before the intake stores anything in it:

  ```sh
  npx wrangler vectorize create ocdb-repeated-text --dimensions=768 --metric=cosine
  npx wrangler vectorize create-metadata-index ocdb-repeated-text --property-name=at --type=number
  npx wrangler vectorize create-metadata-index ocdb-repeated-text --property-name=source --type=string
  ```

  Uncomment the `[[vectorize]]` block in your deploy copy to bind it. It needs `RECENT_LIST` and the `[ai]` binding too, and is off without any of the three.
- `PER_IP` (a rate limiting binding, optional) limits the public reads per client network (the IPv4 /24 or IPv6 /48 the daily budgets count, so one network cannot spread its reads over many addresses): `GET /v1/places/recent`, `GET /v1/feedback/progress` and `GET /v1/photos/progress`. These need no app key, and the recent list is read from the same database the daily counters and the queue use. Past the limit a read answers `429` with `retry-after: 60`, before the edge cache or the database is read. Uncomment the `[[ratelimits]]` block in your deploy copy to turn it on. Without it, the reads are not limited per network, so put a Cloudflare rate limiting rule in front of them instead. A test key ([Test keys](#test-keys)) needs it: it is limited per network the same way, in an allowance of its own, and answers `503` without the binding.

Without `RECENT_LIST`, the recent-list routes and `POST /v1/feedback/batch` answer `404`, idempotency keys are ignored, every item is a commit of its own and the counters fall back to KV. KV takes one write a second to a key, and every submission writes the app's counter, so a KV-only intake takes about one submission a second across every user of every app. On the free plan KV also allows 1,000 writes a day, and each accepted submission makes three or more (device, network and app, plus contributor and attested key), so about 200 to 330 submissions a day. Keep KV-only intakes for tests.

## 3. Make your deploy copy

`wrangler.toml` is tracked and holds placeholders. Make an untracked copy (`wrangler.deploy.toml` is in `.gitignore`) once, with your ids:

```sh
sed -e "s/REPLACE_ME_KV_NAMESPACE_ID/<RATE_LIMIT id>/" \
    -e "s/REPLACE_ME_ATTEST_KV_NAMESPACE_ID/<ATTEST id>/" \
    -e "s/REPLACE_ME_RECENT_LIST_D1_DATABASE_ID/<RECENT_LIST database_id>/" wrangler.toml > wrangler.deploy.toml
```

Then edit `wrangler.deploy.toml` by hand:

- `INBOX_REPO`: `<your organisation>/inbox`. `INBOX_BRANCH` defaults to `main`.
- `ALLOWED_ORIGINS`: the web origins allowed to call the intake from a browser, comma separated, or `*`. Native apps send no origin and are not affected.
- Optional, under `[vars]`: `APPLY_WORKFLOW` (step 10), and `AI_REVIEWER`, `DATA_REPO`, `REVIEW_BOT_LOGINS`, `REVIEW_MODEL` and `SECOND_REVIEW_CAP_USD` ([The AI reviewer](#the-ai-reviewer)). An app's photo service adds its own bindings and variables ([photos.md](photos.md)).

From now on, edit this copy. Running the `sed` command again starts from `wrangler.toml` and drops every value you set by hand, such as `APPLY_WORKFLOW`, `AI_REVIEWER`, `DATA_REPO` and `REVIEW_BOT_LOGINS`, or a `GH_APP_ID` and `GH_INSTALLATION_ID` kept as plain variables.

Apply the database schema with the copy:

```sh
npx wrangler d1 migrations apply RECENT_LIST --remote -c wrangler.deploy.toml
```

The schema is the numbered files in `packages/intake/migrations`.

## 4. Create the inbox repository

Create `inbox` in your organisation, private, with a `README.md` on `main` so the branch exists. The intake writes each submission to `pending/<yyyy-mm-dd>/`, and the apply workflow moves it to `applied/` or `refused/`.

## 5. Create the intake's GitHub App

In the organisation settings, under Developer settings, create a GitHub App:

- Name: `opencampingdb-intake`, or your own name for the same role.
- Homepage URL: your intake URL or this repository.
- Webhook: off.
- Repository permissions: **Contents: Read and write**. Add **Actions: Read and write** if the intake starts the apply workflow (`APPLY_WORKFLOW`), and **Pull requests: Read and write** if it runs the AI reviewer. Nothing else.
- Where can it be installed: only this account.

Generate a private key and download the `.pem` file. This key goes only into the Worker (step 6), never into GitHub Actions. Note the App ID. Install the App on the organisation with **Only select repositories** and choose `inbox`, plus `data` if the AI reviewer will run. The installation id is the number at the end of the installation page URL (`.../settings/installations/<id>`).

Each token the intake asks for covers one repository and only the permissions that call needs. Adding a permission to an installed App asks the organisation owner to accept it on the installation page before it takes effect.

## 6. Set the Worker secrets

```sh
npx wrangler secret put APP_KEYS -c wrangler.deploy.toml
npx wrangler secret put DEVICE_SALT -c wrangler.deploy.toml
npx wrangler secret put GH_APP_ID -c wrangler.deploy.toml
npx wrangler secret put GH_APP_PRIVATE_KEY -c wrangler.deploy.toml < path/to/intake-app.private-key.pem
npx wrangler secret put GH_INSTALLATION_ID -c wrangler.deploy.toml
npx wrangler secret put PLACES_TOKEN -c wrangler.deploy.toml
npx wrangler secret put URLHAUS_KEY -c wrangler.deploy.toml
```

- `APP_KEYS` is a JSON map from app key to its settings ([App keys](#app-keys)).
- `DEVICE_SALT` is a long random string, for example from `openssl rand -hex 32`. Changing it makes every device look new, which resets the two-device rule for pending items, so set it once.
- `GH_APP_PRIVATE_KEY` accepts the PEM GitHub gives you (PKCS#1) or PKCS#8.
- `PLACES_TOKEN`, needed with `RECENT_LIST`, is a long random string (`openssl rand -hex 32`). The apply workflow and the data release send it to call the intake's operator routes. Keep the value: steps 9 and 10 need it again.
- `URLHAUS_KEY`, needed with `RECENT_LIST`, is a free abuse.ch auth key from the abuse.ch authentication portal. The intake checks every link an item would publish with URLhaus. The `[ai]` binding in `wrangler.toml` gives the intake Workers AI for the Llama Guard check, so the Cloudflare account needs Workers AI. A check that isn't set up holds every item that needs it.
- `CROWDSEC_BLOCKLIST_CREDENTIALS`, optional, turns on network reputation with the `CROWDSEC_BLOCKLIST_URL` variable ([Network reputation](#network-reputation)). It is the Basic auth username and password of a CrowdSec blocklist integration, as `username:password`. Without it, or without the variable, no list is fetched and no address is looked up.
- `OWNER_CHECK_KEY`, optional and only for a photo service's intake, with the variable `OWNER_CHECK_URL`: the Open Camping DB app key and the URL of its owner check (`https://<intake>/v1/owner/check`) that the photo intake asks before it stores an owner's hero photo. Without both, the photo intake refuses `photo_hero` with `404 photo_hero_not_served_here`. The intake that answers the owner check reads `owners/<place id>.json` from its inbox with the GitHub App it already has. It answers only app keys with `"owner_check": true` ([App keys](#app-keys)), limits each per app key with the `PER_IP` binding, and answers `503` without that binding.
- `GOOGLE_SERVICE_ACCOUNT`, needed only for an app key with `android`, is the JSON key file of a Google Cloud service account in the project linked to the app in Play Console, allowed to decode integrity tokens: `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT -c wrangler.deploy.toml < key.json`.

Setting a secret deploys it at once. To revoke an app key, set `APP_KEYS` again without it.

### App keys

A minimal entry:

```json
{"<app key>": {"app": "example-app", "daily_limit": 5000}}
```

Keys must be at least 16 characters: make them with `openssl rand -hex 16`. App names are 1 to 40 lower case letters, digits, `_` and `-`, starting with a letter or digit. An entry that breaks a rule is ignored, so its key answers `401 invalid_app_key`. Optional fields:

| Field | What it does |
|---|---|
| `owner_daily_limit` | The key's daily limit for owner claims, listings and updates, counted apart from its other feedback. Defaults to `daily_limit`. |
| `kinds` | `["feedback"]` for reports, reviews and checks, `["owner"]` for owner submissions, or both. Anything else answers `403 type_not_allowed_for_app_key`. Left out, the key may send everything. Give an owner page's key, which ships in a public web page, `["owner"]`. |
| `contributor_daily_limit` | Submissions one contributor may send a day. Defaults to 200. |
| `owner_check` | `true` lets the key call `POST /v1/owner/check` ([owners.md](owners.md#the-owner-check)). Give it only to a photo service's intake, which asks it before storing an owner's hero photo. Any other key answers `403 owner_check_not_allowed_for_app_key`. |
| `requires_visited_nearby` | `true` refuses reviews without `visited_nearby` (`400 visited_nearby_required`). |
| `requires_attestation` | `true` takes feedback only from genuine copies of the app. Needs `ios`, `android` or both. |
| `ios` | `app_id` (your team id, a dot and the bundle id) and optionally `environment` (`production` or `development`). |
| `android` | `package`, and optionally `certificate_sha256`, the signing certificate digests Play reports. |
| `contributor_proof_key` | Your app server's Ed25519 public key, the raw 32 bytes in base64. With it, review erasures, photo removals and photo erasures need a proof your server signed for the account, and a review that carries a valid proof is marked proved, so it may replace the contributor's earlier review without waiting for a person ([photos.md](photos.md), "Prove the account for removal and erasure"). Export it with `Buffer.from(await crypto.subtle.exportKey("raw", publicKey)).toString("base64")`. |
| `requires_human_check` | `true` takes feedback only with a human check: a Cloudflare Turnstile token for the exact body, for a website, which cannot attest. Needs `human_check`, and never goes with `requires_attestation`. Such a key may send only fact reports of fixed-value facts, doubts, contact reports, and closed, name, kind and wrong_location reports, and never a fact report or doubt of `nudist`, `crocodiles`, `sharks`, `marine_stingers`, `dangerous_when_wet` or `over_50s`, which only app users set. A first-hand report may only be `says_so`, since `seen_nearby` needs the device's location. Everything else answers `403 type_not_allowed_for_app_key`. Its items are weighed as unattested ones ([integration.md](integration.md), "Websites: a human check"). |
| `human_check` | The key's Turnstile widget: `secret` (its secret key), `hostnames` (the sites the widget is served on, such as `["places.example.org"]`), optionally `action` (the form's action, checked when given) and `free_text_facts` (`true` lets fact reports set opening hours, the operator and charges, whose values hold free words). Make one widget for each website. |
| `report_kinds` | Report kinds the key may send, such as `["fact", "closed"]`. Every other submission answers `403 type_not_allowed_for_app_key`. On a key with `requires_human_check` it can only narrow that key's set. |
| `photo_pass_unattested` | Photo services only: lets a development key get photo passes without attestation ([photos.md](photos.md)). |
| `test` | `true` makes a test key, which you may publish ([Test keys](#test-keys)). Needs `"kinds": ["feedback"]`, and never goes with `requires_attestation`, `ios`, `android`, `requires_human_check`, `human_check`, `owner_check` or `photo_pass_unattested`. Its `app` must differ from every entry's that is not a test key, or the entry is ignored, since contributor records are kept per app name. |

```json
{"<app key>": {"app": "example-app", "daily_limit": 5000, "requires_attestation": true,
  "ios": {"app_id": "ABCDE12345.com.example.app"}, "android": {"package": "com.example.app"}},
 "<owner page key>": {"app": "owner-page", "daily_limit": 1000, "owner_daily_limit": 200, "kinds": ["owner"]},
 "<website key>": {"app": "example-web", "daily_limit": 500, "requires_human_check": true,
  "human_check": {"secret": "<Turnstile secret key>", "hostnames": ["places.example.org"]}}}
```

A website key ships in a public page. Add its origin to `ALLOWED_ORIGINS`.

#### Test keys

A test key lets a developer try sending feedback before you issue them a key of their own. Open Camping DB's intake publishes `ocdb-test-0000000000000000` in [integration.md](integration.md#test-mode). Add it to `APP_KEYS` like any other entry:

```json
{"ocdb-test-0000000000000000": {"app": "test", "daily_limit": 1, "kinds": ["feedback"], "test": true}}
```

With a test key, `POST /v1/feedback` and `POST /v1/feedback/batch` read, check and decide each item as for any other key, against the same place index, recent list and block list, and answer with the same status and body, plus `"test": true` on the answer and on each item of a batch. Nothing is kept: no inbox write or queue entry, no recent list, recent change or evidence row, no progress row, no idempotency answer, no daily or live count, no contributor record, no silent drop count and no photo withheld. The checks that call an outside service or write are left out, and the answer is the one an item gets without them: links are not looked up with URLhaus, free text and reviews are not read by Llama Guard, the repeated text check and an attested contact's website check do not run, and a link or free text that would need them is held as `check_unavailable`, as on an intake without them. An item the rules hold keeps the rules' reason.

The attestation and human check headers are ignored, never verified, so a test item is weighed as an unattested one. Photos, photo reports, votes, removals and hero choices, owner submissions sent alone (in a batch they answer `type_not_allowed_in_batch`, as for any key) and owner checks, photo passes and erasures, and App Attest challenges and registrations answer `403 test_key_not_allowed`.

A test key counts against no daily limit: `daily_limit` is required but unused. It is limited per client network with the `PER_IP` binding instead, in its own allowance, where each item of a batch takes one token, and past it answers `429` with `retry-after: 60`. Without the binding it answers `503 unavailable`, so an intake never serves an unlimited test key. Never give a test key to an app in a store build.

## 7. Deploy and send a test

```sh
npx wrangler deploy -c wrangler.deploy.toml
```

Check that the binding list Wrangler prints shows your ids, not `REPLACE_ME`. Wrangler prints the Worker URL. Send a test check with a key from `APP_KEYS` and a place id from `data`:

```sh
curl -i https://<your worker>/v1/feedback \
  -H "content-type: application/json" -H "x-app-key: <key>" \
  -d '{"type":"check","place":"ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZA","device":"3b241101-e2bb-4255-8caf-4136c566a962","app_version":"0.0.1","consent":true,"check":{"visited":"2026-10-30","still_there":true}}'
```

A `202` with an `fb_` id means the item is queued, and the intake writes it to `inbox/pending/` within about a minute (at once, without `RECENT_LIST`). To use your own domain, add a custom domain to the Worker in the Cloudflare dashboard. The recent list's edge cache works only on a custom domain.

## 8. Create the bot GitHub App

The apply workflow uses a second App. Its tokens open PRs that trigger the data repository's CI, which `GITHUB_TOKEN` cannot do.

- Name: `opencampingdb-bot`, or your own name for the same role.
- Webhook: off.
- Repository permissions: **Contents: Read and write** and **Pull requests: Read and write**, plus **Actions: Read and write** if the workflow starts the data release (`release-workflow`, step 10). Nothing else.

Install it on `inbox` and `data` only. The workflow asks for a token with `contents: write` on `inbox`, a second with `contents: write` and `pull_requests: write` on `data`, and with `release-workflow` a third with only `actions: write` on `data`. Generate a private key and note the App's **Client ID**. This key goes only into the inbox repository's Actions secrets (step 10), never into the Worker.

## 9. Prepare the data repository

- In Settings, General, turn on **Allow auto-merge**.
- Create the labels `needs-review` and `owner-claim`. The run opens the review PR without them when they are missing, with a warning.
- Protect `main` with the required check the data repository's CI reports, so auto-merge waits for it.
- Set the Actions variable `INTAKE_URL` to the intake's base URL and the secret `INTAKE_PLACES_TOKEN` to the Worker's `PLACES_TOKEN`. The release workflow then loads the place index into the intake after each release, which the intake needs to decide items at send time, and tells it the new release.

## 10. Add the apply workflow to the inbox

Copy [`packages/apply/examples/inbox-apply-feedback.yml`](../packages/apply/examples/inbox-apply-feedback.yml) to `.github/workflows/apply-feedback.yml` in `inbox` and fill it in:

- Replace both `REPLACE_WITH_ENGINE_SHA` values with the same full 40 character commit SHA of this repository. One pins the reusable workflow (`uses: ...@<sha>`), and the other (`engine-ref`) is the engine code it checks out and runs. Always move them together.
- Replace `REPLACE_WITH_INTAKE_URL` with the intake's base URL, such as `https://intake.example.org`. Remove the `intake-url` and `places-token` lines for an intake without `RECENT_LIST`.
- Remove `release-workflow: release.yml` to leave releases to their own schedule.

Add the Actions secrets in `inbox`:

```sh
gh secret set OCDB_BOT_CLIENT_ID --repo <owner>/inbox
gh secret set OCDB_BOT_PRIVATE_KEY --repo <owner>/inbox < path/to/bot-app.private-key.pem
gh secret set PLACES_TOKEN --repo <owner>/inbox   # the Worker's PLACES_TOKEN
```

To change `PLACES_TOKEN`, set the new value on the Worker, in `inbox` and in `data` (`INTAKE_PLACES_TOKEN`).

To have the intake start the workflow a few minutes after feedback arrives, set `APPLY_WORKFLOW = "apply-feedback.yml"` in your deploy copy, give the intake's App **Actions: Read and write**, and deploy ([Starting the apply from the intake](#starting-the-apply-from-the-intake)).

Run the workflow once by hand from the Actions tab. With items in `pending/` it commits the moved files to `inbox` and keeps up to two PRs open on `data` ([The review PR](#the-review-pr)).

The OSM notes workflow (`osm-notes.yml`) is retired, so don't add it. [osm.md](osm.md) explains what replaced it.

## Update a running intake

1. See what the new release changes in the configuration and the schema, then move your checkout to it and reinstall. From the repository root:

   ```sh
   git fetch origin
   git diff HEAD origin/main -- packages/intake/wrangler.toml packages/intake/migrations
   git checkout --detach origin/main && npm ci
   ```

2. If the diff adds a binding or variable to `wrangler.toml`, add it to your deploy copy by hand. Don't regenerate the copy.
3. Apply any new migrations, then deploy. Code newer than its schema answers `500`: without `0010` and `0011` to every submission, without `0012` to a photo service's progress calls, and without `0013` to every request with an idempotency key, which every SDK from 0.21.0 sends. Without `0014` the AI reviewer still goes on past a case whose model call fails, but never counts its failed runs, so it never leaves that case to a person. Without `0015` a new place report the intake would put on the recent list answers `500`, because the intake keeps the adder's client network with the place. Without `0016` the intake still answers a silently dropped item as accepted, but logs a warning and records neither its progress nor its count. Without `0017` the AI reviewer's second stage can't read its spending, so every case the first model is unsure of goes to a person. Without `0018`, an intake with `VECTORIZE` holds every item with free text to check as `check_unavailable`. Without `0020`, every fact report, doubt, clear and contact report the intake decides at send time is held as `check_unavailable`, because it reads the frozen places, and the apply's `POST /v1/places/recent/freezes` answers `500`. Without `0022`, every report the intake decides at send time answers `500`, because it reads the trusted list. Without `0023`, `GET /v1/places/recent` answers `500`, because it serves the unconfirmed values, and so do a fact report the intake puts live or holds for a second source, a doubt, which reads them, and the apply's `in-data` and `overruled` calls, because they write them. The numbers `0019` and `0021` are not used: there are no migrations with those numbers, and none is missing.

   ```sh
   cd packages/intake
   npx wrangler d1 migrations apply RECENT_LIST --remote -c wrangler.deploy.toml
   npx wrangler deploy -c wrangler.deploy.toml
   ```

4. Move both SHAs in the inbox's `apply-feedback.yml` to the same new commit.

Secrets stay in Cloudflare and need no change. The intake validates every submission, so a release that adds facts or report kinds needs this redeploy before apps send them. Until then the intake refuses them with `400`.

### Moving to SDK 0.42.0: new places past the day's 50

SDK 0.42.0 takes a contributor's new places past 50 a UTC day and holds them as `new_place_cap` for the AI reviewer, instead of refusing them, and sends a new place held for `daily_cap` to the AI reviewer too ([ADR 0007](adr/0007-new-places-past-the-day-are-held-not-refused.md)). No migration is needed. In this order:

1. Move both SHAs in the inbox's `apply-feedback.yml` to the new commit first. An older apply run does not know `new_place_cap`, and would publish a place the intake held for it.
2. Deploy the AI reviewer and the intake at the same commit (they are one Worker).
3. Apps need no new build: an older SDK reads `new_place_cap` as `held` without a reason. Ship builds on SDK 0.42.0 to show their own message for it.

### Moving to SDK 0.41.0: photo votes

SDK 0.41.0 lets a photo vote be `helpful`, `not_helpful` or `none`, lets it name a Wikimedia Commons file ([photos.md](photos.md#photo-votes)), and lets a place's verified owner choose its hero photo ([photos.md](photos.md#an-owners-hero-photo)). For an app's photo service, in this order:

1. Move both SHAs in the photo inbox's `apply-feedback.yml` to the new commit first. The new apply run reads votes as the older intake stores them, and the reusable workflow at that commit adds `commons` and `moderation` to the sparse checkout of the places repository, which the apply run checks Commons votes against. An apply run without them leaves Commons votes waiting. The run starts a ledger at `votes/commons.json` in the inbox, and writes `commons/<place id>.ndjson` in the records repository.
2. Deploy the photo server, which adds `GET /v1/places/<place id>/commons.ndjson`, and move the Photo sync workflow's pin, which writes `records/commons/<place id>.ndjson`. Until both have moved, apps get no Commons counts: an older photo server answers `404` for the new route, and an older sync neither writes the files nor keeps them.
3. Then deploy the photo intake at the same commit. It still takes the older `helpful: true | false`, and stores `helpful` beside each `vote` (true only for `helpful`), so an apply run still on an older pin never counts a `not_helpful` or `none` vote as helpful.
4. For owners' hero photos, deploy Open Camping DB's intake at the same commit (it adds `POST /v1/owner/check`) and give the photo service's Open Camping DB app key `"owner_check": true`. Then set `OWNER_CHECK_URL` and the secret `OWNER_CHECK_KEY` (that app key) on the photo intake.
5. Only then ship app builds on SDK 0.41.0.

`votes/photos.json` needs no migration: entries written before 0.41.0 are read as they are.

### Moving to SDK 0.35.0: clearing a traveller's own value

SDK 0.35.0 adds the `clear` report kind. An older intake refuses it with `400`, and an older apply leaves it undecided, so deploy the intake at 0.35.0 and move both SHAs in the inbox's `apply-feedback.yml` to the same commit before an app sends one. There is no migration.

### Moving to SDK 0.34.0: phone numbers formatted

An intake at 0.34.0 formats every phone number it accepts with `formatPhone` before storing it, so nothing an app sends is refused that was accepted before, and no deploy order matters. Apps on 0.34.0 can format the number in the field too, so the traveller sees what will be stored.

### Moving to SDK 0.33.0: a photo's point of interest

SDK 0.33.0 lets an app send a photo's `focus` ([photos.md](photos.md#a-photos-point-of-interest)). An older photo intake refuses a photo meta that carries it, so in this order:

1. Deploy the photo intake at the new commit. It needs no new setting.
2. Move the apply workflow's engine pin to the same commit, so the apply run publishes `focus` in photo records. An older apply run publishes the photo without it.
3. Only then ship app builds on SDK 0.33.0 that send `focus`.

The photo server serves records as the apply run writes them and needs no change.

### Photo passes that name the install

For an app's photo service, this release has passes name the install they went to, and the photo server counts its rate limit per install instead of per address ([photos.md](photos.md#rate-limits)). Neither the SDK nor the apps change. In this order:

1. In the photo server's deploy copy, add the rate limiting bindings `PER_INSTALL` (the template has 120 a minute) and `PER_IP_CEILING` (3,000 a minute), each with a `namespace_id` unique in your Cloudflare account, and keep `PER_IP` (300 a minute) for photo keys and older passes. Deploy the photo server.
2. Then deploy the photo intake at the same commit. It needs no new setting. An older photo server answers `401 invalid_pass` to the new passes, so the photo server goes first.

Passes issued before the intake moved keep working until they expire, within an hour, and are counted per address meanwhile.

### Moving to SDK 0.32.0

The release with SDK 0.32.0 asks this of a running deployment, in this order:

1. Apply migrations `0014` and `0015` to `RECENT_LIST` (step 3 above says what each one is for). Without `0015`, new place reports that go live answer `500`.
2. To limit the public reads per client network, add the `PER_IP` rate limiting binding to your deploy copy ([section 2](#2-create-the-cloudflare-resources)). It is optional: without it, put a Cloudflare rate limiting rule in front of those reads.
3. To refuse photos that still carry metadata, set `PHOTO_REFUSE_METADATA = "on"` on your photo intake once every app build that uploads photos uses SDK 0.32.0 or later ([photos.md](photos.md)). Unset, photos are stored as they were sent. Each upload now costs two SafeSearch requests, one for each file.
4. Deploy the intake at the new commit, and only then move both SHAs in `apply-feedback.yml` to it. The new apply run reads records only the new intake writes: an item held for a reason of the rules that sets a link goes to a person unless the intake recorded that its links passed the link checks, and a review that replaces an earlier one from another install is published only when the intake marked it `proved`. Items the old intake stored keep working, and go to a person where those records are missing.

Apps on earlier SDK versions keep working against this intake. It refuses only input a genuine app does not send: one-line texts holding a line separator, text holding a lone surrogate, and a `commons_mismatch` file that is not a Commons file name. An App Attest key registered under a non-standard spelling of its key id answers `unknown_key` once, and an app that drops the keys `keyIsUnusable` names registers a new one. The data release's `POST /v1/release` refuses a release name dated more than 7 days ahead of the intake's clock.

## How the intake works

### Daily counters

The intake counts submissions per UTC day. A network is the client address from `CF-Connecting-IP`, cut to its IPv4 /24 or IPv6 /48 and kept only as a salted hash.

| Counter | Daily limit |
|---|---|
| Feedback per device | 200 |
| Owner submissions per device | 5 |
| Feedback per network | 500 |
| Owner submissions per network | 10 |
| Feedback per contributor | 200, or the key's `contributor_daily_limit` |
| Feedback per App Attest key | 200 |
| New places per contributor (per device without one) that are decided as usual | 50, then held as `new_place_cap` instead of refused |
| Reports about one place from one device | 100 |
| App Attest key registrations per network | 500 |
| App Attest challenges and refused Play Integrity tokens per network | 500 |
| Photo passes per device, and per network | 48, and 500 |
| Photo uploads per contributor | 10 |
| Per app key | `daily_limit`, and `owner_daily_limit` for owner submissions |

The new places counter refuses nothing. A new place past it is stored, answered `202` and held as `new_place_cap` ([Deciding at send time](#deciding-at-send-time)), and it is not counted, so the counter stays at 50. Every new place still counts against the device's, the contributor's and the App Attest key's daily limits of 200 and the network's of 500, so the real ceiling is 200 new places a day from one contributor, install or App Attest key, fewer when they send other items too, and 500 from one network. Past those the intake answers `429` and the SDK sends the item again the next day. A device's first report about a place in a day counts against every limit. The rest of the same edit counts against the app's, the network's and the attested key's limits but not the device's or the contributor's, so a full edit of a place costs the traveller one submission. A device's reports about a new place it added that UTC day count the same way, whether the place is listed or held: with `RECENT_LIST` the intake writes an `own:<day>:<device>:<place>` row in `rate_counts` with each new place it stores, and the scheduled job deletes it with the day's counters. An intake without `RECENT_LIST` has no such mark, and counts each of those reports. The mark is for the UTC day: a report sent after midnight UTC about a place added before it counts in full.

With `RECENT_LIST` the counters are rows in `rate_counts`, one per counter and day. Each counter is counted and checked in one statement that adds one and returns the new count, so a limit holds however requests are timed. When any count is over its limit, the intake takes back what it added for the item and refuses it with `429` and `retry-after` (seconds to midnight UTC). An item is counted on its own device, contributor, key and network counters first and on the app's counter last, so an item refused for its own limits never adds to the count every sender of the app shares. A batch counts the network's and then the app's counters for all its items at once, keeps what fits under each limit for its items, and gives back what they do not use. A network at its limit holds nothing of the app's count, and its items are refused one by one. While a batch is in flight, a `held:` row beside each counter it reserved records what it holds, so a request refused only because batches in flight hold the app's count is asked to wait 60 seconds, not until midnight. When a counter cannot be written, the intake gives back exactly the additions that landed and answers `503` with `retry-after: 60`. Each URLhaus lookup for the links of an item the rules hold counts against a daily cap of 100 for the client network ([limits](limits.md#urlhaus)). An item that is counted but then not stored, because storage failed, has its counts given back. Photo uploads, photo passes and key registrations keep their counts once checked, so a refused or failed upload still counts. A challenge is counted before it is stored. A Play Integrity token is counted before it is sent to Google and given back when Google accepts it or cannot answer, so only refused tokens use up the network's budget, and past it the intake answers `429` without asking Google. Without `RECENT_LIST` the counters are in KV, which reads and then writes each counter, so requests that arrive together can pass a limit by a few. The scheduled job deletes counters from before yesterday.

### Idempotency keys

From SDK 0.21.0, every request carries a key that stays the same each time the SDK sends that item again: in the `Idempotency-Key` header of `POST /v1/feedback` and `POST /v1/photos`, and in `keys` beside `items` in a batch, one different key per item, in order. A key is 16 to 128 letters, digits, `_` and `-`. A malformed key, or a batch whose `keys` don't match its items one for one, answers `400`. A queued item's key is its id in the SDK's queue, which survives restarts. A photo upload's key is a hash of its place, contributor, install and file hashes.

The intake keeps each key per app, with its `202` answer, in `request_keys`, in the same transaction that stores the item. When the same key comes again, for example because the first answer was lost on a weak signal, the intake gives the first answer again and stores and counts nothing. In a batch, only the items not taken before are stored. Two requests with one key at the same moment can't both be stored: the second answers `503`, and the SDK's next try gets the first answer. Refusals are not kept, and neither are owner claims and listings, whose answer holds a token that is never stored.

Keys are kept for 31 days, a day more than the SDK keeps an unsent item by default (`maxQueueAgeMs`). An app that sets a longer `maxQueueAgeMs` can have an item stored twice after 31 days. Without `RECENT_LIST`, keys are ignored.

### Batches

`POST /v1/feedback/batch` takes `{"items": [...], "keys"?: [...]}` with 1 to 50 feedback submissions and one attestation over the whole body. It needs `RECENT_LIST` and answers `404` without it. Each item is taken as `POST /v1/feedback` would take it, in order, and the answer is `200 {"items": [...]}` with each item's own answer in the same order: `{"status": 202, "id", ...}` or `{"status", "error", "details"?}`, with `retry_after` in seconds on a `429`. Owner submissions and photos are refused per item with `type_not_allowed_in_batch`. A bad attestation, a bad app key, a body that is not a batch or is too large, and an app over its daily limit are answered for the whole batch. The accepted items are stored in one transaction, so a storage failure stores none of them and answers `503`.

### Batched inbox writes

With `RECENT_LIST`, the intake queues each stored item in `inbox_queue`, in the same transaction as its send-time decision, and answers `202` once that commits (`503 storage_unavailable` when it can't). Every minute the scheduled job writes up to 200 queued items, at most 2 MiB, to `INBOX_BRANCH` as one commit through the Git Data API: it reads the branch head, creates a tree on it, creates a commit and moves the branch, never by force, starting again from the new head when the branch has moved on. That is three content-creating requests a minute however busy the intake is: up to 200 items a minute, 12,000 an hour, against GitHub's 80 a minute and 500 an hour for one commit per item.

One flush runs at a time, under a 5 minute lease in the `runs` table, and each GitHub call is given 15 seconds. When GitHub refuses a tree, the flush splits the files until it finds the refused ones and writes the others. An item refused 5 times is `stuck`: it waits behind every other item and is tried again once a minute until a person looks at it in `inbox_queue`. While GitHub is down, items wait in the queue. Each failed flush is logged as an error, and so is every tick while the oldest queued item is more than 15 minutes old. Apps are still told their changes are live, so watch for it:

```sh
curl -H "authorization: Bearer <PLACES_TOKEN>" https://<your intake>/v1/health/queue
# {"queued": <count>, "oldest_age_seconds": <seconds or null>, "stale": <true past 15 minutes>, "stuck": <count>}
```

The apply skips, and logs, a pending item whose id is already in `applied/` or `refused/`, so an item written twice is never decided twice. Remove such a file from `pending/` by hand.

Photo uploads are queued the same way: the files go to the pending bucket during the request, the photo's record is queued, and the files are deleted again when the record cannot be queued.

### Starting the apply from the intake

With `RECENT_LIST` and `APPLY_WORKFLOW` set, the scheduled job starts that workflow on `INBOX_BRANCH` once the inbox has had no new write for 2 minutes, or once the oldest write since the last start is 10 minutes old, and at most once every 10 minutes. A flush counts as an inbox write. It uses a token with only `actions: write` on `inbox`. Until the App has that permission, each start fails, is logged as a warning and is tried again the next minute, while feedback still reaches the inbox and the hourly schedule still runs. The job keeps its times in the `runs` table.

### The recent list and recent changes

`GET /v1/places/recent?bbox=<west>,<south>,<east>,<north>` is public and answers `{"places", "changes", "release"?}`: the new places not in the data yet, with their standing, and the recent changes to released places. The box is grown out to whole degrees before the query and the cache, so map views in the same degrees share one cached answer for 30 seconds. Each new place, check, removal report or withdraw is one row written.

The apply workflow keeps the list in step with these routes, each with `authorization: Bearer <PLACES_TOKEN>`. Each answers `401 unauthorised` for a wrong token and `404` without `RECENT_LIST` or `PLACES_TOKEN`.

| Route | Body | What it does | Answer |
|---|---|---|---|
| `POST /v1/places/recent/remove` | `{"ids": [...]}`, 1 to 500 place ids | Marks places written into the data, or withdrawn, with `in_data_at` (the first time only). Each stays on the list for 7 days from then, when the scheduled job deletes it and its evidence. | `{"removed"}` |
| `POST /v1/places/recent/block` | `{"contributors": [...]}`, up to 5,000 `ctr_` ids, `[]` for none | Replaces the block list. A blocked contributor's places leave the list and later ones aren't listed. One taken off the block list is listed again. | `{"blocked"}` |
| `POST /v1/places/recent/trust` | `{"contributors": [...]}`, up to 5,000 `ctr_` ids, `[]` for none | Replaces the trusted list: signed-in contributors the apply trusts from their track record. A trusted contributor's new place, sent signed in, is listed without attestation. | `{"trusted"}` |
| `POST /v1/places/recent/in-data` | `{"ids": [...], "at": "<ISO time>"}`, 1 to 500 feedback ids | Says data `main` holds those items' changes as of `at` (the intake's own time when `at` is later). Each recent change keeps the first time it is told and is deleted 7 days later. | `{"marked"}` |
| `POST /v1/places/recent/overruled` | `{"ids": [...], "refused": [...]}` | Names items the apply decided other than applying them, and among them the ones it refused. Their recent changes leave the list at once and their reports count as held. Only a refused item counts against its contributor's track record. `refused` may be left out. | `{"removed"}` |
| `POST /v1/places/recent/doubt-cases` | `{"cases": [{"place", "fact", "value", "taken_down_at", "feedback_id"}]}`, 1 to 500 | Names facts the apply took down after doubts in the last 90 days, with the value each had, when the doubt that took it down was received (to the second, UTC) and that doubt. The intake opens the same case its own takedowns open, so a later report of the value is decided as a confirmation. A case replaces the one kept for its place and fact only when its takedown is later and that one was not closed after it. | `{"opened"}` |
| `POST /v1/places/recent/freezes` | `{"freezes": [{"place", "fact", "frozen_at", "lifted_at"?}], "complete"?}`, 1 to 500, or 0 to 500 with `"complete": true` | Names each place the apply froze over conflicting values in the last 90 days ([Frozen places](#frozen-places)), the disputed fact and when the freeze started, with `lifted_at` once the reviewer's value for the fact is in the data or the freeze expired. A freeze replaces the one kept for its place when it started no earlier, or when it lifted at or after the kept one started. With `complete`, the list is every freeze the apply holds, and a freeze the intake holds that is not on it lifts once it is a day old. | `{"written", "lifted"}` |

`in-data` and `overruled` skip ids with no recent change, and the apply sends every doubt case and freeze on every run, so sending again changes nothing. A recent change the data never takes leaves the list 7 days after it was accepted.

### Progress

The apply sends each item's progress with the same token: `POST /v1/feedback/progress` with `{"items": [{"id", "state", "reason"?, "by"?, "place"?, "decided_at"?, "in_data_at"?}]}` (1 to 500), answering `{"updated"}`. `state` is `waiting`, `accepted`, `held`, `refused` (with `by`: `rules` or `reviewer`) or `in_data` (with `in_data_at`, the commit time of the last commit on `main` that touched the file the change is in). A record never moves back: `in_data` is final, `refused` changes only to `in_data`, and `in_data_at` keeps the first time sent (the intake's own time when that is later).

The intake writes the first record itself, in the batch that queues an accepted feedback item: `live` when the send-time decision put it live, otherwise `received`, with the `held_reason` when it held it. Owner submissions and photos get none then. `GET /v1/feedback/progress?ids=fb_...,fb_...` (1 to 100 ids) is public, never cached at the edge, and answers `{"items"}` with each id's record, or `{"id", "state": "unknown"}`. The scheduled job deletes records 90 days after they last changed.

### The newest release

After loading the place index, the data release tells the intake its `data_version` with `POST /v1/release`, `{"data_version": "<yyyymmdd>T<hhmmss>Z-<short sha>", "layout_version": <number>?}`, and the same token. The intake keeps the newest it is told in `latest_release`, never going back to an older one, and answers `{"release": {"data_version", "published", "layout_version"?}}`, where `published` is when it was first told. `GET /v1/places/recent` carries the same `release`, so an app with an older release can fetch the new one. It answers `400` for a `data_version` that is not a release name (the short sha in lower-case hex) or is dated more than 7 days ahead of the intake's clock.

### The place index

The same database holds the place index: each released place's facts, who set each one (`fact_sources`) and when (`fact_dates`), filed by whole-degree map cell, so the intake can decide items at send time. The data release loads it after each release (step 9):

- `GET /v1/place-index/cells` answers `{"cells": [{"cell": [<lon>, <lat>], "hash": "<sha256>"}, ...]}` for every cell the intake holds.
- `PUT /v1/place-index` sends only the cells whose hash differs, as NDJSON, gzipped or not, up to 4 MiB. Its first line names the cells the call replaces, `{"cells": [{"cell": [<lon>, <lat>], "hash": "<sha256>" or null}, ...]}` (null for a cell that no longer holds a place), and every other line is a place in one of them, `{"id", "cell", "facts", "fact_sources", "fact_dates"}`. Each call replaces its cells in one transaction and answers `{"cells", "places"}`.

The first load writes about two rows per place, so on the D1 free plan a large index can take more than one day: calls refused past the daily limit fail the upload step, and the next release sends the cells still missing.

### Deciding at send time

With the place index loaded, the intake decides `fact`, `contact`, `doubt` and `clear` reports about a released place, and `new_place` reports, while the app waits. It uses the apply's own rules and then its checks: text checks, link rules, at most 50 live changes a day for each contributor, client network and App Attest key, URLhaus for links, the repeated text check with `VECTORIZE` ([Repeated text](#repeated-text)), and Llama Guard for free text from a contributor without a track record. Llama Guard also reads every review's text: one it calls unsafe (drugs, violence, sexual content) is held as `ai_check` for a person, and one it can't read as `check_unavailable`. When the rules hold an item that would set a link (a place the index does not have yet, an owner's value, a disagreement), its links still go through the link rules and URLhaus: a link that fails is held as `link_check`, and the inbox item records `"links": "passed"` when they pass. The apply sends a held item that sets a link without that record to a person. A `commons_mismatch` report is always held. The answer adds `"state": "live"` or `"state": "held"` with a `held_reason`.

A live fact, contact takedown or doubt takedown is a recent change, listed under `changes` (a takedown has a null `value`). A live new place is listed with its description, fee and contacts. The inbox item records the decision as `intake`, and the apply still writes the data. An attested contact goes live at send time only when the place's own website on record shows it, read for at most 3 seconds (the website check of the apply's contact checks, run from the Worker). Anything else is held as `contact_check`, and the apply run decides it with every contact check. It decides each item again with its own rules, but an item the intake held for a check never goes into the data on its own: one held for `network_reputation` or `repeated_text` goes to the AI reviewer as an `intake_check` case ([The review PR](#the-review-pr)), and one held for `text_check`, `link_check`, `ai_check`, `daily_cap` or `check_unavailable` goes to a person on the review PR. The exception is a fact report held only for `daily_cap` that sets a fact the place has no value for: the apply decides it with its usual rules, as a gap fill or an attested report, and only one that would set a link the intake did not look up goes to a person. A new place past its contributor's first 50 of the day (`NEW_PLACE_DAILY_LIMIT` in `packages/intake/src/recent.ts`) is held as `new_place_cap` in place of the checks, so it takes no live change, and the apply lists it for the AI reviewer as a `new_place_cap` case. A place that is held for another reason too, such as `not_attested` or `implausible_location`, is answered with that reason. An intake without `RECENT_LIST` decides nothing else at send time, but still holds such a place as `new_place_cap`, so the apply does not publish it. A new place held for `daily_cap` (its sender's 50 live changes went to other changes) still has its text checked for repeats and its links looked up, as an item the rules hold does, and the apply lists it as a `new_place_cap` case too when its links passed or it has none ([ADR 0007](adr/0007-new-places-past-the-day-are-held-not-refused.md)).

The database also keeps each contributor's track record, the reports the intake decided in the last 90 days, so later reports about the same place and fact are decided against them, and, for 90 days, each fact doubts took down with the value it had, so two new travellers confirming that value bring it back and a report of another value replaces it.

#### Frozen places

When three or more independent sources send three or more different values for one fact on one place within 24 hours, the place is frozen. A source counts once, with its latest value, so one source changing its mind is not a dispute, and neither is two sources disagreeing, which the disagreement rule sends to a person. While a place is frozen, no fact report, doubt, clear or contact report changes it: the intake holds each as `disputed`, and the apply leaves them waiting in the inbox.

The apply sends the reports in the dispute to the reviewer as one `disputed` case, with the fact, the values (left out for a contact, the address or values with free words, which a person reads in the inbox), the number of sources and when the freeze started (`frozen_at`). The AI reviewer may set the fact to one of those values or the place's current one, dated at the decision, or leave it for a person. A dispute about an owner's value, or on a place with a verified owner, always goes to a person. The freeze lifts once the data holds a value for the disputed fact dated at or after the freeze: the reviewer's decision once the review PR merges, or a person setting the fact on the review PR. Reports of that fact sent before the decision are then refused, and the rest are decided as usual. A person who keeps the place's value sets no date, so a freeze also lifts 14 days after it started (`FREEZE_EXPIRY_DAYS` in `packages/apply/src/review.ts`) when no one has set the fact: reports of the fact sent during the freeze are refused with that reason, other facts change again, and the AI reviewer leaves the `disputed` case, which is closed.

The intake finds a dispute among the reports it decided itself and freezes the place at once, and the apply sends its own freezes, and their lifts, to `POST /v1/places/recent/freezes` on every run, as the full list it holds (`"complete": true`, empty when it holds none). The apply may not see the same dispute, for example when it refused one of the reports, so a freeze the intake found that is not on the apply's full list lifts once it is a day old (`FREEZE_GRACE_MS` in `packages/intake/src/decide.ts`). The `frozen_places` table (migration `0020`) keeps one row a place, and the scheduled job deletes rows 90 days after the freeze. The constants are `DISPUTE_HOURS` and `DISPUTE_SOURCES` in `packages/apply/src/decide.ts`.

### Repeated text

With `VECTORIZE`, the intake checks free text for repeats across sources, after the text checks, the daily cap and URLhaus, and before Llama Guard, since an embedding costs less. The free text is a report's name, description and note (with its contact details removed), the free words of a fact value, such as an opening hours comment or the operator, and a review's text. Texts shorter than 40 characters, such as most names, are not checked.

The text is embedded with Workers AI (`@cf/baai/bge-base-en-v1.5`) and looked up in the index. When texts from at least 3 other sources sent in the last 30 days have a cosine similarity of 0.95 or more, the item is held as `repeated_text`, and the apply sends it to the AI reviewer as an `intake_check` case. A source is the client network the item came from, or its device when the network is not known, as the apply counts sources, so one network repeating itself through many devices counts once. The constants are in `packages/intake/src/repeated.ts`.

The text's vector is then stored with its source and time, whatever the outcome, so the texts of items the rules hold (an unattested report, say) count too. When the rules hold an item, its text is still checked, and a repeat is held as `repeated_text` in place of the rule's reason. A review, which the apply decides, carries `"intake": { "state": "held", "held_reason": "repeated_text" }` in the inbox, and the apply sends it to the AI reviewer when its contributor has a review in the data already, or to a person. Only the vector is stored, never the text. The `text_vectors` table (migration `0018`) keeps each vector's id and time, and the scheduled job deletes vectors older than 30 days, up to 1,000 a minute.

When the embedding or Vectorize fails or takes longer than 2 seconds, an item with free text to check is held as `check_unavailable`, and an item without is not affected.

### Silent drops

Some abuse is dropped silently instead of refused: a request from a key with `requires_human_check` that has no token, or whose token Turnstile refuses or made for another site, body or form, and a request without attestation from a network on the blocklist ([Network reputation](#network-reputation)). The intake answers it exactly as it answers an accepted item from that key, `202` with an id (and, for a report it decides at send time, `held` with `not_attested`, or `unknown_place` for a place it does not know), and writes its progress record as `received`, which never moves on. It stores nothing for the inbox or the recent list, counts nothing as a source, and counts nothing against a daily limit. Text and link refusals stay visible, so an honest traveller can fix what they typed. When Turnstile cannot answer, the intake still answers `503`.

The intake counts silent drops per UTC day and reason (`human_check_required`, `human_check_failed`, `network_reputation`), with no item content, app, device or network. With `RECENT_LIST` they are rows in `silent_drops`, kept 90 days:

```sh
npx wrangler d1 execute RECENT_LIST --remote -c wrangler.deploy.toml \
  --command "SELECT day, reason, count FROM silent_drops ORDER BY day DESC, reason"
```

Without `RECENT_LIST` they are KV keys `silent:<day>:<reason>` in `RATE_LIMIT`, which expire after 90 days. A steady count of `human_check_required` from a website you run usually means its page sends without calling Turnstile.

### Network reputation

With `CROWDSEC_BLOCKLIST_URL` (a variable) and `CROWDSEC_BLOCKLIST_CREDENTIALS` (a secret) set, the intake keeps a copy of a public IP blocklist and looks each feedback request's address up in it, with no outside call per request.

To set it up, subscribe to a blocklist in the CrowdSec Console (the free community blocklist will do), create a **Raw IP List** integration for it with the output format `plain_text`, and note its content URL, `https://admin.api.crowdsec.net/v1/integrations/<integration id>/content`, and its username and password, which the Console shows once. Raise the integration's pull limit to the size of the list, since a pull returns no more than that. Then:

```toml
[vars]
CROWDSEC_BLOCKLIST_URL = "https://admin.api.crowdsec.net/v1/integrations/<integration id>/content"
```

```sh
npx wrangler secret put CROWDSEC_BLOCKLIST_CREDENTIALS -c wrangler.deploy.toml   # username:password
```

The scheduled job fetches the list once a day, `page_size` 100,000 lines a page until a short page (at most 20 pages), and stores it in `RATE_LIMIT` under `reputation:ranges` as sorted, merged ranges, IPv4 and IPv6 apart, with `reputation:state` saying when it was fetched. Each line is an address or a CIDR range; other lines are left out and logged. A fetch that fails, times out or finds no address at all is logged and tried again an hour later, and the last good list is used meanwhile. Each Worker reads the stored list at most once every 5 minutes, so a new list takes up to 5 minutes to reach every request. The first fetch runs on the scheduled job's first minute after the variables are set, and one that fails is tried again 5 minutes later. Until a list exists every address is unknown, not clear: attested items are held as `check_unavailable`, and items without attestation are taken as they would be with no list, never dropped for it.

What a listed address does:

- A feedback item from a key without `requires_attestation`, including a key with `requires_human_check`, is dropped silently ([Silent drops](#silent-drops)) with the reason `network_reputation`, before its human check is sent to Turnstile.
- An attested item is never dropped, since a mobile carrier's shared address may be listed for someone else's abuse. Every report, review and check carries `"intake": {"state": "held", "held_reason": "network_reputation"}` in the inbox, and a report the intake decides at send time is answered `held` with that reason. The apply sends a fact, a review, a closure, a reopening and a check to the AI reviewer as an `intake_check` case, and a name, kind or location change with `held_for` on its `place_change` case: a fact or a review waits on the review PR, and a closure, a reopening or a check counts for nothing until the reviewer approves it. A doubt, a clear, a contact report or a new place takes nothing down and lists nothing on its own, and a person decides it. A value the owner set, or a place with a verified owner, still goes to a person.
- When the stored list cannot be read, or before the first list, the same items are held as `check_unavailable` instead, and a person decides them.

Owner requests, photo uploads and the attestation routes are not looked up.

### The AI reviewer

The AI reviewer runs from the scheduled job, at most once every 10 minutes, on the held cases in the open `feedback/review` PR. It needs all of these:

- `AI_REVIEWER = "on"`, the `AI` binding and `RECENT_LIST`;
- `DATA_REPO` set to the data repository (`<owner>/data`);
- `REVIEW_BOT_LOGINS` set to the bot logins whose PR comments count, comma separated: `<app slug>[bot]` for the apply's App and for the intake's (often one App does both);
- the intake's App installed on `data` in the same installation as `inbox`, so `GH_INSTALLATION_ID` stays the same, with **Pull requests: Read and write**. Its token has only `contents: write` and `pull_requests: write` on `data`.

It reads the `held-case` lines in the PR body and in comments from those bot logins and from the repository's owners, members and collaborators, never from anyone else, other GitHub Apps included. The rules settle what they can first, without the model: a contact or description that waits in the inbox, a new place's note, a place with a verified owner or a contact the owner set, a blocked contributor, a contact taken down after a `spam` report, a doubted fact the owner set or that came from OSM, a case the apply's rules closed and a case that is out of date are all left to a person. So are a traveller's name, kind or location change to an owner's value, a move of more than 500 m, a new name that matches neither the OSM name it replaces nor the title or a heading of the place's own website, and a change of kind to `national_park_campsite` or `state_forest_campsite` on a place whose `protected_area` fact does not name a National Park or a State Forest (`AREA_KINDS` in `packages/apply/src/review.ts`). The data keeps OSM's name only while a record's name follows OSM: once a traveller, an owner or a contribution sets it, the OSM sync stops refreshing it and no other file holds OSM's name, so such a name is checked against the website alone. For a name change the reviewer fetches the website on record once (8 seconds and 200 KB at most, never following a redirect to another host); a site it can't read confirms nothing, so the case goes to a person. Names are compared without case, accents or punctuation, and a website confirms a name it shows whole in its title or an `h1` to `h3` heading.

It asks the model (`REVIEW_MODEL`, by default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`) about up to 5 of the rest a run. It takes `new_place_cap` cases one per contributor before a second from any, and gives them the last of the 5 only when no case of another kind after them needs the model (`fairOrder` in `packages/intake/src/reviewer.ts`), so one contributor's long day does not hold up other cases. Each case allows only its own decisions:

| Case | Decisions |
|---|---|
| `duplicate`, `unattested_place`, `new_place_cap` | `approve`, `merge`, `take_down`, `leave` |
| `hidden`, `first_place`, `implausible_location` | `approve`, `take_down`, `leave` |
| `contact_withdrawn` | `restore`, `leave` |
| `fact_doubted`, taken down | `restore`, `keep_down`, `leave` |
| `fact_doubted`, still on the place | `dismiss`, `leave` |
| `commons_mismatch`, `contact_check` | `confirm`, `dismiss`, `leave` |
| `place_change` | `approve`, `revert`, `leave` |
| `disputed` | `confirm` (with one of the values), `leave` |
| `intake_check` of a fact | `confirm`, `dismiss`, `leave` |
| `intake_check` of a review | `approve`, `leave` |
| `intake_check` of a status report or check | `approve`, `dismiss`, `leave` |
| `unconfirmed_fact` | `confirm`, `dismiss`, `leave` |
| `contacts`, `description`, `note`, `vehicle_access_candidate` | `leave` |

The table is `allowedDecisions` in `packages/apply/src/review.ts`. `merge` on an `unattested_place` or a `new_place_cap` case names one of its candidates as `target`.

On an `intake_check` case the model reads why the intake held the item (`held_for`) and the item: a fact the place shows now with the value it had before, a review's stars and text as the review branch has them (a review that is not there goes to a person), or what a status report or check says. `confirm` keeps a fact and `dismiss` puts back the value before. `approve` keeps a review, and lets a status report or check count from the next apply run, which then sets the status as the report would have when it came, unless something since undid it. `dismiss` on a status report means it never counts. The model is told to approve a review unless it reads as spam or advertising, or contains drugs, violence, bad language or sexual content, which it leaves for a person: tone, star rating, a short text or a contributor's first review are not reasons to leave. A fact that fills a blank (no value before) is confirmed unless it reads as spam or is impossible for the place, since travellers can report a wrong value. A change to a value the place already had is weighed as before.

On an `unconfirmed_fact` case the model reads the reported value, the place's current value and where it came from (with OSM's value when it came from OSM), how many doubts answered No to it, and the title, description and text of the place's own website on record, read with the Overture reviewer's limits (8 seconds, 200 KB, redirects only on the same host). It writes nothing to the review branch: the next apply run puts a confirmed value in the data and refuses a dismissed report. A value on a place with a verified owner, a fact the owner set, a value with free words (not in the case) and a website that reads like instructions to a reviewer are left to a person. A value for a fact the place has no value for, with no doubts, is confirmed unless it reads as spam, is impossible for the place or the website clearly contradicts it. A value that would change the place's value, or that travellers doubted, is confirmed only when it is believable and nothing speaks against it. It needs no other setting.

On a `contact_check` case the model reads the reported contact on the place, the checks it failed and what they found. `confirm` keeps the contact the review PR set, and `dismiss` puts back the value the place had before, or takes the contact off when it had none. A contact on a place with a verified owner, or one the owner set, is left to a person.

A `place_change` is on the place in the PR already: `approve` keeps it and writes nothing, and `revert` puts the earlier name, kind or location back with its source and date. For a change of kind the model reads both kinds' labels from the data repository's `schema/kinds.json` and the place's facts, `protected_area` and `operator` among them, and is told what the camping kinds mean: `national_park_campsite` only inside a national park, `reserve_campsite` for a conservation park, a nature or regional reserve, a regional park or a state conservation area, `state_forest_campsite` only in a state forest, and `caravan_park` for a commercial holiday or caravan park with powered sites. It approves a kind change only when that evidence supports it. An answer the model isn't sure of, or one that can't be read, is `leave`. A model call that fails or takes longer than 30 seconds is logged, and the run goes on to the next case. The case is asked about again next run. Its failure counts in the `review_failures` table only when another model call in the same run answered, so an outage counts nothing, or when it was the run's only model call and its last counted failure was at least 30 minutes earlier. Once a case has 3 counted failures it is `leave`, for a person, so a lone case is left only after its failures span at least an hour. The decisions that change a place go to `feedback/review` as one commit at the end of the run, through the Git Data API, with the reviewer (`ai:<model>`) and each reason in the message. A file another writer changed on the branch since the run read it is left out with its decisions, which are decided again next run. Each run adds one comment with a `review-decision` line per decision that landed. A case with a decision is not asked about again. A person can reverse any decision on the PR before merging it.

#### The second stage

With the secret `ANTHROPIC_API_KEY` set, a case the first model is unsure of is asked again of Claude Haiku 5.5 (`claude-haiku-5-5`) on Anthropic's API, with the same instructions, case and allowed decisions. The first model is unsure when it answers `leave`, isn't sure, gives a decision the case doesn't allow or gives an answer that can't be read. A case the first model is sure of is never sent, and neither is a case the rules leave to a person, such as an owner's value or a place with a verified owner. The second model's sure decision is recorded and committed under its own name, `ai:claude-haiku-5-5`. A case both models are unsure of is `leave`, for a person.

```sh
npx wrangler secret put ANTHROPIC_API_KEY -c wrangler.deploy.toml
```

Each answer's cost is worked out from the token usage it reports and Claude Haiku 5.5's published prices, and added to the month's total in the `ai_spend` table (migration `0017`), by calendar month in UTC, so each month starts from nothing. `SECOND_REVIEW_CAP_USD`, under `[vars]`, is the monthly cap in US dollars, 20 when it is left out. The second model is asked only while the month's total is under the cap, so the last answer of a month can take it a little over. Once the cap is reached, a case the first model is unsure of is `leave` with `held: "ai_cap"` on its `review-decision` line, and its items' progress says `held` with `held_reason: "ai_cap"`. A second model call that fails or takes longer than 30 seconds, and a month's total that can't be read or written, leave the case for a person too. Without the key the stage is off and those cases go to a person, as before.

## The apply workflow

### The review PR

Each run keeps up to two PRs open on `data`:

- `feedback/auto`: changes from the automatic rules, new places included. It merges itself once CI passes. Without **Allow auto-merge** or a required check, the run says on the PR that it needs merging by hand and shows an error annotation, without failing.
- `feedback/review`: held cases, location changes, contact changes that need a person, owner claims and other reports, labelled `needs-review`. Edit the files on the branch if needed, then merge it, or close it to refuse them. Each run merges the base branch into the open PR's branch, and merges place records key by key, so a fact added on each branch to one place is no conflict. When both branches changed one key of a record, the run leaves the branch as it is and the PR shows the conflict: resolve it by hand before merging.

When a PR from either branch is already open, later runs add a commit and a comment to it. Each run reads the PR's state again just before and just after it pushes: when the PR was merged or closed during the run, the run's commit goes on `main` as it is then, for a new PR, or is left out when `main` already holds it. Once it is merged or closed, the next run starts the branch again from `main`. With nothing to do the workflow ends without changes.

The review PR text stays under GitHub's limit for a body or comment. Each run sends at most 20 owner claims and listings, oldest first, and the rest wait in `pending/` for the next run. Held and closed case lines that do not fit in the body or comment follow, in order, in more comments from the bot. Change lines that still do not fit are counted, and every change is in the run's job summary. When GitHub refuses a PR or a PR text anyway, the run shows an error annotation and still records its other inbox moves, but the items that PR was to carry go back to `pending/` for a later run: for the review PR the owner claims and every item for a person, and for the automatic PR the items behind its changes. The run reads every comment on a PR, 100 at a time, and stops with an error on a PR with more than 3,000.

A run that stops after it published its automatic changes, before it recorded its inbox moves, is repeated by the next run with the same items. A doubt or contact takedown that run made is found in the data's history and decided the same way again, with its held case listed again, never refused.

The workflow reads the recent bot PRs and their comments through GitHub's GraphQL API, which gives each author's account type. A PR or comment counts as the bot's only when its author is an account of type Bot with the bot App's login: a person's account with the same name never counts.

The review PR body lists every held case under "Held cases", one line each: `- held-case` and a JSON object with `case` (`duplicate`, `hidden`, `contacts`, `description`, `first_place`, `contact_withdrawn`, `fact_doubted`, `commons_mismatch`, `contact_check`, `implausible_location`, `note`, `place_change`, `disputed`, `unattested_place`, `new_place_cap`, `intake_check` or `unconfirmed_fact`), `place`, `standing` (left out for a place travellers did not add), `location`, `kind`, the case's details (`duplicate_of` and `distance_m`, `reports` and `reasons` or `blocked`, the facts left off in `contacts`, which may include `address`, the text check a description failed in `problem`, the `contributor`) and the `feedback` ids to read in the inbox. A `place_change` case is a traveller's name, kind or location report on a place, with the edit already in the PR: `change` (`name`, `kind` or `location`), the value it replaces in `from` (with `from_group` for a kind), the new value in `to`, where the old value came from and when in `from_source` and `from_date`, and for a move `distance_m`, and `held_for` when the intake held the report for its network or repeated text. A name that fails the text checks, and a location report without a new location, are not listed: a person reads them in the inbox. A `note` case is a new place whose traveller wrote a note, which may hold something the form had no field for: read it in the inbox item and add what it says to the place, or to the record it was merged into, by hand. A triage agent, a bot or the AI reviewer can read these lines instead of the prose.

- A `contact_withdrawn` case is a contact taken off a place after reports from two sources within 90 days, one of them attested. It carries `fact`, `value` and `reasons`. `value` is the place's own published contact, not something a traveller sent, so it is in the PR body. The contact is already off the place through `feedback/auto`. To restore it, set `facts.<fact>` back to `value` on the place in the review PR. Reports sent before the takedown no longer count against it.
- A `contact_check` case is a traveller's contact that failed the automatic contact checks (`--contact-checks`). It carries `fact`, `checks` (the checks it failed: `website`, `domain_age` or `address`), `problem` (what they found, never the reported value) and `value`, what the place published before, when it had one. The reported contact is set on the place in the review PR. To refuse it, set `facts.<fact>` back to `value`, or remove it when there is no `value`.
- An `implausible_location` case is a new place the map data puts in the water, on a major road's carriageway or inside a building ([Plausible locations](#plausible-locations)). It carries `hit` and `problem`, and the place is drafted with standing `held`. To keep it, set `standing` to `shown`, after moving its `location` if the pin is in the wrong spot.
- An `unattested_place` case is a new place from an install without attestation that passed the plausibility check, is not a possible duplicate (a place within 150 m in its group is a `duplicate` case instead), has a contributor, and whose name, note, description and contacts pass the text and link checks, with no hold from the intake's own checks. It carries `candidates`: up to three places in its group within 500 m, nearest first, each with `distance_m`. The place is drafted with standing `held`. The AI reviewer may approve it (standing `shown`), merge it into one of the candidates (never into a place with a verified owner, a pair on `moderation/distinct_places.json` or a pair across a major road, and without road data only the same name less than 25 m apart), or take it down. One it is unsure of goes to the second stage when there is one, then to a person. To keep it by hand, set `standing` to `shown`. The constants are `CANDIDATE_DISTANCE_M` and `MAX_CANDIDATES` in `packages/apply/src/review.ts`.
- A `new_place_cap` case is a new place that would otherwise be published, which the intake held as `new_place_cap` because its contributor had already added 50 new places that UTC day, or held only for `daily_cap` because its sender had made 50 live changes. Before a reviewer sees it, the intake checked its sender against the block list and its attestation, its location against the map data, its text for repeats, and its links with the link rules and URLhaus, each check that the intake has set up. The apply checked its name, note and description with the text checks, its contacts with the link rules, its location again, and nearby places for a duplicate. Llama Guard has not read its text. It carries `candidates` and `sender`, a label for its contributor that is random each run, so the PR never shows the contributor id and the cases can't be joined across PRs or with `first_place` lines. The place is drafted with standing `held`, and the AI reviewer and a person decide it as they do an `unattested_place` case. A place with a verified owner goes to a person.
- An `intake_check` case is an item the intake held for `network_reputation` or `repeated_text` (`held_for`), for the AI reviewer. `about` is `fact` (with `fact`, and `value`, what the place had before, if anything: the reported value is set on the place in the review PR), `review` (with `review`, its id: the review is in the PR's review file), or `status` (with `says`: `closed`, `reopened`, `there` or `gone`: the report or check changes nothing until a reviewer approves it). To refuse a fact by hand, set `facts.<fact>` back to `value`, or remove it when there is no `value`.
- An `unconfirmed_fact` case is a fact report without attestation (a website's human-checked report, or an app key without attestation) that has waited 7 days for a second source (`UNCONFIRMED_AFTER_DAYS` in `packages/apply/src/review.ts`), or that a doubt from another source answered No to, with no other source sending a different value within 90 days. One case lists every waiting report of one value for one place and fact. It carries `fact`, `value` (the reported value, left out when it holds free words, which a person reads in the inbox), `from_source` (where the place's current value came from, when it has one) and `doubts` (the doubts against it, by feedback id). The value is not on the place. The reports stay in `pending/`: the next run puts a value the AI reviewer confirmed in the data and refuses a report it dismissed, and sets one it left on the place in its review PR for a person. A confirmed value goes to a person the same way when, since the case was listed, the owner set the fact, another source reported a different value or a traveller doubted it, and doubts from two sources refuse the report whatever the reviewer decided. The PR lists each case with a note line, though no file changes. A report nobody decides is still refused 90 days after it arrived. A contact or the address is never listed: it waits for a second device as before.
- A `disputed` case is a frozen place ([Frozen places](#frozen-places)), with `fact`, `values`, `sources` and `frozen_at`.
- A `fact_doubted` case is a fact travellers say is wrong without giving the right value. It carries `fact`, `value` (what the place published), `taken_down`, `sources` (the travellers doubting it) and the `doubts` and `confirmations` weighed, by feedback id. With `taken_down`, the fact is already off the place through `feedback/auto`, and to restore it you set `facts.<fact>` back to `value` in the review PR. Without it the fact stays: only one traveller doubts it, no doubt was attested, as many travellers confirm it, or it came from OSM or the owner. Doubt notes stay in the inbox. Two new travellers confirming the value after a takedown (one attested, neither of them a traveller who reported the value before, and more than any doubts since) restore it, and a new value replaces it. Either way the review PR lists a `- closed-case` line under "Closed cases" with `case`, `place`, `fact`, `settles` (`restored` or `replaced`) and `feedback`, which closes the earlier `fact_doubted` cases for that place and fact.

### New places

New places are written with their `standing` from the SDK's `newPlaceStanding`. A `shown` or `confirmed` place goes on `feedback/auto` when its report was attested, has a contributor and its note passes the SDK's text checks, as the intake requires to list it. Checks, `remove` reports and the adder's `withdraw` on a place added in the last 90 days work its standing out again: reports from two devices on two client networks (three once confirmed) set it to `hidden`, and a place withdrawn within 24 hours is not written, or its record is deleted. A place within 150 m of another in the same group, a place hidden before it was published, a place in the water, on a major road or inside a building ([Plausible locations](#plausible-locations)) and a place the intake would not list are drafted on `feedback/review` with standing `held` or `hidden`. A place kept off the list only for want of attestation, which passes those checks, is listed as an `unattested_place` case for the AI reviewer, and so is a place kept off it only because the intake held it as `new_place_cap` or `daily_cap`, as a `new_place_cap` case. A person decides the rest: set `standing` to `shown` to publish it, or close the PR. A published new place carries its description, fee, contacts and address. A contact or address that fails the SDK's `contactProblem` link checks, or a description that fails the text checks, stays in the inbox for a person.

Reports set a place's `standing` again on later runs unless a person's decision is on its record. To restore a hidden place, set `"standing": "shown"` and `"moderator": {"action": "restore", "at": "<now>"}` on the record, on the review PR or in a PR to `main`. Reports up to `at` no longer count. To hide one, set `"standing": "hidden"` and `"moderator": {"action": "hide", "at": "<now>"}`: it stays hidden whatever travellers send. `at` is a UTC time such as `2026-11-03T09:00:00Z` or a day such as `2026-11-03`. Only the latest decision is kept. The note on a place hidden before it was published gives the line to paste.

### Source links

A fact report may carry a source link (`report.source`) on a `.gov.au` host or the host of the place's website in the data. Each run fetches the linked pages of the fact reports in `pending/`, at most four at a time and for at most 2 minutes, with the safeguards of the owner proof check: https on a public host only, every address checked before connecting, a 10 second timeout, 2 MB at most and three redirects, each checked against the host rule again. A value the page shows counts as a second source, and the run's PR and the item's reason name it as `source_link`. A page that cannot be read confirms nothing, and the item is tried again next run. It needs no secret or binding, only the network access the workflow already has for proof pages. The intake checks the host against its place index (`RECENT_LIST`) at send time; without the index it leaves the host to the run.

### What the workflow tells the intake

With `intake-url` set, each run passes `--main <checkout of data main> --intake <intake URL>` and the `places-token` secret to `ocdb-apply`. The run then:

- takes new places off the recent list once the PR that writes them has merged, and withdrawn ones at once;
- sends the contributors in `moderation/blocked_contributors.json` on `main` as the block list;
- sends the contributors trusted from their track record in the inbox's `trust/contributors.json`, less blocked ones, as the trusted list;
- sends every freeze it holds, as the full list ([Frozen places](#frozen-places));
- sends the ids of the items it decided other than applying them, and of the fact and contact reports applied in the last 90 days whose change `main` now holds;
- sends the progress of every item from the last 90 days whose progress changed since the last send.

`main` is checked out before the run, so a change counts as in the data only at the first run after its PR merged. Each change in the data is dated by the last commit on `main` that touched its file (the place file, the place's review file or the do-not-match file), so the workflow fetches the last 14 days of `main`'s history. A file last changed before then is dated by `main`'s last commit. The inbox keeps the state last sent for each item in `progress/sent.json`, so a failed send goes again next run. It also keeps each signed-in contributor's track record in `trust/contributors.json`: their edits other sources confirmed, and when an upheld doubt last withdrew their trust. It ties feedback ids to contributors, so the inbox stays private. A file that is not valid JSON stops the run until a person fixes it from its git history. An item last sent `in_data` or `refused` is final and not sent again, and the first run after 00:00 UTC each Monday sends every item of the 90 days.

The workflow reads the 100 most recent `feedback/review` and `feedback/auto` PRs before it checks out `main`. A held change counts as refused by a reviewer when a merged or closed review PR names it, no open review PR names it and `main` lacks it. An applied change counts the same way when a closed automatic PR names it and no open one does. A call that fails is logged and the run goes on.

The rules read the 30 most recent review PRs too, for what reviewers decided:

- The AI reviewer's `review-decision` lines, in comments from the bot App or the App `reviewer-login` names, on open and merged PRs (a closed one sets its decisions aside), each matched to a held case the same PR lists. An item it approved on an `intake_check` case counts from that run. A doubt it upheld withdraws trust from the signed-in contributor whose edit it was about: `keep_down` of a doubted fact, `dismiss` of a `contact_check` or of an `intake_check` fact, `revert` of a `place_change`, and `take_down` of a new place, which withdraws trust from its sender, never from the travellers who reported it.
- A person's decisions, where the data shows them: a signed-in contributor's fact report or new place held for review, named on a merged review PR and on no open one, whose value the place lacks with no date from that run or later (or a new place not in the data, or hidden), withdraws its sender's trust. A person who edits a value on the PR to another, closes a PR without merging it, or turns down a review, a closure or a check leaves nothing the run can tell apart from other changes, so those withdraw nothing.

Trust counts only confirmations this run applied, from an attested or signed-in item, never through a human check, and from another device, client network and contributor than the edit's own.

### Evidence of closure from OSM

The run reads the data checkout's `osm/history.ndjson`, which the data repository's nightly sync writes with `--osm-history` for objects that left its extract. A place a traveller reported closed whose OSM object is still in OSM, with a `disused:` or `abandoned:` tag in a version newer than the one the record follows, counts that as a second source for the closure. Other lifecycle prefixes (`was:`, `demolished:` and the like) and deleted objects stay with a person through the sync report. Without the file, OSM gives no evidence.

### Other workflow inputs

- `recent-places-url`: an intake's base URL. Each run passes `--recent-places <url>` and reads that intake's public `GET /v1/places/recent`. Feedback about a new place on that list that is not in the data yet waits in `pending/` instead of being refused, and while the list can't be read, all feedback about places not in the data waits. An app's own photo inbox needs this ([photos.md](photos.md)).
- `dns-resolver`: a DNS over HTTPS endpoint that answers in JSON (`application/dns-json`), such as Cloudflare's `https://cloudflare-dns.com/dns-query`. Each run passes `--dns-resolver <url>` and looks up the website domain (its host without `www.`) of each place a traveller reported closed in the last 90 days that its owner does not manage, one lookup per domain, each given 5 seconds. NXDOMAIN on two runs at least a day apart counts as a second source for the closure. The time of the first NXDOMAIN is kept in the inbox at `evidence/nxdomain.json`, and dropped when the domain is found again or 90 days later. An HTTP error, a timeout or any other DNS answer leaves it as it is and never counts. No key is needed. Off when empty.
- `release-workflow`: the data repository's release workflow file (`release.yml`), which must run on `workflow_dispatch`. A run that opened or added to `feedback/auto` waits up to 10 minutes for it to merge, then starts the release on `data-base-branch`. A PR without auto-merge, one still waiting after 10 minutes, a missing Actions permission or a failed start leaves the change to the release's schedule, with a notice or warning, and never fails the run.
- `claim-reviewers`: the GitHub logins of the people who approve owner claims, separated by commas (`octocat,hubot`). A run that sends owner claims or listings to the review PR adds a comment that mentions them, so GitHub notifies each one. Without it nobody is told: the claims show only as the PR's `owner-claim` label, and a claim with no decision within 60 days is refused. A name that is not a GitHub login is skipped with a warning.
- `places-repository`, `photo-licence`, `hold-first-photo`, `review-preview-url` and the `review-preview-secret` secret: for an app's photo service ([photos.md](photos.md)).
- `second-source.yml` is a separate reusable workflow that looks for a second source for what the run applied, and only records what it finds: see [second-source.md](second-source.md). The apply workflow's `inbox-changed` output says when to start it.
- `contact-checks` (default `false`, so the layer is off until it is asked for; the example inbox workflow sets it to `true`): each run passes `--contact-checks`, which runs the automatic contact checks on each contact fact report before the rules decide it. The checks read the place's own website on record (its home page and up to 3 contact pages it links to, over https, 10 seconds a check, and never a [listing site](second-source.md#sites-that-are-never-read)) for the reported phone, email or social link; look up a reported website's or email's domain through RDAP, using IANA's bootstrap file (`https://data.iana.org/rdap/dns.json`), and fail a domain registered in the last 90 days; and fail an address whose `state`, or the state its `postcode` belongs to, is not where the place is, allowing about 30 km either side of a border. There is no geocoder, so the address check catches an address in another part of the country, not one in the next town. A registry that gives no registration date (the .au registry gives only when the domain last changed) passes a domain unchanged for 90 days and fails one changed since, and `.gov.au` and `.edu.au` domains pass without a lookup. Any failure, timeout or unreadable answer holds the contact for the AI reviewer as a `contact_check` case. A contact that passes them all follows the two-source rule: attested, it applies at once, and without attestation it waits in `pending/` for a second device to agree. Checks that do not finish within 3 minutes for the run leave their contacts in `pending/` for the next run. With `false`, an attested contact applies at once and one without attestation goes to a person, as before, and the run makes no outside lookups.
- `geometry-asset`, `land-mask-asset` and `buildings-asset`: file names among the assets of the data repository's release named by `geometry-release` (the latest release when empty), for the geometry sidecar, the land mask and the building footprints ([Plausible locations](#plausible-locations)). Each run downloads the ones given with the data token, unpacks a name ending in `.gz`, and passes `--geometry`, `--land-mask` and `--buildings`. A name with a `/` in it, or a download that fails, leaves that layer off with a warning: its check passes and the run logs it. Each is off when empty, so the data repository only has to publish the files.
- `reviewer-login`: the AI reviewer's GitHub App slug, when it is not the bot App that runs the workflow. Each run passes `--reviewer-login`, so its `review-decision` comments count (above). Off when empty: only the bot App's comments count.
- `data-repository-name` (default `data`) and `data-base-branch` (default `main`).

### Running the apply script locally

With `inbox` and `data` checked out next to this repository, from its root:

```sh
npm run build
node packages/apply/dist/cli.js --inbox ../inbox --data ../data \
  --auto-pr-body auto.md --review-pr-body review.md --summary summary.json
```

Without `--review-data`, automatic and review changes land in the same checkout. It changes files in both checkouts and commits nothing, so you can read the diff before deciding what to do with it.

### Plausible locations

A new place is held as `implausible_location` when the map data puts it:

- in the sea or a lake, more than 25 m from the shore, unless it is a `boat_ramp`, `swimming_spot` or `ferry_terminal`;
- within 6 m of a major road's centre line, on its carriageway;
- inside a building footprint, when its kind is open ground: `free_camp`, `national_park_campsite`, `state_forest_campsite`, `reserve_campsite`, `rest_area`, `dump_point`, `drinking_water_point`, `picnic_site`, `long_vehicle_parking`, `lookout`, `swimming_spot`, `boat_ramp` or `recreation_area`. A caravan park, a toilet block or a fuel station may be a building, or be pinned on its office.

The apply drafts it on `feedback/review` with standing `held` and lists an `implausible_location` case with `hit` (`water`, `road`, `building`, or `intake` when only the intake's answer says so) and `problem` (such as `in the sea`). The AI reviewer may approve it (standing `shown`) or take it down, and leaves a real place pinned in the wrong spot to a person, who can move it. Remoteness is never a reason: a point with no water, road or building near it passes. The rules and constants are in `packages/apply/src/plausible.ts`.

Every part of the check is optional. Missing data makes that part pass, never hold, and is logged: the apply logs the layers it was not given, and the intake logs a new place it decided without `PLACE_GEOMETRY`. A tile the intake cannot read holds the place as `check_unavailable`, for the apply to decide.

#### The geometry files

The data repository builds the geometry from OSM. Each file is JSON lines, one object per line, with coordinates as `[lon, lat]` in WGS 84, to 6 decimal places. Polygons are written as the geometry sidecar writes an area: a list of polygons, each an outer ring followed by its holes, each ring closed. Lines of another kind, and lines that do not parse, are skipped.

Water (`--land-mask`), one line per polygon piece:

```json
{"polygons":[[[[151.1,-33.1],[151.2,-33.1],[151.2,-33.0],[151.1,-33.0],[151.1,-33.1]]]],"water":"sea"}
{"name":"Example Lake","polygons":[[[[151.0,-33.05],[151.02,-33.05],[151.02,-33.03],[151.0,-33.03],[151.0,-33.05]]]],"water":"lake"}
```

- `water` is `sea` or `lake`, and `name`, for a lake, is optional.
- The sea is the water side of `natural=coastline`, the same polygons as the OSM water polygons built from it, cut along the 0.1 degree grid (every 0.1 degree of latitude and longitude) so no piece is larger than a grid square. Any water counts in the shore test, so the cut edges are never taken for a shore.
- A lake is `natural=water` (closed ways and multipolygons) of at least 1 hectare, leaving out `water=river`, `canal`, `stream`, `ditch`, `drain` and `wastewater`, cut along the same grid.
- Simplify to about 5 m, keeping the topology.

Buildings (`--buildings`), one line per footprint:

```json
{"building":"way/42","polygons":[[[[151.05,-33.02],[151.0503,-33.02],[151.0503,-33.0197],[151.05,-33.0197],[151.05,-33.02]]]]}
```

- `building` is the OSM object, `way/<id>` or `relation/<id>`.
- Every `building=*` area, leaving out `building=no`, `roof`, `carport`, `shelter`, `ruins` and `construction`, and anything also tagged `amenity=shelter` or `tourism=*`.

Major roads are the geometry sidecar's own road lines (`{"road": <way id>, "highway": ..., "name": ..., "ref": ..., "coords": [[lon, lat], ...]}`), read from `--geometry`. The sidecar keeps only road pieces within about a kilometre of a place in the data, so a new place far from any other is checked against roads only when the data repository writes every major road, which it should do in a separate file in the same format.

The test fixture in `packages/apply/test/fixtures/place-geometry` has a lake with an island, the sea in two pieces, a building and a trunk road.

#### The apply

```sh
node packages/apply/dist/cli.js ... --land-mask water.ndjson --buildings buildings.ndjson --geometry geometry.ndjson
```

The run reads the files only when it has a new place to decide, line by line, and keeps only the shapes within 200 m of one, so the files can be as large as the country needs.

#### The intake

The intake reads tiles from an R2 bucket bound as `PLACE_GEOMETRY`, one tile of each layer per new place:

| Key | Holds | Tile |
| --- | --- | --- |
| `water/<row>/<col>.ndjson` | water lines | 0.1 degree |
| `roads/<row>/<col>.ndjson` | road lines | 0.1 degree |
| `buildings/<row>/<col>.ndjson` | building lines | 0.01 degree |

`row` is `floor(lat * n)` and `col` is `floor(lon * n)`, with `n` 10 for a 0.1 degree tile and 100 for a 0.01 degree tile, worked in double precision (Python's `math.floor(lat * 10)` gives the same answer as the Worker). A tile holds every line whose shape comes within 100 m of the tile, so a point near a tile's edge finds the shore, road or building just over it. `tileKeys` in `packages/intake/src/place-geometry.ts` gives the tiles a shape belongs in. A tile with nothing in it is not uploaded: a missing tile means nothing of that layer is there. A tile over 4 MiB is not read, and that layer passes there and is logged, so the data repository keeps every tile under that size (for buildings, by leaving out the smallest footprints in that tile first).

```toml
[[r2_buckets]]
binding = "PLACE_GEOMETRY"
bucket_name = "<your place geometry bucket>"
```

#### Sizes for Australia

These are estimates, to be checked against the first build:

- Water: the coastline and its islands, about 60,000 km, and lakes over 1 hectare, simplified to 5 m, come to roughly 100 to 150 MB of lines (30 to 40 MB compressed). About 140,000 0.1 degree squares cover Australia's waters and the mainland, so roughly 90,000 water tiles, most of them a single square of open sea under 200 bytes, and coastal tiles averaging tens of kilobytes.
- Buildings: OSM has several million building footprints in Australia, roughly 500 MB to 1 GB of lines. As 0.01 degree tiles, a dense suburb holds a few thousand footprints, a few hundred kilobytes.
- Major roads: every motorway, trunk, primary and secondary road, about 50 to 100 MB of lines, mostly small 0.1 degree tiles.

None of these fits in a Worker's 128 MB of memory as a whole, so the intake reads only tiles. The apply reads the whole files, keeping only what is near its new places, and so has no limit. Without the bucket, the apply alone checks new places, at its next run.

## Moving an old intake off RECENT_PLACES

Intakes set up before the recent list moved to D1 kept it in a `RECENT_PLACES` KV namespace, which the current intake no longer reads. The command that copied it into D1 was removed after [`db7fc14`](https://github.com/opencampingdb/feedback-engine/tree/db7fc145aa4e00549dcb168aaac11bd3003b82f8). To move such an intake, check out that commit (`git checkout db7fc14 && npm ci`) and follow steps 1 to 4 of [its guide](https://github.com/opencampingdb/feedback-engine/blob/db7fc145aa4e00549dcb168aaac11bd3003b82f8/docs/self-hosting.md#moving-the-recent-list-from-kv-to-d1). Where it says to regenerate `wrangler.deploy.toml`, add the `RECENT_LIST` block to your existing copy by hand instead, so you keep your hand-set values.

A week later, once the recent list has served from D1 without trouble, clear the namespace and remove the binding. List what is left first:

```sh
npx wrangler kv key list --namespace-id <RECENT_PLACES namespace id> --prefix np: --remote > recent-places-keys.json
```

If the list is not empty (`[]`), delete those keys, then the block list key:

```sh
npx wrangler kv bulk delete recent-places-keys.json --namespace-id <RECENT_PLACES namespace id> --remote
rm recent-places-keys.json
npx wrangler kv key delete blocked:contributors --namespace-id <RECENT_PLACES namespace id> --remote
```

Take the binding out of your deploy copy by editing it, and deploy from a checkout of the release you already run, so only the binding changes:

```sh
cp wrangler.deploy.toml wrangler.deploy.toml.bak
# delete the [[kv_namespaces]] block whose binding is "RECENT_PLACES"
diff wrangler.deploy.toml.bak wrangler.deploy.toml
npx wrangler deploy -c wrangler.deploy.toml
```

Check that `diff` shows only that block, and that the binding list Wrangler prints has every binding it had before except `RECENT_PLACES`. Then delete the backup and the namespace:

```sh
rm wrangler.deploy.toml.bak
npx wrangler kv namespace delete --namespace-id <RECENT_PLACES namespace id>
```

## Abuse

Report abuse of a public intake, or a leaked app key, with **Report a vulnerability** on this repository's Security tab.
