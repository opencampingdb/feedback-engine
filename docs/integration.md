# Integrating with an Expo app

This guide adds Open Camping DB feedback to an Expo (React Native) app with `@opencampingdb/ocdb-js` from npm. If your app has `@opencampingdb/feedback`, that package is now the `feedback` half of this one: see [Moving from the two packages](https://github.com/opencampingdb/ocdb-js/blob/main/docs/moving.md). The same client works on the web with a `localStorage` adapter ([On the web](#on-the-web)). For a native app, see [ocdb-swift](https://github.com/opencampingdb/ocdb-swift#send-feedback) or [ocdb-kotlin](https://github.com/opencampingdb/ocdb-kotlin#send-feedback), both in beta: this guide's rules hold for them too.

## Quick start

Get an app key (section 1), install the SDK from npm (section 2), then:

```tsx
// feedback.ts: make the client once and import it everywhere.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import { createFeedbackClient } from "@opencampingdb/ocdb-js/feedback";

export const feedback = createFeedbackClient({
  endpoint: "https://ocdb-feedback-intake.scrytch.workers.dev", // Open Camping DB's intake
  appKey: process.env.EXPO_PUBLIC_OCDB_APP_KEY!,
  appVersion: Application.nativeApplicationVersion ?? "0.0.0",
  storage: AsyncStorage,
});
```

```tsx
// Anywhere in the app.
import { useEffect } from "react";
import { Alert, AppState } from "react-native";
import { CONSENT_TEXT, CONSENT_TITLE } from "@opencampingdb/ocdb-js/feedback";
import { feedback } from "./feedback";

// 1. Ask once, store the answer, and pass consent: true only after the traveller agreed.
export function askConsent(): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(CONSENT_TITLE, CONSENT_TEXT, [
      { text: "Not now", style: "cancel", onPress: () => resolve(false) },
      { text: "I agree", onPress: () => resolve(true) },
    ]),
  );
}

// 2. Send. The call checks the input, queues it and tries to send it.
export async function reportPower(place: string) {
  const result = await feedback.report({ place, report: { kind: "fact", fact: "power", value: true }, consent: true });
  // { status: "sent", id } | { status: "queued" } | { status: "rejected", httpStatus }
  return result;
}

// 3. Send what was queued offline when the app comes back to the foreground.
export function useFlushFeedback(): void {
  useEffect(() => {
    void feedback.flush();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void feedback.flush();
    });
    return () => sub.remove();
  }, []);
}
```

Show `ATTRIBUTION` wherever the data appears (section 9). The rest of this guide covers each step and the details behind it.

## 1. Get an app key

Open an issue with the **App key** form in [opencampingdb/feedback-engine](https://github.com/opencampingdb/feedback-engine/issues/new/choose), giving your app's name and roughly how many submissions a day you expect. You get an app key. The intake is at `https://ocdb-feedback-intake.scrytch.workers.dev`. Reading [the recent list](#the-recent-list) needs no key, so you can try it first. The key ships inside your app, so it is an identifier with a daily limit, not a secret.

### Test mode

To try the SDK before you have a key, use the public test key `ocdb-test-0000000000000000`. It needs no sign up. The intake checks and decides each report, review and check sent with it as it does any app's, and answers the same way: `202` with `live`, or `held` and its reason code, or a refusal such as `400 invalid` with its details. Each answer carries `"test": true`, which the SDK ignores. Nothing sent with the test key is kept or shown to anyone, and none of it reaches the data.

The test key sends feedback only. Photos, owner submissions (in a batch, `type_not_allowed_in_batch`, as for any key) and attestation answer `403 test_key_not_allowed`, and attestation headers are ignored, so test items are weighed as unattested ones: most fact reports and new places answer `held` with `not_attested`. Checks that call outside services (link lookups, the content check on free text) are left out. The key is shared, so it is limited per network, each item of a batch counting once, and past the limit the intake answers `429`. A batch larger than what is left of the allowance is refused whole and still uses what was left.

Once your integration works, ask for your app's own key with the **App key** form and put it in place of the test key. Never ship the test key in a store build.

## 2. Install

Install the SDK:

```sh
npx expo install @react-native-async-storage/async-storage expo-application
npm install @opencampingdb/ocdb-js
```

Each version is published to npm from a tag in [ocdb-js](https://github.com/opencampingdb/ocdb-js), with provenance: npm shows the commit and the workflow that built it, and `npm audit signatures` checks it. [What changed by version](#what-changed-by-version) lists what changed in `@opencampingdb/feedback`, up to its last version. For `@opencampingdb/ocdb-js`, see its [releases](https://github.com/opencampingdb/ocdb-js/releases).

SDK versions in these guides, such as "SDK 0.32.0", are those of `@opencampingdb/feedback`. Every version of `@opencampingdb/ocdb-js` has all of them.

The client makes the device id and idempotency keys with `crypto.randomUUID` or `crypto.getRandomValues`, which Expo SDK 52 and later provide. Without either it falls back to `Math.random`, so on older setups add `react-native-get-random-values` and import it first, or pass your own `randomUUID` option.

## 3. Create one client

Make the client once, in a module of its own as the quick start does, and use that one client everywhere in the app. One client owns a storage prefix: it reads the queue and the device id from storage on its first call, then works from its own copy in memory, saving every item before it is sent and the queue again after each flush. A second client over the same prefix does not see the first one's copy, and the two can overwrite each other's items. The photo client uses the `ocdb.photos` prefix, so it can run beside the feedback client.

| Option | Default | What it does |
| --- | --- | --- |
| `endpoint` | required | The intake URL: `https://ocdb-feedback-intake.scrytch.workers.dev` for Open Camping DB. It must be https to a host name (an international name in its `xn--` form), with no user name, password, query or fragment. Plain http is taken only on localhost, 127.0.0.1 or [::1], for an intake run locally. Anything else throws. |
| `appKey` | required | Your app key. |
| `appVersion` | required | The app's version, sent with every item. |
| `storage` | required | Where the queue and device id are kept: `getItem`, `setItem` and `removeItem`, sync or async. AsyncStorage fits. |
| `storagePrefix` | `ocdb.feedback` | The start of every storage key the client uses. |
| `deviceId` | a random UUID kept in storage | A UUID to send in place of the stored device id, for a server that sends for many installs with one client each. It is never written to storage. Anything else throws when the client is made. |
| `attest` | none | Proves the install to an app key that requires App Attest or Play Integrity (section 7). |
| `onAttestationRejected` | none | Hears of a refused proof (section 7). |
| `onAnswered` | none | Hears what became of each queued item (section 8). |
| `onQueueUnreadable` | none | Hears of a stored queue that could not be read (section 8). |
| `timeoutMs` | 30,000 | Longest wait for one request, including reading its answer, and for one `attest` call. Must be above 0. |
| `maxQueueLength` | 100 | Most items kept in the queue (section 8). |
| `maxQueueAgeMs` | 30 days | Items older than this are dropped unsent. |
| `maxBatchSize` | 50 (`MAX_BATCH_SIZE`) | Most items sent in one batch, 1 to 50. Anything else throws when the client is made. |
| `fetch` | `globalThis.fetch` | The fetch used for every request. It is given an `AbortSignal` as `signal`. |
| `randomUUID`, `now`, `random` | `crypto.randomUUID`, `Date.now`, `Math.random` | Sources of ids, time and backoff jitter, for tests. |

`createFeedbackClient` also throws when `appKey` or `appVersion` is empty.

## 4. Ask for consent

Show `CONSENT_TITLE` and `CONSENT_TEXT` before the first submission, with an agree button, as the quick start does. `CONSENT_LEARN_MORE_URL` links to the licence details for a "Learn more" button. Store the answer yourself and pass `consent: true` only when the traveller agreed. Without it every feedback call throws `ConsentRequiredError` and sends nothing. Owner requests take `termsAccepted` instead ([owners.md](owners.md)).

The text tells travellers that accepted changes may also be passed to OpenStreetMap for its mappers to check. Keep that sentence if you write your own wording. [osm.md](osm.md) explains how changes reach OSM's mappers.

## 5. Send reports, reviews, checks and charges

### What a call answers

`report`, `reportFacts`, `review`, `check`, `reportReview`, `eraseReviews` and `withdraw` each check the input, queue it and try to send it. They resolve with a `SubmitResult`:

- `{ status: "sent", id, state?, heldReason? }` when the intake accepted it. `id` is the intake's id for it (`fb_...`). `state` and `heldReason` say whether it went live or waits for a reviewer ([Live or held](#live-or-held)).
- `{ status: "queued" }` when it is still in the queue: offline, a timeout, rate limited (429), the intake busy (408 or 5xx), a refused proof, an answer that is not the intake's own refusal, or a new place's id still to come. It is sent by a later call or `flush()`.
- `{ status: "rejected", httpStatus }` when the intake refused it with its own JSON refusal, such as `400 invalid`, `401 invalid_app_key`, `403 not_your_place`, `409 withdraw_window_closed` or `413 too_large`. It is dropped. `httpStatus` is 0 when the client dropped it unsent: to make room in a full queue, or because the new place it waited for was dropped.

Nothing is queued when the input is wrong. A refused input throws `FeedbackValidationError`, whose `errors` list every reason, and missing consent throws `ConsentRequiredError`. `reportFacts` answers one `{ fact, result }` for each fact, in the order given.

Every call except the owner requests also takes a `ref` of your own, 1 to 100 characters, which comes back to `onAnswered` and is never sent (section 8).

**Not waiting for the network.** `report`, `reportFacts`, `check` and `review` take `{ wait: false }` as a second argument. The call then resolves `{ status: "queued" }` as soon as the input is checked and saved, starts a send without waiting for it, and the outcome reaches `onAnswered`. A refused input still throws first, so a screen can stay open to show the problem. Wait for the answer when you need it at once, such as the id of a new place.

```ts
await feedback.report({ place, report: { kind: "closed" }, consent: true, ref: "close-9" }, { wait: false });
```

### Reports

```ts
const place = "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZA";

// One fact. An attested report changes it at once.
await feedback.report({ place, report: { kind: "fact", fact: "power", value: true }, consent: true });

// A traveller's edit of a place: every fact they set, in one call.
const results = await feedback.reportFacts({
  place,
  facts: { toilets: true, pets: "leashed", fee: false, caravans: true },
  consent: true,
  ref: "edit-42", // each fact's report gets the ref "edit-42:toilets", "edit-42:pets" and so on
  first_hand: "says_so", // optional: the traveller was at the place in the last month
});

// Closed. Use kind "reopened" when it is open again.
await feedback.report({ place, report: { kind: "closed", note: "Gate chained, sign says closed for works" }, consent: true });

// The price on the place's sign or website, in OpenStreetMap's charge syntax.
await feedback.reportFacts({
  place,
  facts: { charge: "57 AUD/night", charge_powered: "68 AUD/night", charge_conditional: "75 AUD/night @ (Dec-Jan)" },
  consent: true,
});
```

`reportFacts` sends one fact report for each fact, in the order given, each decided on its own. Every fact is checked first, so one refused fact throws and nothing is queued. The facts then go in one batch with one attestation. An install's reports about one place in a day count once against the install's and the contributor's daily limits (section 6), however many facts the edit has. A fact given as `undefined` is skipped. Its `ref` is 1 to 90 characters, so the fact name still fits, and a longer one throws `RangeError`.

A `note` is free text up to 2,000 characters on any report. It is kept for reviewers.

**Gap fills.** A fact report without attestation (from a website after a [human check](#websites-a-human-check), or an app key without attestation) needs no second source when it fills a gap: the place has no value for the fact, the fact has a fixed set of values (not a contact, the address, or a fact that can hold free words, `FREE_TEXT_FACTS`), the report passes every check another report gets, and no other source reported a different value within 90 days, before or after it. The intake still answers `held` (`not_attested`), and the next apply run puts the value in the data, with the reason "filled a gap: the place had no value". Doubts take a gap fill down as they take down any traveller's value, and a doubt from another source that arrives before the apply run puts it in counts against the report instead: it waits, and goes to the AI reviewer. A change to a value the place has still needs a second source. One client network fills at most 20 gaps a UTC day (`GAP_FILL_DAILY_LIMIT` in `packages/apply/src/rules.ts`): past that, its reports wait for a second source.

**Waiting for a second source.** A report without attestation that still waits for a second source after 7 days goes to the AI reviewer, which confirms the value (the next apply run puts it in the data), dismisses it (the report is refused) or leaves it for a person. A value for a fact the place has no value for, with no doubts against it, is confirmed unless it reads as spam, is impossible for the place or the place's own website contradicts it: travellers can report a wrong one. A report the AI reviewer does not decide is refused 90 days after it arrived, as before.

**Closures.** One closed report marks the place `reported_closed`, and a closure from a second device within 90 days closes it. Evidence of closure counts as that second source: OSM newly tagging the place's object `disused:` or `abandoned:`, or the domain of the place's website not found in DNS (NXDOMAIN) on two checks at least a day apart. A website that answers with an HTTP error, or a DNS lookup that times out or fails, never counts. Evidence never closes a place no traveller reported closed, nor one whose owner manages its status, and the apply's notes name the evidence it used.

### Facts a report may name

- `fee` (true, false or `donation`), `caravans` (true, false or `offroad`), `pets` (`yes`, `no`, `leashed`, `seasonal`)
- `charge`, `charge_powered` and `charge_conditional`, in OSM's charge syntax ([Charges](#charges))
- `pets_months`, the months dogs are allowed at a place whose `pets` is `seasonal`: one OSM month range such as `May-Sep` ([Dog months](#dog-months))
- `power`, `tents`, `toilets`, `showers`, `drinking_water`, `dump_station`, `booking_required`, `hot_water` (hot water in the showers or basins) and `air` (air for tyres), each true or false
- `toilet_type`, how the toilets work: one of `TOILET_TYPES` (`flush`, `pit`, `chemical`, `dry`, where `dry` is composting or bucket)
- `water_type`, how drinking water comes: `tank_fill` or `fountain`
- `operator`, who runs the place (a council, a parks agency, a company): 1 to 200 characters once trimmed (`MAX_OPERATOR_LENGTH`), with no email address, phone number or link. It is stored trimmed.
- the site features in `SITE_FEATURES`, each true or false: who can get in (`wheelchair`, `generators`, `motorhomes`, `camper_trailers`, `motorbikes`, `big_rigs`), what is there (`non_drinking_water`, `laundry`, `kitchen`, `bbq`, `drive_through`, `ensuite_sites`, `bins`, `picnic_tables`, `campfires`, `cabins`, `pub`), what to do (`swimming`, `fishing`, `walking_tracks`, `scenery`, `wildlife`, `playground`, `games_room`, `shade`, `cycling_tracks`, `offroad_tracks`, `boat_ramp_nearby`, `near_road`), services (`telstra_signal`, `mobile_signal`, `wifi`, `tv_reception`, `pet_sitting`, `fuel`, `lpg`, `car_wash`, `vehicle_storage`) and warnings (`self_contained_only`, `crocodiles`, `sharks`, `marine_stingers`, `dangerous_when_wet`, `over_50s`, `nudist`). `SITE_FEATURES` also lists the retired `seasonal_closure` ([Retired facts](#retired-facts)).
- `brand`, one of `BRANDS` (`big4`, `discovery`, `nrma` and the other chains and clubs)
- `access` (`2wd`, `awd`, `4wd`, `unknown`), `entry` (`public`, `customers`, `permit`, `private`), `vehicle_access` (`heavy_vehicles_only`, from `VEHICLE_ACCESS_VALUES`), `max_stay` (such as `48h`, `2d`, `1w`)
- `opening_hours`, in OSM opening_hours syntax, up to 100 characters, whose comments hold no email address, phone number or link ([Opening hours](#opening-hours))
- contacts: `website`, `facebook`, `instagram`, `tiktok` and `x` (https only), `phone`, `phone_2` and `email` ([Contacts and addresses](#contacts-and-addresses))
- `address`, an object (`PlaceAddress`) ([Contacts and addresses](#contacts-and-addresses))

`FACTS` holds a check for each, and `isValidFactValue(fact, value)` runs it. `booking_url` comes only from the owner. `fuels` and the nearby facts `nearest_beach` and `nearest_boat_ramp` come only from OSM, so no report or owner names them.

A fact from an attested report is applied at once, unless another device reported a different value within 90 days or the owner set it: then a person decides. Without attestation, two devices must agree within 90 days. Contacts and addresses follow the same rule, but an attested one is applied at once only when it passes `contactProblem`. One that fails, and any without attestation, goes to a person.

### Charges

`charge` is what a standard site costs, `charge_powered` what a powered site costs, and `charge_conditional` the exceptions to `charge`, such as a holiday season. They are OSM's `charge` and `charge:conditional` tags (`charge_powered` has no OSM tag yet).

A value is `<amount> <currency>[/<unit>][/<time unit>]`, as the [OSM wiki](https://wiki.openstreetmap.org/wiki/Key:charge) writes it: an amount with at most 2 decimal places, an ISO 4217 currency code, then optionally what it is for (`person`, `vehicle`, `kWh`) and the time it covers, written out in full (`night`, `day`, `hour`, `week`). Spaces may stand around a slash. `charge_conditional` is one or more `<charge> @ <condition>` pairs separated by `;`, with the condition in OSM's [conditional syntax](https://wiki.openstreetmap.org/wiki/Conditional_restrictions), such as `(Dec-Jan)`. A condition holding a `;` goes in parentheses, and when several match, the last one wins. `isCharge` and `isChargeConditional` check a value, and a report that fails is refused. When a place publishes a range ("powered $68 to $70"), send the lowest and show it as "from".

A charge is decided as other facts are, with one more hold: a `charge` or `charge_powered` over 250 AUD a night, or more than 50% above or below the place's current charge in the same currency and units, goes to a person (`unlikely_charge`).

Values from OpenStreetMap are kept as OSM has them, so a place may hold a charge out of the syntax, such as `$12`. `parseCharge(value)` reads a charge into `{ amount, currency, unit?, per? }` and returns null for one it can't read: show that value as written. `chargeConditions(value)` reads each exception of a `charge_conditional` into `{ charge, condition }`, or returns null. Prices change, so show when a charge was set: `fact_dates` for a value from feedback, or the place's `osm.timestamp` for one from OSM.

```ts
import { chargeConditions, parseCharge } from "@opencampingdb/ocdb-js/feedback";

parseCharge("57 AUD/night"); // { amount: 57, currency: "AUD", per: "night" }
parseCharge("$12"); // null: show it as written
chargeConditions("75 AUD/night @ (Dec-Jan)"); // [{ charge: { amount: 75, currency: "AUD", per: "night" }, condition: "Dec-Jan" }]
```

What a traveller paid is no longer collected, and the SDK has no `fee()` call. The intake answers a `fee` submission from any SDK version with `410 fee_retired`, so a fee report left in an older app's queue is dropped and reaches `onAnswered` as `dropped` with `httpStatus` 410. The `fee` fact (true, false or `donation`) is unchanged.

### Opening hours

`opening_hours` must be OSM opening_hours syntax, as the [specification](https://wiki.openstreetmap.org/wiki/Key:opening_hours/specification) (version 0.7.4) writes it and opening_hours.js 3.15, the reference implementation the OSM wiki names, reads it. `openingHoursProblem(value)` answers null for a good value, or why it isn't one, naming the first character that doesn't fit and, for common mistakes, how to write it. `isOpeningHours` answers true or false. A report that fails is refused with the same reason.

```ts
import { openingHoursProblem } from "@opencampingdb/ocdb-js/feedback";

openingHoursProblem("Mo-Su 06:00-22:00"); // null
openingHoursProblem("Mon-Sun 6am-10pm"); // 'not OSM opening_hours syntax at character 1 ("Mon-Sun 6am-"): write weekdays as two letters: Mo Tu We Th Fr Sa Su'
```

Every value the check accepts parses in opening_hours.js, and it accepts every Australian value in OSM that opening_hours.js accepts. Like opening_hours.js, it takes any spacing between the parts of a value (`Mo-Fr 08:00 - 17:00`), a comma between rules after times (`Mo-Fr 08:00-17:00,Sa 08:00-14:00`), day lists (`Dec 25,26 off`), days of one digit (`Jan 1 off`), and a day offset on an nth weekday date (`Apr Su[1]-Oct Su[1] -1 day 07:00-19:00`). It refuses what opening_hours.js refuses, such as a time on its own, `Dec 25 +1 day`, `Apr 01+` and `Apr 31`. It also refuses forms opening_hours.js reads only leniently: `Mon` or `apr`, `am` and `pm`, `8:00` or `08.00`, a rule separator at the end, and selectors out of order. `SH` (school holidays) is accepted, though opening_hours.js has no Australian school holiday dates. Nothing is rewritten: show the reason and let the traveller fix the value, or build it from a form of weekdays and times.

**Open months.** `openMonths(value)` reads the months an `opening_hours` value says the place is open, so every app can show a season the same way, such as "Open Apr to Oct". It answers one month range of two different months, which `monthsInRange` reads, or null when it can't tell for certain. It reads a month range alone or followed by weekdays and clock times, a date range of whole months (`Feb 01-Nov 30` is `Feb-Nov`), and a month range on its own that is `closed` or `off`, as the months around it. It answers null for times only, sunrise and sunset, week numbers, years, dates that aren't whole months, holidays, more than one month range or rule, comments, `unknown`, and values that aren't OSM syntax. Show no season for null.

```ts
import { openMonths } from "@opencampingdb/ocdb-js/feedback";

openMonths("Apr-Oct Mo-Su 08:00-18:00"); // "Apr-Oct"
openMonths("Dec-Feb"); // "Dec-Feb"
openMonths("Feb 01-Nov 30 Mo-Fr 08:00-17:00"); // "Feb-Nov"
openMonths("Feb-Apr closed"); // "May-Jan"
openMonths("Mo-Fr 08:00-17:00"); // null
openMonths("Jan-Mar,Jun-Aug"); // null
```

Write open months with `withOpenMonths(value, range)`, from one From and To month pair, so `openMonths` always reads it back. It puts the range in front of the weekly hours, replacing the months `openMonths` reads. It throws `RangeError` and writes nothing when the range isn't two different months, or when the value is anything other than empty, plain weekdays and clock times, or one month range followed by them. Leave such a value for the traveller to edit by hand. `withoutOpenMonths(value)` takes the open months off again and gives the weekly hours, or `""` when only months were left. A value `openMonths` answers null for comes back unchanged.

```ts
import { withOpenMonths, withoutOpenMonths } from "@opencampingdb/ocdb-js/feedback";

withOpenMonths("", "Apr-Oct"); // "Apr-Oct"
withOpenMonths("Mo-Su 08:00-18:00", "Apr-Oct"); // "Apr-Oct Mo-Su 08:00-18:00"
withOpenMonths("Apr-Oct Mo-Fr 09:00-17:00", "May-Sep"); // "May-Sep Mo-Fr 09:00-17:00"
withOpenMonths("Mo-Fr 08:00-17:00; Sa 09:00-12:00", "Apr-Oct"); // throws RangeError
withoutOpenMonths("Apr-Oct Mo-Su 08:00-18:00"); // "Mo-Su 08:00-18:00"
withoutOpenMonths("Dec-Feb"); // ""
```

### Retired facts

`seasonal_closure` is retired: the open months in `opening_hours` replace it. Released places may still carry it, and `PlaceFacts` keeps it (marked deprecated) so they type-check and read. A `fact` report, a doubt or owner facts that name it are refused with `seasonal_closure is retired: send the months in opening_hours with withOpenMonths`. `RETIRED_FACTS` lists the retired facts, so a report screen built from `SITE_FEATURES` can leave them out, and `retiredFactProblem(fact)` gives the refusal reason, or null for a fact that can be sent.

```ts
import { RETIRED_FACTS, SITE_FEATURES, withOpenMonths } from "@opencampingdb/ocdb-js/feedback";

const reportable = SITE_FEATURES.filter((f) => !RETIRED_FACTS.includes(f));
await feedback.report({ place, report: { kind: "fact", fact: "opening_hours", value: withOpenMonths(hours, "Apr-Oct") }, consent: true });
```

### Dog months

`pets_months` only means something while `pets` is `seasonal`. It is one OSM month range, which may wrap the year end (`Dec-Feb`), as in OSM's `dog:conditional=yes @ (May-Sep)`, and `isMonthRange` checks it. A report of it for a place whose `pets` is anything else is held for a person (`not_seasonal`). When `pets` is set to a value other than `seasonal`, the place's `pets_months` comes off with it: the intake lists both changes, the second with `value: null`. To clear the months alone, send a `doubt` about `pets_months`. `monthsInRange(range)` gives the months a range covers, 1 to 12 from its first month, so the app can tell whether dogs are allowed on the day a traveller is going:

```ts
import { monthsInRange } from "@opencampingdb/ocdb-js/feedback";

await feedback.report({ place, report: { kind: "fact", fact: "pets_months", value: "May-Sep" }, consent: true });
monthsInRange("Dec-Feb"); // [12, 1, 2]
const dogsOk = record.facts.pets !== "seasonal" || monthsInRange(record.facts.pets_months ?? "").includes(month);
```

### Heavy vehicles only

`vehicle_access: "heavy_vehicles_only"` says only heavy vehicles may use a place, such as a rest area or truck bay where others may be fined for stopping. The data sets it from OSM's `hgv` and `access` tags. A traveller sets it with a `fact` report and clears it with a `doubt`, decided as other facts are. `VEHICLE_ACCESS_VALUES` may gain values, such as cars only: show nothing for a value your app does not know.

### Contacts and addresses

`contactProblem(fact, value)` returns what is wrong with a contact or an address, or `null` when it passes, so the app can check before sending. A website or social page must be an https address on a public host (no IP addresses or local names, see `isPublicHttpsUrl`) and not a link shortener (`LINK_SHORTENERS`). `facebook` must be on facebook.com or fb.com, `instagram` on instagram.com, `tiktok` on tiktok.com and `x` on x.com or twitter.com, or a subdomain such as www or m (`SOCIAL_HOSTS`). A phone is 6 to 20 characters of digits and spaces after an optional `+`, with at least 6 digits. The facts it covers are `CONTACT_FACTS`.

```ts
import { contactProblem } from "@opencampingdb/ocdb-js/feedback";

contactProblem("facebook", "https://www.facebook.com/lakecamp"); // null
contactProblem("website", "https://bit.ly/camp"); // "must not be a link shortener"
contactProblem("instagram", "https://park.example.org/insta"); // "must be on instagram.com"
```

An address is checked as the data's `schema/place.schema.json` has it: a `street` or, for a rural address, a named `place`, and any of `unit`, `housenumber`, `suburb`, `state` (one of `ADDRESS_STATES`: `NSW`, `VIC`, `QLD`, `SA`, `WA`, `TAS`, `NT`, `ACT`) and `postcode` (four digits). Each text field is 1 to 100 characters (`MAX_ADDRESS_FIELD_LENGTH`), holds no email address, phone number or link, and passes `textProblem` (a field of digits alone is only checked for contact details). Fields are stored trimmed, and unknown fields such as `city` are refused. `addressProblems(value)` lists what is wrong, empty for a good address, and `isAddress(value)` is the yes or no.

```ts
import { addressProblems } from "@opencampingdb/ocdb-js/feedback";

const address = { housenumber: "12", street: "Lake Road", suburb: "Lakeside", state: "VIC" as const, postcode: "3999" };
addressProblems(address); // []
addressProblems({ suburb: "Lakeside", state: "Victoria" });
// ["address must have a street or a place", "address.state must be one of NSW, VIC, QLD, SA, WA, TAS, NT, ACT"]

await feedback.report({ place, report: { kind: "fact", fact: "address", value: address }, consent: true });
```

**Contact checks.** A reported contact or address (a `fact` report of one of `CONTACT_FACTS`) goes through automatic checks before it goes live:

- the place's own website on record (its home page and up to 3 contact pages it links to) shows the reported phone, email or social link
- the domain of a reported website or email was not registered in the last 90 days, from its registry's RDAP record
- an address's `state`, and the state its `postcode` belongs to, are where the place is, allowing about 30 km either side of a state border

A contact that passes every check that applies to it follows the two-source rule: from an attested install it goes live, and without attestation it waits for a second device to agree, unless it comes from a trusted contributor ([Trust from a track record](#trust-from-a-track-record)), when it goes live too. One that fails a check, or whose check times out or cannot run, is held for the AI reviewer, and a person sees it only when the reviewer is unsure. A contact the owner set, or one on a place with a verified owner, still goes to a person. At send time the intake runs only the website check, for about 3 seconds: an attested phone, email or social link the website shows goes live at once, and anything else (a website, an address, a contact the website does not show, or a website that is slow to answer) is answered `held` with `contact_check` until the apply run's full check decides it. A contact that went live at send time and then fails the apply run's check leaves the recent list.

**Reporting a contact.** A `contact` report says a contact on a place is wrong or spam: `fact` is one of `CONTACT_FACTS` and `reason` is `wrong` or `spam` (`CONTACT_REPORT_REASONS`). It needs the place and carries no `value`. One report goes to a person. Reports from two different sources within 90 days, at least one of them attested, take the contact off the place at the next apply run, and a reviewer then decides whether it comes back. A contact the owner set is left to a person, and a report about a contact the place does not have is answered `held` (`no_value`) and refused at the next apply run.

```ts
await feedback.report({ place, report: { kind: "contact", fact: "website", reason: "spam" }, consent: true });
```

### Confirming or doubting a fact

A traveller who sees a fact is still right confirms it with a `fact` report of the same value, so a "Still right? Yes" button needs no new kind. A `doubt` report says one fact on a place is wrong when the traveller doesn't know the right value: `fact` is any reportable fact except the contacts and the address (`isDoubtFact`), which use the `contact` kind. It needs the place, carries no `value`, and may carry a `note`, which is kept for reviewers and never published.

Each source counts once, however many times it sends. One doubt goes to a reviewer and the fact stays. Doubts from two different sources within 90 days, at least one attested and more than the sources confirming the value, take the fact off the place at once: it comes through the recent list as a change with `value: null`, and a reviewer gets the case. The fact comes back when two new travellers confirm it (one of them attested, and more than any newer doubts), and is replaced when someone reports a new value. A fact from OSM or the owner is never taken down. A doubt about a fact the place doesn't have is answered `held` (`no_value`) and refused at the next apply run, unless another source's report of a value for it waits for a second source: then it is answered `held` (`waiting_value`) and counts against that report ([Values waiting for confirmation](#the-recent-list)). Doubts sent before a fact was last set are about an older value and don't count.

```ts
await feedback.report({ place, report: { kind: "fact", fact: "toilets", value: true }, consent: true }); // still right
await feedback.report({ place, report: { kind: "doubt", fact: "toilets", note: "None I could find" }, consent: true }); // wrong, right value unknown
```

### Clearing a value the traveller set

A traveller who sent a wrong value, such as the wrong Facebook page or the wrong brand, takes it back with a `clear` report: `fact` is any reportable fact, it needs the place, and it carries no `value`. Send it when a traveller empties a field, or picks "None" for a choice such as the brand.

A clear is a correction of the traveller's own data. When the install that set the place's current value sends it (the same device or App Attest key, or a contributor the app's server proved on both, as a review replaces the contributor's earlier one), with attestation, it goes live at once: the intake answers `live`, and the recent list carries the fact with `value: null`, with `pets_months` too when `pets` comes off. A clear of a value someone else set, or one the intake cannot tie to the install, is answered `held` (`not_own_value`) and a person decides; to say someone else's value is wrong, send a `doubt` or a `contact` report instead. A value from OSM or the owner is never cleared this way (`protected_source`, `owner_value`). The sender is the one who set the value most recently, so once another traveller has confirmed a value, it is theirs too, and a person decides. A clear of a fact the place doesn't have is `live` with nothing to change.

```ts
await feedback.report({ place, report: { kind: "clear", fact: "facebook" }, consent: true }); // the traveller's own wrong link
```

### First-hand reports

A report of what a person at the place sees may carry `first_hand`, to say the traveller was at the place in the last month (`FIRST_HAND`). It is allowed on the kinds in `FIRST_HAND_KINDS`: `fact`, `doubt`, `name`, `closed`, `reopened`, `kind`, `wrong_location` and `remove`. `reportFacts` takes it once for the whole edit. The two values are:

- `seen_nearby` when your app saw the device within its set distance of the place in the last 30 days, for example from a check or a saved visit.
- `says_so` when location is off and the traveller answered yes to "Are you at this place now, or were you here in the last month?". Ask that question in these words, and only when your app has no location to go on.

Leave it out when neither is true, and never send the location itself. Any other value, or `first_hand` on another report kind, is refused. Reviewers see it, and the apply run writes it on the applied item as `report.first_hand`, so the data's MapRoulette tasks can count first-hand sources: a traveller's value reaches mappers only when at least one of its sources is first-hand.

```ts
await feedback.report({ place, report: { kind: "fact", fact: "toilets", value: true, first_hand: "seen_nearby" }, consent: true });
await feedback.report({ place, report: { kind: "doubt", fact: "pets", first_hand: "says_so" }, consent: true });
```

### Source links

A `fact` report may carry `source`, an https link of up to 500 characters (`MAX_SOURCE_LENGTH`) to a page that shows the reported value: a government page on a `.gov.au` host, or a page on the host of the place's own website as your release has it (with or without `www.`). `reportFacts` takes it once for the whole edit. `sourceLinkProblem(source, place.facts.website)` says whether a link passes, so check it before sending. The intake refuses a link on any other host, a subdomain of the website's host included, with `400 source_not_allowed` and the reason in `details`, and a link off `.gov.au` for a place its place index does not hold, whose website it cannot know.

A report with a link is held as before. When it would wait for a second source, the intake answers `held` (`source_link`). The apply run then fetches the page, and when the value appears on it the page counts as a second source for that value, so the report goes into the data without a second traveller. A page that cannot be fetched, answers with an error, is not HTML or plain text, or redirects off the allowed hosts confirms nothing, and the report keeps waiting for a second source or a later run. A contact or address counts its page the same way once it has passed the contact checks, and when it goes to a reviewer, the review PR says the page shows it.

What counts as appearing is kept strict:

- A yes or no fact appears when the page names it in words that say the value (`flush toilets`, `no toilets`, `campfires are not permitted`) and nowhere in words that say otherwise or leave it open (`toilets are closed`). A page that never names the fact confirms neither value.
- `pets`, `fee`, `toilet_type` and `booking_required` appear when the page has words for the reported choice and none for another (`dogs are allowed on a lead` names two choices, so it confirms neither). Other facts with a list of choices, `pets: seasonal`, opening hours and charges with conditions are never confirmed by a page.
- A charge appears as its amount in dollars (`$25` or `$25.00`), a stay as its number and unit (`7 nights`), the operator, an email or a link as written, ignoring case and spacing, a phone as its digits (with 0 or +61), and an address as its house number, street or place, and suburb or postcode.

```ts
await feedback.report({ place, report: { kind: "fact", fact: "toilets", value: true, source: "https://www.parks.vic.gov.au/places/example-camp" }, consent: true });
```

### Evidence links on closures and removals

A `closed` or `remove` report may carry `source` too: a link to a page that shows the place closed or gone, such as the new operator's page when a site changes use. Here any public https host is allowed, up to 500 characters, since the proof is rarely on the place's own website. `evidenceLinkProblem(source)` says whether a link passes, so check it before sending. The intake refuses one that is not https on a public host with `400 invalid`.

The intake looks the link and its host up in URLhaus. One URLhaus lists, or one it cannot check, holds the report for a person (`link_check` or `check_unavailable` in its `intake` field), and a held closure counts for nothing until a person lets it through. The note on the PR names only the link's host, as plain text, and says when the link check has not cleared it. The whole link stays in the inbox item for whoever decides the report. A removal of a new place whose link the intake held counts for nothing until a person has read it. It never counts as a source on its own: a closure still needs two devices or other evidence of closure, and a removal of a place that is not new still goes to a person.

```ts
await feedback.report({
  place,
  report: { kind: "remove", reason: "not_there", note: "Now a retirement community", source: "https://operator.example.com/site", first_hand: "says_so" },
  consent: true,
});
```

### Names, descriptions, kinds and Commons photos

Three report kinds let a traveller fix a place's name, description and kind. Each goes to a person, who accepts or rejects it on the review PR:

```ts
await feedback.report({ place, report: { kind: "name", value: "Discovery Parks - Lane Cove" }, consent: true });
await feedback.report({ place, report: { kind: "description", value: "Shady riverside sites, close to the train." }, consent: true });
await feedback.report({ place, report: { kind: "kind", place_kind: "caravan_park" }, consent: true });
```

A name is 1 to 300 characters (`MAX_NAME_LENGTH`) and a description at most 500 (`MAX_DESCRIPTION_LENGTH`). Neither may hold an email address, phone number or link. Every text in a submission other than a note, review text and a description must be on one line: `validateSubmission` refuses one that holds U+0085, U+2028 or U+2029, and the intake answers `400 invalid`. Every text, notes and review text included, must be well formed: one holding a lone surrogate (half of a pair, which a JSON escape such as `\ud83d` can carry) is refused the same way. `hasLoneSurrogate` checks a string. `place_kind` is a code from `data/schema/kinds.json`: an unknown code is refused at the next apply run. Once accepted, the new kind is kept through later OSM syncs.

**A Commons photo that is not of the place.** Apps show Wikimedia Commons photos from `commons.ndjson.gz`. A `commons_mismatch` report says one of them is not of the place: it needs the place and `file`, the photo's `file` from that line (1 to 255 characters on one line, `MAX_COMMONS_FILE_LENGTH`), and may carry a `note`. `isCommonsFileName` says whether a file has the shape of a Commons file name, which the intake requires: an extension, no `File:` prefix, none of `# < > [ ] { } |` or the backtick, and no link or email address. The apply run writes no other file to the do-not-match list. The intake answers `held` (`commons_report`). Hide the photo for the traveller who sent it at once, keep it hidden on that phone, and offer a way to show it again. Reports from two different sources within 90 days, at least one attested, add the place and file to the data's `moderation/commons-do-not-match.json` at the next apply run, and later releases leave the photo out for everyone. A reviewer may add it on one report too, and a person can undo either.

```ts
await feedback.report({ place, report: { kind: "commons_mismatch", file: "Brunswick River and Pool Precinct 6.jpg" }, consent: true });
```

**Votes on Commons photos.** An app that runs its own photo service ([photos.md](photos.md#votes-on-commons-photos)) can let travellers vote a Commons photo helpful or not helpful with the photo client's `votePhoto({ place, commons: file, vote })`. Votes go to the app's photo service, never to Open Camping DB, and the app reads the counts from its own photo server at `/v1/places/<place id>/commons.ndjson`.

### Checks

A check says the traveller was there on a day (`visited`, `YYYY-MM-DD`) and whether the place still exists. `nearby: true` says the app saw the phone near the place at the time, for example within a few hundred metres. Only `true` is sent: leave it out otherwise, and never send the location. A check that finds an open place still there sets the record's `last_confirmed` at the next apply run. One check is enough. On a place a traveller added, a check from the install or the network that added it does not count. Checks on a closed or temporarily closed place do not set it.

```ts
await feedback.check({ place, check: { visited: "2026-10-30", still_there: true, nearby: true }, consent: true });
```

A check's or review's visit may not be after the day already started anywhere (UTC+14), so a traveller ahead of UTC can report today from their first hour.

### Text checks

Ask travellers not to put names, email addresses or phone numbers in notes or reviews. The intake removes contact details it finds, and reviews that still contain personal details, advertising or offensive language (also when spelled with spaces or symbols) are refused. The SDK has the same checks, so the app can catch a problem while the traveller is still typing:

```ts
import { firstProblem, tidyName, tidyText } from "@opencampingdb/ocdb-js/feedback";

const name = tidyName("LAKE EPPALOCK REST AREA"); // "Lake Eppalock Rest Area"
const note = tidyText("GREAT SPOT!!!! LOTS OF SHADE"); // "Great spot! Lots of shade"
const problem = firstProblem(name, note); // "rude", "contact", "spam" or null
```

`tidyName` brings a shouted or all lower case name to title case and keeps states and road terms such as `NSW` and `4WD` in capitals. `tidyText` turns shouted text into sentences. Both collapse spacing and runs such as `!!!!` or `sooooo`. `textProblem` checks one text and `firstProblem` several, after tidying: `rude` for rude words and slurs, however they are spelt, `contact` for an email address, link or phone number (opening hours such as 0800-1700 are left alone), and `spam` for advertising wording, a word said over and over, or keyboard mashing. Show your own message for each.

### New places

A place that is not in the data yet is a `new_place` report with `place: null` and a `location`. Its name goes in `report.name`, checked as a `name` report's value is and also refused when `textProblem` finds a problem. Keep the name out of the note, which holds the traveller's other words. A `new_place` report may also carry:

- `place_kind`, the kind the traveller picked, from `data/schema/kinds.json`.
- `contacts`, with any of `phone`, `website` and `email`, each checked as the fact of that name is.
- `address`, checked as an `address` fact is.
- `description`, checked as a `description` report's value is and stored trimmed.
- `fee` (true, false or `donation`).

These are published with the place. A contact or address that fails `contactProblem`, and a description that fails `firstProblem` after `tidyText`, is left off and a person checks it, so run the checks before sending. `name`, `contacts`, `address`, `description` and `fee` are refused on every other report kind.

```ts
await feedback.report({
  place: null,
  location: { lat: -36.851234, lon: 144.551234 },
  report: {
    kind: "new_place",
    name: "Creek Bend Free Camp",
    description: "Flat sites beside the creek.",
    fee: false,
    contacts: { phone: "03 5555 0100", website: "https://park.example.org" },
  },
  consent: true,
  ref: "draft-7",
});
```

Each contributor's first 50 new places of the UTC day (each install's, without a contributor) are decided as usual: listed at once when they pass the checks. From the 51st, a new place is held instead of refused by this count. The intake takes it (`202`) and answers `held` with `new_place_cap`: it is not listed, and the AI reviewer checks it before it is published, then a person when the reviewer is unsure. Every app and every traveller has the same 50. Each new place still counts against the [daily limits](#6-reviews-contributors-reports-and-blocking) like any submission (200 a day for the install, the contributor and the App Attest key, 500 for the network), so one contributor can add at most 200 new places a day, and past that gets `429`.

**Details before the id is known.** A new place gets its id when its report is sent. To send more about it straight away, give the `new_place` report a `ref` and name the place as `{ newPlace: <that ref> }` in `report`, `reportFacts`, `check` or `review`. Those items wait in the queue, unsent, until the new place is sent, then take its `ocdb_` id and go in order. They survive restarts, and a waiting item never holds up the items behind it. If the new place is dropped or refused, the waiting items are dropped too, and `onAnswered` gets `{ kind: "dropped", httpStatus: 0, reason: "new_place_dropped" }`. A ref that names no queued or sent new place, or one that was dropped, throws `FeedbackValidationError`. `feedback.newPlace(ref)` says where it stands: `waiting`, `sent` (with its `ocdb_` id as `place`), `dropped` or `unknown`. Photos of the new place can wait too: see [photos.md](photos.md), "A photo of a place the traveller has just added".

```ts
await feedback.reportFacts({ place: { newPlace: "draft-7" }, facts: { toilets: true, showers: true }, consent: true });
```

**Its id.** The id is `newPlaceId(id)`, `ocdb_` and the feedback id without its `fb_`, where `id` is the `sent` result's or, for a report that was queued, `outcome.id` in `onAnswered` (section 8). Keep it.

**Withdrawing it.** The install that sent a new place can take it back within 24 hours of the report:

```ts
const location = { lat: -36.851234, lon: 144.551234 };
const result = await feedback.report({ place: null, location, report: { kind: "new_place", name: "Creek Bend Free Camp" }, consent: true });
if (result.status === "sent") await feedback.withdraw({ place: newPlaceId(result.id), consent: true });
```

The withdraw goes from the same install and with the same attestation as the report. While the place is on the recent list, the intake answers `403 not_your_place` to any other install and `409 withdraw_window_closed` after 24 hours. After that, send a `remove` report instead.

**Reporting a new place.** A `remove` report says a new place should come down, with a `reason` from `NEW_PLACE_REPORT_REASONS`: `not_there`, `fake`, `offensive`, `private_land` or `duplicate`. `reason` is refused on every report kind but `remove` and `contact`.

```ts
await feedback.report({ place: newPlace, report: { kind: "remove", reason: "private_land" }, consent: true });
```

**A new place added twice.** A new place within 150 m of a place in the same group is held as a possible duplicate. When the two have the same name once tidied, are less than 50 m apart and the road data shows no major road between them, the apply run merges the new place into the other place. Otherwise, and whenever the run has no road data, a reviewer approves, merges or takes it down. A merged new place reaches the data as a tombstone with `merged_into`, and a release lists it in `merged.ndjson.gz`. A person can reverse any merge.

### The recent list

A new place, and a change that went live ([Live or held](#live-or-held)), shows to everyone within about 30 seconds of its report, without waiting for the apply run or the next data release:

```sh
curl "https://ocdb-feedback-intake.scrytch.workers.dev/v1/places/recent?bbox=146.5,-37.2,147.5,-36.0"
```

It needs no app key. `bbox` is optional: west, south, east and north in degrees. The intake grows the box out to whole degrees (`146.5,-37.2,147.5,-36.0` is answered as `146,-38,148,-36`) and caches the answer at the edge for 30 seconds by that box, so the list can hold places a little outside the box you asked for. Draw them or filter them on the phone.

```json
{"places": [{"id": "ocdb_01JC...", "location": {"lat": -36.12345, "lon": 146.88765}, "kind": "free_camp",
  "name": "Creek Bend Free Camp", "standing": "shown", "added": "2026-11-03T09:00:00Z", "contributor": "ctr_5d1c0e2a9b7f4436",
  "description": "Flat sites beside the creek.", "fee": false, "contacts": {"phone": "+61 3 5555 0100"}}],
 "changes": [{"place": "ocdb_01JB...", "fact": "toilets", "value": true, "accepted": "2026-11-03T09:00:00Z", "in_data_at": null},
  {"place": "ocdb_01JB...", "fact": "website", "value": null, "accepted": "2026-11-03T09:05:00Z", "in_data_at": "2026-11-03T10:00:00Z"}],
 "unconfirmed_values": [{"place": "ocdb_01JB...", "fact": "drinking_water", "value": true, "received": "2026-11-03T08:40:00Z", "sources": 1}],
 "release": {"data_version": "20261107T110000Z-abc1234", "published": "2026-11-07T11:04:00Z", "layout_version": 3}}
```

The SDK types the answer as `RecentList`, with `RecentPlace`, `RecentChange`, `UnconfirmedValue` and `RecentRelease`.

**New places on the list.** A place is listed when its report came from an attested install (an app key with `requires_attestation`) or from a trusted contributor ([Trust from a track record](#trust-from-a-track-record)), and its note, with contact details stripped, passes `textProblem`. Other new places are decided through the apply run. One that only a lack of attestation keeps off the list, with a contributor, whose location is plausible, that is not a possible duplicate and whose name, note, description and contacts pass the checks, goes to the AI reviewer, which may publish it, merge it into a place nearby that it duplicates, or take it down. The rest, and any the reviewer is unsure of, reach a person. `kind` is the code the traveller picked, or `null`. `name` is the report's `name` after `tidyName`, or `null`. `standing` is `shown` or `confirmed`, worked out with `newPlaceStanding` as checks and `remove` reports on the place's id arrive: only `still_there` checks with `nearby: true` from two sources other than the adder count towards `confirmed` (a check from the adder's device, or from the client network the place was added from, never does), and reports from two other devices on two different client networks take the place off the list. `description`, `fee` and `contacts` (the contact facts and the `address`) are there when the report carried them and they passed the checks. The list never carries the note or a device id. `contributor` is the hashed id, so hide what a traveller blocked on the phone. A blocked contributor's new places leave the list.

Once the apply run has written a place into the data, the entry gains `in_data_at` and stays on the list for 7 more days with its current standing, which can then also be `hidden` or `withdrawn`. For those 7 days:

- When your release has the place, show the release record, but hide it when the list's entry is `hidden` or `withdrawn`.
- When your release does not have it yet, keep showing the list's entry, and hide it when its standing says so.
- When your release lists the place's id in `merged.ndjson.gz`, show the place it was merged into, and move anything your app keeps under the old id to the new one.
- When the place has left the list, show what your release says.

```ts
const recentStanding = new Map(recent.places.map((p) => [p.id, p.standing]));
const visible = places.filter((p) => {
  const standing = recentStanding.get(p.id);
  return standing !== "hidden" && standing !== "withdrawn";
});
```

**Changes to released places.** `changes` holds, for each place and fact, the latest change that went live. `value` is the fact's new value, or `null` when the change takes the fact down. `accepted` is when the intake accepted it, and `in_data_at` when the apply run put it into the data, or `null` until it has. A change stays on the list for 7 days after it reaches the data. Changes from a blocked contributor leave the list.

Lay the changes over each place of your release with `withRecentChanges(place, changes, dataVersion)`, where `dataVersion` is the `data_version` of the release you have. It sets each fact (with `fact_sources` `feedback` and the `fact_dates` entry the time it was accepted), takes off a fact whose value is `null`, and skips the changes your release already has: those whose `in_data_at` is earlier than the commit time at the front of `dataVersion` (`20261030T160000Z-abc1234` is 16:00 UTC on 30 October 2026, and `dataVersionTime` reads it). When the version is not in that form, every change is laid over. It returns a new record, or the same one when no change applies.

**Where a value came from.** Each place's `fact_sources` names the source of each value: `osm`, `feedback`, `contributed`, `owner`, `community_report`, `rule` or `overture` (Overture Maps, filling a gap no other source fills). `FACT_SOURCES` lists them and `isFactSource` checks one, so an app can label a value, for example "From Overture Maps", and treat a source it does not know as unknown.

```ts
import { withRecentChanges, type RecentList } from "@opencampingdb/ocdb-js/feedback";

const recent = (await (await fetch(`${endpoint}/v1/places/recent?bbox=${bbox}`)).json()) as RecentList;
const shown = places.map((p) => withRecentChanges(p, recent.changes ?? [], dataVersion));
```

**Values waiting for confirmation.** `unconfirmed_values` holds the values a traveller reported that wait for a second source before they change the place: a fact report from a website after a [human check](#websites-a-human-check), or from an app key without attestation, that the intake answered `held` with `not_attested` or `source_link`. There is one entry for each place, fact and value: `value` is the reported value, `received` when the intake received the earliest report of it, and `sources` how many independent sources (client networks, or devices without one) reported it. The list never says who sent it, from which device or network, or any note. Only facts with a fixed set of values are listed: never a contact, the address, or a fact that can hold free words (`FREE_TEXT_FACTS`, such as `operator` or `charge`). An entry leaves the list when the value goes live at the intake, when the change the apply run made from the report reaches the data's main branch, when the apply run refuses the report, or 90 days after it was received, when the rules stop counting it. A report the apply sends to a reviewer stays listed while it waits. Reports from a blocked contributor leave the list.

To ask travellers, take the place as you show it (with `withRecentChanges` laid over) and call `unconfirmedValuesFor(place, recent.unconfirmed_values ?? [])`, which gives that place's entries less any value it already has. Show each one beside the fact, for example "A traveller reported drinking water: yes. Not confirmed yet. Is it right?", with two answers:

- **Yes** sends an ordinary `fact` report of the same value. It is the second source: attested, it goes live at once, and without attestation the apply run puts the value live once two sources agree.
- **No** sends a `doubt` about the fact. While a report of a value waits for a second source, a doubt about that fact from another source counts against the report, not against the place's value: the intake answers it `held` (`waiting_value`), one such doubt sends the report to the AI reviewer at the next apply run, without waiting 7 days, and doubts from two sources on different client networks refuse it there, so the value leaves the list. They never count towards taking the place's own value down. A doubt about a fact with no waiting report works as before.

```ts
import { unconfirmedValuesFor, withRecentChanges, type RecentList } from "@opencampingdb/ocdb-js/feedback";

const shown = withRecentChanges(place, recent.changes ?? [], dataVersion);
for (const waiting of unconfirmedValuesFor(shown, recent.unconfirmed_values ?? [])) {
  const answer = await askTraveller(waiting.fact, waiting.value); // your own "Is it right?" prompt
  if (answer === "yes") await feedback.report({ place: shown.id, report: { kind: "fact", fact: waiting.fact, value: waiting.value }, consent: true });
  if (answer === "no") await feedback.report({ place: shown.id, report: { kind: "doubt", fact: waiting.fact }, consent: true });
}
```

Ask a traveller once for each entry, and not about a value their own install reported: its report already counts as one source, and a second report from the same source counts once.

**The newest release.** `release` names the newest data release once the release workflow has told the intake of it. When its `data_version` differs from the phone's, pass it to the release updater (section 10), at most once an hour. It is absent until the intake has been told of a release.

### What became of a contribution

Every item the intake accepts gets a progress record, from received to in the data. Ask with `feedback.progress(ids)`, by the id the intake answered when the item was sent: `outcome.id` in `onAnswered`, or `id` in a `sent` result. Keep that id with your own record of the contribution, and ask on launch and when the app shows the traveller their contributions.

```ts
import { progressInRelease } from "@opencampingdb/ocdb-js/feedback";

const progress = await feedback.progress(mine.map((c) => c.feedbackId)); // one answer per id, in the same order
for (const p of progress) {
  if (p.state === "in_data") showDone(p.id, progressInRelease(p, dataVersion) ? "in your data" : "in the next data release");
  else if (p.state === "refused") showRefused(p.id, p.reason);
  else showWaiting(p.id, p.state);
}
```

`progress` calls the public `GET /v1/feedback/progress?ids=fb_...,fb_...` at once and never queues. It asks for up to 100 ids a call (`MAX_PROGRESS_IDS`) and splits a longer list. An id that is not a feedback id, such as a photo's `pho_` id, is answered `unknown` without asking: ask the photo client's `photos.progress(ids)` for photos ([photos.md](photos.md), "What became of a photo"). It throws `ProgressRequestError` when the intake cannot be reached (`httpStatus` 0) or refuses the call (`httpStatus` is the HTTP code), so try again later. The states are `PROGRESS_STATES`:

| State | What it means | What to show |
| --- | --- | --- |
| `received` | The intake has it, and nothing is decided yet. `held_reason` says why when the intake held it at send time. | Sent, waiting for a decision. |
| `live` | The intake put it live when it was sent, and it is not in the data yet. | Live: it shows through the recent changes. |
| `waiting` | It needs more reports, or its place is not in the data yet. `reason` says which. | Waiting for others to confirm it. |
| `accepted` | The rules accepted it, and it is on its way into the data. | Accepted. |
| `held` | A reviewer decides it, as for a name, a description or an owner claim. | With a reviewer. |
| `refused` | Refused, with `reason`. `by` is `rules` when the rules refused it, or `reviewer` when a person closed the review without it. | Not taken, with the reason. |
| `in_data` | Its change is in the data, as of `in_data_at`. | Done. It shows from the next data release, or at once through the recent changes for a fact that went live. |
| `unknown` | The intake has no record of it: not sent to this intake, or more than 90 days without a change. | Nothing. |

`progressInRelease(progress, dataVersion)` is true when the change is `in_data` and its `in_data_at` is no later than the commit time in your release's `data_version`. A new place merged into another place answers `in_data` with `place` set to the place it went into. A record never carries the traveller's words, a device or a contributor. An owner claim's progress stops at `accepted` or `held`. A state this SDK does not know is answered `unknown`.

## 6. Reviews: contributors, reports and blocking

App stores ask any app that shows reviews to filter objectionable content, let people report it and block abusive users. The engine does each part, and the app supplies who wrote a review and the buttons.

```ts
await feedback.review({
  place,
  review: { stars: 4, text: "Flat sites, clean toilets.", visited: "2026-10", visited_nearby: true },
  contributor,
  consent: true,
});
```

A review is 1 to 5 whole stars, `text` of up to 2,000 characters (it may be empty) and the month of the visit, `YYYY-MM`, not in the future.

**Contributor.** Send `contributor` with every review, review report and erasure: an opaque id for the signed-in account, such as an HMAC of the account id with a key only your server knows. Never send a name, email or the raw account id. It is 16 to 128 characters of letters, digits, `_` and `-` (`isContributor`). The intake hashes it again with its own salt and the app's name before storing it, so the published id (`ctr_` and 16 hex characters) cannot be traced back to your account, and the same account has different ids in different apps. Reviews, review reports and erasures without a contributor get `400 contributor_required`, unless the install is attested with App Attest on iOS (section 7), whose key then stands in for an account. For photos the contributor value also decides who may remove and erase a traveller's photos, so keep it secret from other users, or give the app key `contributor_proof_key` so a removal needs a proof from your server ([photos.md](photos.md), "Prove the account for removal and erasure").

**What happens to a review.**

- One review per contributor per place: a newer one replaces the older. The replacement is published at the next apply run only when it comes from the install (or App Attest key) that sent the review it replaces, or when it carries a contributor proof the intake checked. Any other replacement is held for a person, and the earlier review stays until then.
- A review that passes the text checks is published at the next apply run, a contributor's first review too. Travellers can report one that should not be there (below). A review the intake held for a check goes to a person, or to the AI reviewer when it was held for its network.
- The review PR does not quote a held review's text. It names the inbox item, where a person reads the text before merging.
- Text sent word for word for another place is held for a person.

**Daily limits.** Each contributor may send 200 submissions a day (the app key can set `contributor_daily_limit`), and so may each install and each App Attest key. Each client network may send 500. An install's reports about one released place in a day count as one of the install's and the contributor's submissions, up to 100 reports a place, so a full edit of a place (`reportFacts`) costs the traveller one. The same goes for a new place the install added that UTC day, listed or held, including reports sent with `{ newPlace: ref }`. Each report still counts against the app's daily limit, the client network's and the App Attest key's. Past a limit the intake answers `429 rate_limited`, and the item stays queued.

**Was there.** Set `review.visited_nearby: true` only when your app saw the phone within its set distance of the place in the 60 days before the review, for example from a check or a saved visit. Never send the location. It is published with the review so apps can show it. An app key with `requires_visited_nearby` refuses reviews without it (`400 visited_nearby_required`).

**Reporting a review.** Every published review has a stable `id`. Give each review a Report action:

```ts
import { REVIEW_REPORT_REASONS } from "@opencampingdb/ocdb-js/feedback";
// spam_ad, offensive, off_topic, fake, personal_details

await feedback.reportReview({ place, review: "rev_01JCXK3M8Q4R5S6T7V8W9X0YZA", reason: "offensive", contributor, consent: true });
```

Every report goes to a person on the `feedback/review` PR, who looks at reported reviews within 24 hours. Reports from three different contributors, on three different client networks, hide the review at the next apply run, until the person decides. A person can hide a review, or block its contributor: everything a blocked contributor sends is refused (except a request to erase their own reviews, or to remove or erase their own photos), and their reviews are left out of the release and the rating. For personal details or a takedown, a person removes the review from the data, which lists its id in `moderation/removed_reviews.json`, so a removed review is never written back.

**Erasing a traveller's reviews.** When a traveller deletes their account, or deletes their data in your app, remove every review they wrote:

```ts
await feedback.eraseReviews({ contributor, consent: true });
```

Send the same `contributor` value their reviews were sent with. The next apply run takes every one of their reviews out of the data, on every place, works out the ratings again, and drops any review still waiting for a person. Reviews they sent before the erasure are refused in whichever later run decides them, including a review of a new place that was still waiting for the place to reach the data, for as long as the erasure stays in the apply run's 90 day history. The erasure is queued and retried like other feedback, and a full queue never drops it (section 8). Its progress is `accepted` once a run has decided it, and the reviews leave the data when the automatic PR merges. It is honoured for a blocked contributor too, and erasing a contributor with no reviews succeeds. The data repository is a public git repository, so earlier commits still hold the removed lines: they leave the release, the ratings and the current files, not the history.

The contributor value is all an erasure names, so on an app key without `contributor_proof_key` anyone who learns it and holds the app key could erase that traveller's reviews. Keep it secret from other users, or give the app key `contributor_proof_key` ([self-hosting.md](self-hosting.md)): the intake then takes an erasure only with a proof your server signed for the signed-in account, with `action: "review_erasure"` and `photo: "*"`, the same as for photos ([photos.md](photos.md), "Prove the account for removal and erasure"):

```ts
// On your server, for the signed-in account only:
const proof = await signContributorProof(privateKey, { app: "example-app", contributor, action: "review_erasure", photo: "*", issued: now, expires: now + 600 });
// In the app:
await feedback.eraseReviews({ contributor, contributorProof: proof, consent: true });
```

Photos are erased separately, with the photo client's `erasePhotos`, on your own photo service.

**Proving a review.** A review that replaces the contributor's earlier review of the place from another install is held for a person, so a traveller who reviews from a new phone waits for one. From SDK 0.32.0 your server can sign a proof for a review, with `action: "review"` and `photo: "*"`, and the app sends it with the review. With `contributor_proof_key` on the app key, the intake checks it and marks the stored item `proved`, and the replacement is published at the next apply run:

```ts
// On your server, for the signed-in account only:
const proof = await signContributorProof(privateKey, { app: "example-app", contributor, action: "review", photo: "*", issued: now, expires: now + 600 });
// In the app:
await feedback.review({ place, review, contributor, contributorProof: proof, consent: true });
```

A proof is optional for a review. The intake takes a review without one as before, and a proof that is wrong or has expired by the time a queued review is sent counts as none: the review is taken, and a replacement from another install waits for a person. The proof is checked and never stored.

**Blocking on the phone.** Published reviews carry `contributor`, so let a traveller hide everything from one contributor on their own phone, straight away, and keep that list on the device. Hide a review the traveller reported straight away on their phone as well. The data catches up at the next release.

**Photos.** Open Camping DB takes no photos. To add photos to your app, run your own photo service with the photo kit: [photos.md](photos.md).

### Trust from a track record

A signed-in traveller earns trust when other sources confirm five of their edits: another traveller, on another device and client network, later reports the same value for a fact they set, or checks a new place they added and finds it there, nearby. Each edit counts once, however many sources confirm it. Once trusted, the contributor's new places are listed on the recent list at once, even from an app key without attestation, and their contacts go live once they pass the [contact checks](#contacts-and-addresses), without a second device. Everything else they send is weighed as before.

Only items that carry the `contributor` your app sent count, so send it with every report from a signed-in traveller. Items from a signed-out install, whose id stands in for a contributor, and items from a website's human check never earn or use trust. A confirmation counts only when it went live, came from an attested install or a signed-in traveller (never through a website's human check, so a traveller cannot confirm their own edits from a browser), and came from another device, client network and contributor. Trust is withdrawn at once when a doubt about one of the contributor's edits is upheld: doubts, contact reports or removal reports take down a value or a new place they sent; the AI reviewer keeps a doubted value down, refuses their contact, puts back what their name, kind or location change replaced, or takes their new place down; or a person leaves their value or new place out when merging the review PR. The count then starts again from their edits sent after that. A blocked contributor is never trusted. A decision settled by trust says "trusted contributor" in its progress reason.

The apply run keeps each track record and sends the intake the trusted contributors after every run, so trust earned or withdrawn reaches the intake within one run.

## 7. Prove the app with App Attest or Play Integrity

An app key with `requires_attestation` takes feedback (everything but owner requests) only from a genuine copy of the app on a sound device. Without proof the intake answers `401 attestation_required`, and with proof that fails `401 attestation_invalid`. The SDK calls your `attest` function each time it sends, with the exact body and its SHA-256 (lower case hex), and adds the headers it returns. A flush calls it once for each batch, over the batch's body.

```ts
import { Platform } from "react-native";
import { createFeedbackClient } from "@opencampingdb/ocdb-js/feedback";

export const feedback = createFeedbackClient({
  // ...the options from section 3
  attest: async ({ bodySha256 }) => (Platform.OS === "ios" ? appAttestHeaders(bodySha256) : playIntegrityHeaders(bodySha256)),
});
```

If `attest` throws or runs past `timeoutMs`, the item stays queued and is tried later. If the intake refuses the proof, the item also stays queued and is tried again with backoff, and the client calls your `onAttestationRejected(error, refusal)`. For `attestation_invalid`, `refusal` holds the intake's `reason` code and `details`. Drop the stored App Attest key only when `keyIsUnusable(refusal?.reason)` is true, so a fresh key registers before the next try. Every other refusal keeps the key. The codes are listed in the [SDK README](../packages/sdk/README.md#refused-proof).

**iOS, App Attest.** Once per install, generate a key, get a challenge and register the attestation:

1. `POST /v1/attest/challenge` with your `x-app-key`. The answer is `{ "challenge": "..." }`, usable once within 5 minutes.
2. Call `DCAppAttestService.attestKey` with the key id and the SHA-256 of the challenge text (its UTF-8 bytes) as `clientDataHash`.
3. `POST /v1/attest/register` with `{ "key_id": "<base64 key id>", "attestation": "<base64 attestation object>", "challenge": "<the challenge>" }`. The key id is base64 of its 32 bytes, in the standard or URL-safe alphabet, with or without `=` padding: every spelling of the same bytes names the same key, and a key id that is not 32 bytes answers `400`. `201` means the key is registered. Keep the key id.

For each submission, call `generateAssertion` with the key id and `bodySha256` (as bytes) as `clientDataHash`, and return `x-attest-platform: ios`, `x-attest-key-id: <key id>` and `x-attest-assertion: <base64 assertion>`. The intake checks the signature against the registered key, that it is for this app, and that its counter has risen since the last one, so an assertion cannot be replayed. With Expo's `@expo/app-integrity`, which hashes the string you pass itself, call `attestKeyAsync(keyId, challenge)` and `generateAssertionAsync(keyId, body)` with the body text, not its hash. Keys from development builds work only with an app key whose `ios.environment` is `development`.

Development builds cannot attest (the Simulator has no App Attest), so give them a separate app key without `requires_attestation`.

When your app sends no `contributor`, an attested iOS install gets one from its key. The key also counts as a second signal beside the account: it has its own daily limit, so one account cannot post from scripts.

**Android, Play Integrity.** Use a standard request with `bodySha256` as the `requestHash` (with `@expo/app-integrity`, `requestIntegrityCheckAsync(bodySha256)`), and return `x-attest-platform: android` and `x-attest-token: <token>`. The intake asks Google to decode the token and checks that it is for this request, from your package (and signing certificate, when the app key lists them), made within the last 5 minutes, that Play recognises the app and that the device meets device integrity. Google's default is "up to 10,000 total requests per day across all installs" for each app, and batches keep an app well under it ([Batches](#batches)).

### Websites: a human check

A website cannot attest, so its app key sets `requires_human_check` with a Cloudflare Turnstile widget made for the site ([self-hosting.md](self-hosting.md)). The SDK runs in the browser with `localStorage` as its storage, and calls your `humanCheck` function each time it sends, with the exact body and its SHA-256 (lower case hex). Return a fresh Turnstile token made with that SHA-256 as its `cData`. The SDK sends it in `x-human-check`, and the intake checks with Turnstile that the token is good, was served on one of the key's hostnames, and was made for this body. Each token works once, so make a new one on every call. With an invisible widget:

```ts
import { createFeedbackClient } from "@opencampingdb/ocdb-js/feedback";

export const feedback = createFeedbackClient({
  // ...the options from section 3, with a storage adapter over localStorage
  // A widget made for each send, since its cData is the body's hash, and removed once it answers.
  humanCheck: ({ bodySha256 }) =>
    new Promise((resolve, reject) => {
      const id = turnstile.render("#human-check", {
        sitekey: SITE_KEY,
        execution: "execute",
        cData: bodySha256,
        callback: (token) => (turnstile.remove(id), resolve(token)),
        "error-callback": () => (turnstile.remove(id), reject(new Error("no human check"))),
      });
      turnstile.execute(id);
    }),
});
```

If `humanCheck` throws, the item stays queued and is tried on a later send or flush, which may be on a later visit. Call `flush()` once the widget is ready on each page, so waiting items go. A request without a token, or with a token Turnstile refuses or that was made for another site, body or form, is dropped silently: the intake answers it exactly as it answers an accepted item (`202` with an id, or each item of a batch so), stores nothing, and its progress reads `received` and never moves on. So a bot learns nothing from the answer, and neither does your page: a misconfigured widget looks like it works. Test your set-up once by sending a report and checking that it reaches the review PR, or ask the intake's maintainer to check its silent drop counts ([self-hosting.md](self-hosting.md#silent-drops)). Make a fresh token for every call, since a token sent twice fails and its item is lost. `503` means Turnstile could not be reached, and the item stays queued.

A human check shows that a person filled in the form, not that the device or app is genuine. So a website key may send only fact reports of fixed-value facts, doubts, contact reports (a phone, website or address is wrong) and closed, name, kind and wrong_location reports, and the intake weighs them as unattested: a fact the place has no value for goes in at the next apply run ([gap fills](#reports)), and any other fact waits for a second source on another network, and is listed on the recent list in `unconfirmed_values` meanwhile, so apps can ask their travellers to confirm it ([The recent list](#the-recent-list)), and a closed report leaves the place open until a second source agrees. Reviews, photos, new places, contacts and addresses, facts that hold free words (opening hours, the operator and charges), and fact reports and doubts of the facts only app users set (`nudist`, `crocodiles`, `sharks`, `marine_stingers`, `dangerous_when_wet` and `over_50s`, `APP_ONLY_FACTS` in `packages/intake/src/humancheck.ts`) answer `403 type_not_allowed_for_app_key`.

A website report may be first-hand with `first_hand: "says_so"`, when the traveller answered yes to the question in "First-hand reports". A website has no device location to go on, so `seen_nearby` from a website key answers `403 type_not_allowed_for_app_key`, before the intake checks the token.

## 8. Flush, answers and the queue

### Flush when the app comes back

Queued items are retried with backoff: 15 to 30 seconds after the first failure, doubling with each failure up to 3 to 6 hours (`backoffDelay`). Call `flush()` when the app returns to the foreground, as the quick start does, so a queue built up offline goes out promptly. `flush()` resolves with counts, `{ sent, dropped, remaining }`, and `pending()` gives the number of items waiting.

`flush({ ignoreBackoff: true })` tries every queued item now, for example when the app opens on good signal after a day offline. It skips the client's own backoff, but each item still waits out a wait the intake gave it (a 429 with `Retry-After`, or a batch item's `retry_after`). An item waiting for a new place's id still waits, and items older than `maxQueueAgeMs` are still dropped.

```ts
import { AppState } from "react-native";

const sub = AppState.addEventListener("change", (state) => {
  if (state === "active") void feedback.flush({ ignoreBackoff: true });
});
```

### Connecting answers to your records

A new place's id arrives only to the send that carried it: the `report()` call when it went at once, or a later flush when it was queued. To hear every answer either way, give each submission a `ref` of your own (1 to 100 characters, `MAX_REF_LENGTH`, such as your record's id) and pass `onAnswered` when you create the client. The client keeps `ref` with the queued item and never sends it. `onAnswered({ ref, type, outcome })` is called once for each queued item when it is settled, whether by the call that submitted it or by a later flush, after the queue is saved. Errors it throws are caught and never stop the queue.

```ts
import { createFeedbackClient, newPlaceId, type Answer } from "@opencampingdb/ocdb-js/feedback";

export const feedback = createFeedbackClient({
  // ...the options from section 3
  onAnswered: async ({ ref, type, outcome }: Answer) => {
    if (!ref) return;
    if (outcome.kind === "dropped") return drafts.markRefused(ref, outcome.httpStatus); // 0 when dropped unsent
    if (type === "report" && (await drafts.isNewPlace(ref))) await drafts.setPlace(ref, newPlaceId(outcome.id));
    if (outcome.state === "live") await drafts.markLive(ref);
    else if (outcome.state === "held") await drafts.markHeld(ref, outcome.heldReason); // undefined for a code this SDK does not know
    else await drafts.markSent(ref);
  },
});
```

`outcome` is `{ kind: "sent", id, state?, heldReason? }` or `{ kind: "dropped", httpStatus, reason? }`. `httpStatus` is the intake's refusal, or 0 when the client dropped the item unsent: older than `maxQueueAgeMs`, pushed out of a full queue, or (with `reason: "new_place_dropped"`) waiting for a new place that was dropped. An item still waiting to be retried has no answer yet.

Never match an answer to your own record by comparing content. The client normalises a submission before it queues it: a location is rounded to 6 decimal places (`sdkCoordinate`), and names, descriptions and the operator are trimmed. To keep exactly what was queued, tidy the traveller's words with `tidyName` and `tidyText`, round a location with `sdkCoordinate`, and store those values.

Owner requests and photo uploads are sent at once and answer directly, so they take no `ref`.

### Live or held

The intake decides fact reports, contact reports, doubts, clears and new places when they arrive, and says what it decided. A `sent` outcome, and the `sent` result of a call that sent at once, then carries `state`: `live` when the change shows at once on the recent list, or `held` when it waits for a reviewer, with `heldReason`. A `commons_mismatch` report is always `held` (`commons_report`). Other kinds of item come back with neither, and the apply run decides them. The apply run still writes every item into the data, and may yet decide a live item differently, for example when two reports collide in one run: the change then leaves the recent list.

The codes are exported as `HELD_REASONS` and the type as `HeldReason`. Show your own message for each. `itemDecision(answer)` reads `state` and `heldReason` from an intake answer you fetched yourself.

| `heldReason` | Why |
| --- | --- |
| `not_attested` | The report was not from an attested install: a person reads a contact, a fact the place has no value for goes in at the next apply run as a gap fill, and a second device has to agree on any other change. A new place is not listed, and the AI reviewer decides it once it passes the location, duplicate and text checks: a person sees it only when the reviewer is unsure. On a doubt, or a confirmation of a fact doubts took down, none of the reports counted was attested. |
| `owner_value` | The place's owner set the value. |
| `disagreement` | Another source reported a different value within 90 days. On a doubt, as many sources confirm the value as doubt it, or more. |
| `link_check` | A link failed `contactProblem` or the malware check. |
| `text_check` | Free text failed the text checks. |
| `unconfirmed` | A contact report from one source, or with none attested. |
| `no_contributor` | A new place sent without a contributor. |
| `daily_cap` | The contributor, their network or their install's App Attest key has had 50 live changes today (UTC). A fact report that fills a gap (the place has no value for that fact) is still decided at the next apply run by the usual rules. A new place goes to the AI reviewer, as one held for `new_place_cap` does, once its links pass the malware check. A link among the gap fills goes to a person, and so does every other item held for it. |
| `ai_check` | The AI check flagged its free text. |
| `check_unavailable` | A check could not run, so it waits rather than going live unchecked. |
| `unknown_place` | The intake does not have the place yet, such as a place newer than the last release. |
| `blocked` | The contributor is blocked. |
| `no_value` | A contact report or doubt about a fact the place does not have. |
| `invalid_value` | Not a valid value for the fact. |
| `single_doubt` | One traveller doubts the fact, so a reviewer reads it. The fact stays. |
| `protected_source` | A doubt about a fact from OSM or the owner, which doubts never take down. |
| `taken_down` | A report of a value doubts took down: it comes back when two new travellers confirm it. |
| `not_seasonal` | `pets_months` for a place whose `pets` is not `seasonal`, so a person checks it. |
| `unlikely_charge` | A `charge` or `charge_powered` over 250 AUD a night, or more than 50% above or below the place's current charge, so a person checks it. |
| `commons_report` | A report that a Commons photo is not of the place. Hide it for the traveller who sent it: a reviewer decides, and two sources hide it for everyone. |
| `not_own_value` | A `clear` of a value another traveller set, or one the intake cannot tie to this install, so a person decides. |
| `ai_cap` | Not given at send time. The AI reviewer was unsure, and its second model's monthly spending cap was reached, so a person decides. It shows on the item's progress. |
| `repeated_text` | Its free text is nearly the same as text three other sources sent in the last 30 days, so the AI reviewer reads it: a person sees it only when the reviewer is unsure. |
| `contact_check` | A contact the automatic contact checks have not passed yet: the place's website does not show it, or its check could not finish in time at send time, or it is a website or address, which only the apply run checks. The apply run's full check decides it, and one that fails goes to the AI reviewer. |
| `network_reputation` | The report came from an attested install on a network on the intake's public list of abusive addresses, so the AI reviewer reads it before it counts, and a person when the reviewer is unsure or the owner set the value. Reviews, checks and other reports from such an install are held the same way, though only the items the intake decides are answered `held`. The reviewer approves a held review unless it reads as spam or advertising, or contains drugs, violence, bad language or sexual content, and confirms a held fact that fills a blank unless it reads as spam or is impossible for the place. The same item from an install that is not attested, or from a website, is dropped silently. |
| `source_link` | A fact report without attestation that carries a source link. The apply run reads the page: the value goes into the data when the page shows it, or when a second source agrees. |
| `disputed` | The place is frozen: three or more sources sent conflicting values for one of its facts within 24 hours. No fact report, doubt, clear or contact report changes the place until a reviewer settles the value, or for 14 days when no one does, and then reports are decided as usual. |
| `implausible_location` | A new place the map data puts in the sea or a lake, on a major road's carriageway or inside a building footprint. It is not listed, and the AI reviewer checks it: a person sees it only when the reviewer is unsure. A remote place is never held for being remote. |
| `new_place_cap` | A new place past the contributor's first 50 new places this UTC day (the install's, without a contributor). It is taken (`202`), and its install's reports about it that UTC day count as one edit, but it is not listed: the AI reviewer checks it, and approves, merges or takes it down as it does a new place without attestation. A person sees it only when the reviewer is unsure. |
| `waiting_value` | A doubt about a fact while another source's report of a new value for it waits for a second source (an [unconfirmed value](#the-recent-list)). It counts against that report: one sends it to the AI reviewer, and two from sources on different client networks refuse it. The place's fact stays. |

Being held is not a refusal: a reviewer (a person, bot or AI the maintainers allow) decides the item. A code this SDK does not know is left out of `heldReason`, and `state` is still `held`.

### What keeps or drops an item

An item is dropped only on the intake's own refusal, which is always JSON with a string `error`. Offline, a timeout, 408, 429, 5xx, a refused proof, and a 4xx answer without that JSON, such as a firewall's or a proxy's HTML page, keep the item to try again with backoff, so a block page in front of the intake never empties a queue. A `Retry-After` or a batch item's `retry_after` waits at most a day.

**A full queue.** Past `maxQueueLength` (default 100) the oldest item is dropped unsent, but never an erasure (`eraseReviews`, and on the photo client `erasePhotos` and `removePhoto`): the oldest item of another kind goes instead, and when only erasures are left, all of them are kept. Items being sent at that moment stay too, and are not counted. `onAnswered` hears of each item dropped this way with `httpStatus` 0, and a call whose own item was dropped answers `rejected` with `httpStatus` 0. Items older than `maxQueueAgeMs` (default 30 days) are dropped the same way at the next flush.

**Timeouts.** Each request to the intake, including reading its answer, and each `attest` call is given up on after `timeoutMs` (default 30 seconds) and treated as offline. The client passes an `AbortSignal` as `signal` in the fetch's `init`, and abandons a fetch that ignores it. Flushes run one at a time, so a call that waits for its answer waits for a flush under way, each of whose requests gives up after `timeoutMs`. A new item is saved at once, also while a flush is under way, so `{ wait: false }` never waits for the network.

**A wrong clock.** A queued item whose `queuedAt` is ahead of the phone's clock was queued while the clock was ahead, so the next flush counts it as queued now and it is due at once. No item waits past the longest backoff, 6 hours, from the flush, or a day when the intake asked it to wait.

**A failed save after a send.** When the queue can't be saved after a flush has sent or dropped items (storage full, say), the call still answers from what the intake said, and `onAnswered` is still called. The stored queue still holds those items until a later save succeeds, and after a restart they go again under the same idempotency keys, so the intake stores each once. A `flush()` that settled nothing rejects with the storage error. A call whose own items were saved answers `queued` then, as they are. A call rejects with the storage error only when its items were not saved.

**An unreadable queue.** When the stored queue can't be read (a write cut short, or text that is not a list), the client moves its text to `<storagePrefix>.queue.corrupt`, which keeps the latest such text, before anything is saved over it, starts again with an empty queue, and calls `onQueueUnreadable({ keptAt })`. The items in that text are not sent and `onAnswered` is not called for them, so report it, for example to an error tracker. The hook is not waited for, and errors it throws are caught.

```ts
const feedback = createFeedbackClient({
  // ...the options from section 3
  onQueueUnreadable: ({ keptAt }) => reportToTracker("feedback queue unreadable", { keptAt }),
});
```

### Batches

A flush sends its due items together, up to `maxBatchSize` (default 50) in one `POST /v1/feedback/batch`, with one attestation over the whole batch body. On Android that is one Play Integrity token a batch instead of one an item, so an app's daily allowance of tokens carries up to 50 times as many items. A flush with one item due sends it alone to `POST /v1/feedback`.

Each item in a batch is answered and settled as it would be alone: sent, dropped on a refusal, or kept on a 429 with its own `retry_after`. An item waiting for a new place's id goes in the next batch of the same flush once an earlier batch has given the new place its id. When the whole batch fails (offline, 408, 429, 5xx or a refused proof), every item in it is kept and the flush stops. When the intake refuses the batch itself with its own 400, 403 or 413, the client sends that batch's items again one at a time, so each gets its own answer. A 401 `invalid_app_key` drops every item of a batch at once. An intake without the batch route answers 404 or 405, and the client then sends one item at a time for the rest of its life. Owner requests and photos are never batched.

Each item keeps one idempotency key every time it is sent, alone or in a batch, so an intake that took it before answers the same again and stores it once ([self-hosting.md](self-hosting.md), "Idempotency keys"). Nothing in the app needs to change for this.

### The stored queue belongs to the SDK

The keys under the storage prefix (`ocdb.feedback.` and `ocdb.photos.` by default) are private to the SDK. What they hold and how it is laid out may change in any release, so an app never reads, parses or writes them. A server that sends on behalf of many installs, one client each, passes each install's own device id as the `deviceId` option instead of writing the device key. To ask about the queue, use these calls on either client. Each answers for its own client's queue, and the two below make no request and change nothing in it. The one write they can cause is a single save of new idempotency keys, when one of them is the client's first call over a stored queue that holds an item with a key the intake would refuse.

`queueSummary()` says how the queue stands, in counts and times only, so it is safe to send to an error tracker: it never holds what a traveller wrote, the device or the contributor.

```ts
const summary = await feedback.queueSummary();
// { items, tried, oldestQueuedAt, mostAttempts, types, nextAttemptAt, intakeWaitUntil, waitingForNewPlace }
const stuck = summary.oldestQueuedAt !== null && Date.now() - summary.oldestQueuedAt > 3 * 24 * 60 * 60 * 1000;
if (stuck && summary.intakeWaitUntil === null) reportToTracker("feedback queue stuck", summary);
```

`intakeWaitUntil` is the end of the longest wait the intake asked for that is not over yet, or null, so a queue the intake asked to wait is not reported as a fault. `nextAttemptAt` is when the next item is due, or null when every item is due now or waits for a new place. On the photo client `waitingForNewPlace` is always 0, because its photos waiting for a new place are not queue items: they are in `queuedRefs().waitingPhotoKeys`.

`queuedRefs()` answers the `ref` of each item still queued, in queue order, then of each item already settled whose answer `onAnswered` has not finished with yet, leaving out items queued without one. So an app can tell an item still with the SDK from one that is lost. On the photo client it also answers `waitingPhotoKeys`, the `key` of each photo still waiting for a new place's id: keep those files.

```ts
const { refs } = await feedback.queuedRefs();
const unsent = new Set(refs);
for (const draft of await drafts.all()) if (!unsent.has(draft.id)) await drafts.markLeftQueue(draft.id);

const { waitingPhotoKeys } = await photos.queuedRefs();
await photoFiles.deleteAllExcept(waitingPhotoKeys);
```

## 9. Show the attribution

Wherever Open Camping DB data appears, show `ATTRIBUTION`:

```tsx
import { Text } from "react-native";
import { ATTRIBUTION } from "@opencampingdb/ocdb-js/feedback";

export const Attribution = () => <Text style={{ fontSize: 11, opacity: 0.7 }}>{ATTRIBUTION}</Text>;
```

## 10. Keeping the data current

Each Open Camping DB release comes as an SQLite database, `ocdb.sqlite.gz`, with changesets that update the databases of the last 50 releases to it. The tables, columns and indexes, and how the changesets are made, are in the data repository's [The SQLite database and changesets](https://github.com/opencampingdb/data/blob/main/docs/connecting/sqlite-and-changesets.md). `format_version` in the manifest names the version of the records, and `layout_version`, in the manifest and in the database's `release` table, names the version of the tables. No changeset crosses a change of layout. Releases are at format 13 and layout 3, which added the `localities` table. The database has no full-text index: [Searching places](#searching-places) shows how an app builds its own.

### The release updater

`createReleaseUpdater` keeps the app's copy of the database at the newest release. The app gives it an adapter over its own SQLite library, four calls and an optional fifth:

```ts
import { createReleaseUpdater } from "@opencampingdb/ocdb-js/feedback";

interface ReleaseDatabaseAdapter {
  currentDataVersion(): Promise<string | null>; // release.data_version, or null with no database
  currentLayoutVersion(): Promise<number | null>; // release.layout_version, or null with no database
  applyChangesets(chain: Uint8Array[]): Promise<void>; // the whole chain in order, in one exclusive transaction, all or nothing, on a connection of its own
  replaceDatabase(bytes: Uint8Array): Promise<void>; // swap the whole file in one step
  candidateDataVersion?(bytes: Uint8Array): Promise<string | null>; // optional: release.data_version in a downloaded file, before the swap
}

const updater = createReleaseUpdater({
  adapter,
  readableLayouts: [3], // the layout versions this build reads
  readableFormats: [13], // the format versions this build reads
  gunzip, // where there is no DecompressionStream, as in React Native
  // fetch: defaults to globalThis.fetch, which must follow redirects
  // manifestUrl: defaults to DEFAULT_MANIFEST_URL, the data repository's latest manifest.json
  // storage: optional, such as AsyncStorage, to remember a release that did not match, or an apply that failed, across restarts
});

const known = recent.release?.data_version; // the recent list's newest release, when it names one
const result = await updater.update(known === undefined ? {} : { knownDataVersion: known });
// { status: "up_to_date" | "updated" | "replaced" | "older_release" | "layout_unsupported" | "format_unsupported" | "failed", dataVersion, reason?, cause?, applyError? }
```

`createReleaseUpdater` throws `TypeError` when `readableLayouts` or `readableFormats` is empty or holds anything but whole numbers, when `maxChangesetUnpackedBytes` is given and is not a whole number above 0, and when there is neither `gunzip` nor `DecompressionStream`. `update()` does this:

1. When `knownDataVersion`, the recent list's `release.data_version`, is the database's own, it answers `up_to_date` with no request.
2. Otherwise it fetches the manifest, one request. When its `format_version` is higher than every one in `readableFormats`, it keeps the database and answers `format_unsupported`: the records have changed in a way this build can't read. A lower format is read, as the data repository's [Format versions](https://github.com/opencampingdb/data/blob/main/docs/connecting/format-and-updates.md#format-versions) says. When its `layout_version` is not in `readableLayouts`, it answers `layout_unsupported`. When its `data_version` and layout are the database's own, it answers `up_to_date`. When its `data_version` is older than the database's own (an older release marked latest), it changes nothing and answers `older_release`. A manifest whose `data_version` is not a release name (`<yyyymmdd>T<hhmmss>Z-<short sha>`, the short sha in lower-case hex), or is dated more than 7 days ahead of the phone's clock, or whose database url is not https, fails with `manifest` before anything is downloaded. `dataVersionProblem(dataVersion)` applies the same rule. A release refused for its date answers `{ status: "failed", reason: "manifest", cause: { name: "ManifestInvalid", message } }`, where `message` says the `data_version` is dated more than 7 days ahead of the clock, and the database stays on its release. The usual cause is a phone whose clock is set wrong, more than 7 days slow: the updater refuses every release until the clock is right, so when you see this reason with that message, ask the traveller to check the date and time on their phone. A database whose own `data_version` breaks that rule is not kept as newer: the updater moves it onto the manifest's release.
3. It uses only changesets served from the same release downloads as the database: a changeset url, parsed as `fetch` reads it, must have the database url's origin and a path under the database url's path less its last two parts (on GitHub, `https://github.com/<owner>/<repo>/releases/download/`). Any other entry is ignored. It downloads the whole database when the app has none, when the layout differs from the database's, when no chain of changesets leads from the database's `data_version` to the newest, when the chain is more than 50 files (`MAX_CHANGESET_CHAIN`), when the chain's files add up to at least the database's own `bytes`, when the manifest gives every `unpacked_bytes` and the chain's add up to at least the database's, or when a changeset on it is larger unpacked than `maxChangesetUnpackedBytes` (below), and answers `replaced`.
4. Otherwise it takes the chain with the fewest files, and of two as short, the one with more daily changesets. It downloads every file on it and checks each one's `bytes` and `sha256` before applying any, undoes gzip, hands the whole chain to one `applyChangesets` call, and answers `updated`. With `maxChangesetUnpackedBytes`, a changeset larger than it once gunzipped, which a manifest without `unpacked_bytes`, or one that understates it, can hide, stops the chain before anything is applied. The updater reads the gzip trailer's size first, so such a file is usually dropped without being gunzipped, and the updater downloads the whole database instead.
5. When `applyChangesets` throws, the updater first reads the database's release. If it is already the manifest's (the commit went through and something after it threw, such as closing the transaction), it answers `updated`, without `applyError`, so that error is not reported. Otherwise the adapter has left the database on the release it started from, so the updater downloads the whole database in its place. It answers as for any whole database (`replaced` when it worked) and adds `applyError`, `{ name, message }`, the error the apply threw, so the app can still report it. The manifest is remembered (step 8), and later runs for it take the whole database without applying the chain again, so an apply that fails the same way each time can't keep the phone on an old release, and it is tried once per manifest. When that whole database is downloaded and then fails `checksum` or `gunzip` (a download longer than the manifest's `bytes` among them), or fails `read` or `replace` on two runs in a row (as a full disk can make it, and a `read` and a `replace` count as the same failure), it is not downloaded again for that manifest either: later runs answer `failed` with the last reason and the cause `WholeDatabaseHeld`, without a download. A first `read` or `replace` failure, which can pass (a database that is locked), a download that stopped short with fewer bytes than the manifest's `bytes` (`checksum` with the cause `SizeMismatch`), and a download that fails with `network` are tried again on the next run. A newer manifest, which releases bring several times a day, tries changesets again. Any throw counts, so retry a passing problem, such as a busy database, inside `applyChangesets`.
6. After the chain it reads `data_version` back. When that is not the manifest's, it downloads the whole database and replaces the one the chain left, and answers `replaced`.
7. When the adapter has `candidateDataVersion`, the updater asks it for the release a downloaded whole database holds before it calls `replaceDatabase`, and swaps the file in only when that is the manifest's `data_version`. Otherwise it answers `failed` with `mismatch` and the database is not touched, so a manifest that points at an older file can't roll the app back. Without the call the release is read only after the swap, so give your adapter this call. It may write the bytes to the file it would swap in and keep that file for `replaceDatabase`, as the Expo adapter below does. The Expo adapter also refuses a file that holds a trigger or a view, which the updater answers as `failed` with `read`, leaving the database as it was.
8. A manifest whose database did not hold its release is remembered by its `data_version` and the database's `sha256`, and answered `failed` with `mismatch` without a download until the manifest changes. A manifest whose chain failed to apply is remembered the same way, and takes the whole database straight away, as is one whose whole database then failed (step 5). The updater remembers one manifest in memory, and in `storage` under the key `ocdb.release.failed` when you pass `storage`, so an app that calls `update()` on each launch does not download the whole database each time after a mismatch, or apply a failing chain each time. It forgets it when an update answers `updated` or `replaced`.

A second `update()` call made while one is running gets the running one's result, whatever its options, so two parts of the app asking at once apply one chain.

`update()` never throws. On any failure it answers `failed` with a `reason`: `network` (a request failed or answered other than 2xx), `manifest`, `checksum`, `gunzip`, `read` or `replace` (that adapter call threw), or `mismatch`. A thrown `applyChangesets` is not a failure of its own: the updater answers `updated` when the database is on the manifest's release all the same, else takes the whole database, and `applyError` says why the apply failed, whether that worked or not. `apply` stays in the `ReleaseUpdateReason` type and is no longer answered. `cause`, `{ name, message }`, says what went wrong behind it: the error a request, gunzip or adapter call threw (its name and message, no stack), or for the updater's own checks `HttpStatus`, `SizeMismatch`, `ChecksumMismatch`, `ManifestInvalid` or `ReleaseMismatch` with what it found, cut to 500 characters (`MAX_CAUSE_MESSAGE`). Report both, and `applyError` when it is there: `reason` groups failures, and `cause` tells two of them apart. Nothing is applied until every file has passed, and the chain is one transaction, so a failure leaves the database on the release it started from. A failed replace leaves the old database in use. `dataVersion` is always the release the app's database holds after the run, so compare contribution progress against it (`progressInRelease`).

Ask only when the recent list names a release other than the phone's, and at most once an hour. Never run the updater on a timer: every phone asking on a schedule adds up to load that GitHub's Acceptable Use Policies let it throttle.

Gzip is undone with `DecompressionStream` where the runtime has it, as in browsers and Node. React Native 0.88 and Expo SDK 58 don't provide it, so pass `gunzip`, a function from the gzipped bytes to the plain bytes, such as `gunzipSync` from the pure JavaScript [`fflate`](https://www.npmjs.com/package/fflate) package. The fetch must answer `arrayBuffer()`. In an Expo app pass `fetch` from `expo/fetch`: its `arrayBuffer()` hands JavaScript the native download without copying it, where React Native's own fetch reads a body through a base64 data URL and makes more copies of the file.

### Keep the traveller's own data apart

A changeset expects the release tables exactly as the release left them, and a whole database replaces them. So treat the release database as read only: add no rows, tables or triggers to it. Keep what the traveller makes, such as the places they added, their edits to released places, and links from the ids the app stored to the places they moved to, in a database of the app's own, attach the release to it, and read both through views.

```sql
-- In the app's own database, traveller.sqlite.
CREATE TABLE IF NOT EXISTS added_places (
  id TEXT PRIMARY KEY, -- the ocdb_ id from newPlaceId once the report is sent
  name TEXT,
  kind TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  record TEXT NOT NULL, -- the place as the app shows it, as JSON
  added TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS place_edits (
  place TEXT PRIMARY KEY, -- a released place's id
  name TEXT, -- NULL keeps the release's
  kind TEXT,
  facts TEXT, -- a JSON object of the facts the traveller set, laid over the release's
  edited TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS merged_ids (
  id TEXT PRIMARY KEY, -- an id the app stored
  merged_into TEXT NOT NULL -- the place it now points at
);
```

With the release database open as `main` and the app's own attached as `own`, these views read both. A view in `main` cannot name a table in an attached database, and the release database is read only, so make them `TEMP` views, again each time the connection opens:

```sql
CREATE TEMP VIEW all_places AS
SELECT p.id, COALESCE(e.name, p.name) AS name, COALESCE(e.kind, p.kind) AS kind, p."group", p.lat, p.lon, p.state,
  CASE WHEN e.facts IS NULL THEN p.record
       ELSE json_set(p.record, '$.facts', json_patch(json_extract(p.record, '$.facts'), e.facts)) END AS record,
  'release' AS source
FROM main.places AS p
LEFT JOIN own.place_edits AS e ON e.place = p.id
UNION ALL
SELECT a.id, a.name, a.kind, NULL, a.lat, a.lon, NULL, a.record, 'traveller'
FROM own.added_places AS a
WHERE NOT EXISTS (SELECT 1 FROM main.places WHERE id = a.id) -- the release has it now
  AND NOT EXISTS (SELECT 1 FROM main.merged WHERE id = a.id)
  AND NOT EXISTS (SELECT 1 FROM own.merged_ids WHERE id = a.id);

CREATE TEMP VIEW place_redirects AS
SELECT id, merged_into FROM main.merged
UNION ALL
SELECT id, merged_into FROM own.merged_ids WHERE id NOT IN (SELECT id FROM main.merged);
```

`all_places` prefers the traveller's name, kind and facts over a released place's, and shows a place the traveller added until a release has it under the same id, when the release's version takes over. Look an id the app stored up in `place_redirects` when `all_places` doesn't have it. Removing the traveller's data clears the app's own tables and leaves the release as it is.

### Expo SQLite

This adapter uses `expo-sqlite` (Expo SDK 58), whose `SQLiteSession.applyChangesetAsync` applies a session changeset, `expo-file-system` to write a whole database straight to a file, `expo/fetch` for the downloads, and `fflate` for gzip:

```sh
npx expo install expo-sqlite expo-file-system
npm install fflate
```

Each release database is a file of its own, and the name of the one in use is kept in `expo-sqlite/kv-store`. Replacing the database writes the new file, opens it and only then moves the name over, so the app reads its old database until the new one is ready, and an interrupted replace leaves it on the old one.

```ts
// release-database.ts
import { fetch } from "expo/fetch";
import { Platform } from "react-native";
import { Directory, File, FileMode } from "expo-file-system";
import Storage from "expo-sqlite/kv-store";
import { defaultDatabaseDirectory, deleteDatabaseAsync, openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { gunzipSync } from "fflate";
import { createReleaseUpdater, type ReleaseDatabaseAdapter, type ReleaseFetchLike } from "@opencampingdb/ocdb-js/feedback";

const CURRENT = "example-app.release-file";
const TRAVELLER_TABLES = `...`; // the CREATE TABLE statements above
const TRAVELLER_VIEWS = `...`; // the CREATE TEMP VIEW statements above
const SLICE_BYTES = 1024 * 1024;

let traveller: SQLiteDatabase | null = null;
let release: SQLiteDatabase | null = null;

async function travellerDatabase(): Promise<SQLiteDatabase> {
  if (!traveller) {
    traveller = await openDatabaseAsync("traveller.sqlite");
    await traveller.execAsync(TRAVELLER_TABLES);
  }
  return traveller;
}

async function openRelease(name: string): Promise<SQLiteDatabase> {
  const db = await openDatabaseAsync(name);
  try {
    // Throws when the file is not an SQLite database with a release table.
    await db.getFirstAsync("SELECT data_version FROM main.release");
    await db.runAsync("ATTACH DATABASE ? AS own", (await travellerDatabase()).databasePath);
    await db.execAsync(TRAVELLER_VIEWS);
    return db;
  } catch (error) {
    await db.closeAsync();
    throw error;
  }
}

/** The release database, with the traveller's tables attached, or null before the first one. */
export async function releaseDatabase(): Promise<SQLiteDatabase | null> {
  if (release) return release;
  const name = await Storage.getItemAsync(CURRENT);
  if (name) release = await openRelease(name);
  return release;
}

async function releaseRow() {
  const db = await releaseDatabase();
  return db ? await db.getFirstAsync<{ data_version: string; layout_version: number }>("SELECT data_version, layout_version FROM main.release") : null;
}

/** A file candidateDataVersion wrote, kept for replaceDatabase. Deleted when it is not swapped in. */
let staged: { bytes: Uint8Array; name: string; file: File } | null = null;
function dropStaged() {
  try {
    staged?.file.delete();
  } catch {
    // Nothing to tidy.
  }
  staged = null;
}

/** Writes `bytes` to a new file in expo-sqlite's directory, a slice at a time. */
async function writeDatabaseFile(name: string, bytes: Uint8Array): Promise<File> {
  const directory = new Directory(`file://${defaultDatabaseDirectory}`);
  directory.create({ intermediates: true, idempotent: true });
  const file = new File(directory, name);
  file.create();
  const handle = file.open(FileMode.WriteOnly);
  try {
    // writeBytes copies what it is given into native memory, so slices keep that copy to 1 MiB.
    for (let at = 0; at < bytes.length; at += SLICE_BYTES) await handle.writeBytes(bytes.subarray(at, at + SLICE_BYTES));
  } finally {
    handle.close();
  }
  return file;
}

const adapter: ReleaseDatabaseAdapter = {
  currentDataVersion: async () => (await releaseRow())?.data_version ?? null,
  currentLayoutVersion: async () => (await releaseRow())?.layout_version ?? null,

  async applyChangesets(chain) {
    const db = await releaseDatabase();
    if (!db) throw new Error("no release database");
    // One exclusive transaction for the whole chain: a throw anywhere rolls every changeset back.
    // withExclusiveTransactionAsync opens a connection of its own for it, with only the release
    // database open, and closes it when the transaction ends. Never apply on `db`, the
    // connection the app reads with.
    await db.withExclusiveTransactionAsync(async (txn) => {
      const session = await txn.createSessionAsync();
      try {
        for (const changeset of chain) await session.applyChangesetAsync(changeset);
      } finally {
        await session.closeAsync();
      }
    });
  },

  // Writes the download to the file replaceDatabase will swap in, checks it holds no trigger or
  // view, and reads its release row before the swap.
  async candidateDataVersion(bytes) {
    dropStaged();
    const name = `ocdb-${Date.now()}.sqlite`;
    const file = await writeDatabaseFile(name, bytes);
    try {
      const db = await openDatabaseAsync(name);
      try {
        // A release file holds tables and indexes only.
        const code = await db.getFirstAsync<{ n: number }>("SELECT count(*) AS n FROM main.sqlite_master WHERE type IN ('trigger', 'view')");
        if (code?.n !== 0) throw new Error("the downloaded file holds a trigger or a view");
        const row = await db.getFirstAsync<{ data_version: string }>("SELECT data_version FROM main.release");
        staged = { bytes, name, file };
        return row?.data_version ?? null;
      } finally {
        await db.closeAsync();
      }
    } catch (error) {
      file.delete();
      throw error;
    }
  },

  async replaceDatabase(bytes) {
    // The file candidateDataVersion wrote for these bytes, or a new one.
    const kept = staged?.bytes === bytes ? staged : null;
    if (!kept) dropStaged();
    staged = null;
    const name = kept?.name ?? `ocdb-${Date.now()}.sqlite`;
    let file: File | null = kept?.file ?? null;
    let next: SQLiteDatabase | null = null;
    try {
      file ??= await writeDatabaseFile(name, bytes);
      next = await openRelease(name);
      const previous = await Storage.getItemAsync(CURRENT);
      await Storage.setItemAsync(CURRENT, name); // the step that moves the app to the new release
      const old = release;
      release = next;
      // The app is on the new release now, so tidying up must not fail the replace.
      await old?.closeAsync().catch(() => {});
      if (previous) await deleteDatabaseAsync(previous).catch(() => {});
    } catch (error) {
      if (next && release !== next) await next.closeAsync().catch(() => {});
      if (release !== next) {
        try {
          file?.delete();
        } catch {
          // Nothing to tidy.
        }
      }
      throw error;
    }
  },
};

export const releaseUpdater = createReleaseUpdater({
  adapter,
  readableLayouts: [3],
  readableFormats: [13],
  fetch: fetch as unknown as ReleaseFetchLike,
  gunzip: (bytes) => gunzipSync(bytes),
  storage: Storage,
  // expo-sqlite on Android copies a whole changeset into one Java byte array.
  ...(Platform.OS === "android" ? { maxChangesetUnpackedBytes: 64 * 1024 * 1024 } : {}),
});

const HOUR = 60 * 60 * 1000;
let lastAsked = 0;

/**
 * Call each time the app reads the recent list, with the list's newest release.
 * Asks GitHub only when that differs from the phone's, and at most once an hour.
 */
export async function updateRelease(knownDataVersion: string | undefined) {
  if (knownDataVersion === undefined) return; // the list names no release, so there is nothing to ask about
  if (knownDataVersion === (await adapter.currentDataVersion())) return;
  if (Date.now() - lastAsked < HOUR) return;
  lastAsked = Date.now();
  const result = await releaseUpdater.update({ knownDataVersion });
  if (result.applyError) console.warn("changesets failed to apply", result.applyError); // the whole database was asked for in their place
  if (result.status === "failed") console.warn("data update failed", result.reason, result.cause); // try again next time
  return result;
}
```

Things to know about it:

- **Conflicts are replaced, not refused.** expo-sqlite 58's `applyChangesetAsync` settles every conflict with `SQLITE_CHANGESET_REPLACE` and takes no conflict handler. So a changeset that `sqlite3changeset_apply` would refuse, as the data repository's own check does, goes through and overwrites the row it meets. That is safe for two reasons only. The app never writes to the release tables (above), so a changeset applied to its own `from` release meets no conflict. And after the chain the updater reads `data_version` back: when it is not the manifest's, it replaces the whole database. That check sees a chain that ended on the wrong release. It can't see a row the app changed elsewhere in the release tables, which is why they must stay read only.
- `withExclusiveTransactionAsync` runs on a new connection, so the attached `own` database and the temp views are not on it, and the chain touches the release tables alone. In expo-sqlite 58 it opens that connection with `useNewConnection: true` and closes it in a `finally` when the transaction ends. Other writes to the release database would fail with `database is locked` meanwhile, and the app makes none.
- The app's other code should read through `releaseDatabase()` each time rather than keep the connection, because a replace closes the old one. Run `updateRelease` when no screen is in the middle of reading the release, or reopen what a screen shows after it answers `updated` or `replaced`.
- `expo-sqlite/kv-store` fits the updater's `storage` option, so a release that did not match, or a chain that failed to apply, is remembered across restarts under `ocdb.release.failed`.
- When a new build reads a new layout or format, add it to `readableLayouts` or `readableFormats` once the app's queries read it. Until then the updater answers `layout_unsupported` or `format_unsupported` and keeps the database it has.

An app that ships a database in its build can copy it in on first launch with `importDatabaseFromAssetAsync`, then set `CURRENT` to its name. Until then `currentDataVersion` answers null, and the first update downloads the whole database.

### Searching places

The release database has no full-text index. To search places by name, label, town or description, build an FTS5 index in a table of the app's own, such as one in the attached `own` database above, never in the release tables, so changesets still apply. The data repository's [Search on the device](https://github.com/opencampingdb/data/blob/main/docs/connecting/sqlite-and-changesets.md#search-on-the-device) gives the table, the rebuild and the query. Rebuild it after `update()` answers `updated` or `replaced`, before the next search. expo-sqlite 58 has FTS5 on iOS and Android unless the app sets its config plugin's `enableFTS` option to `false`, and its web build has no full-text search. For a map area, query `places` by `lat` and `lon` as [Places in a map area](https://github.com/opencampingdb/data/blob/main/docs/connecting/sqlite-and-changesets.md#places-in-a-map-area) shows.

### Memory on a phone

A whole database is the largest thing the updater handles. With the adapter above, the phone holds at most the gzipped download and the plain database at once, while gunzip runs. As measured in opencampingdb/data#105, on a database of 67.4 MB, 12.2 MB gzipped, with 96,364 places:

| Step | Held | Peak |
|---|---|---|
| `expo/fetch` downloads the file, and `arrayBuffer()` hands JavaScript the native buffer without a copy | 12.2 MB gzipped | 12.2 MB |
| The updater checks its size and SHA-256 in place | 12.2 MB | 12.2 MB |
| `gunzipSync` allocates exactly the size the gzip trailer gives and inflates into it | 12.2 MB + 67.4 MB | **79.6 MB** |
| The updater lets go of the download and calls `candidateDataVersion`, then `replaceDatabase`, with the one plain copy | 67.4 MB (the 12.2 MB until it is collected) | 79.6 MB |
| `writeDatabaseFile` writes 1 MiB slices, each copied to native memory once, and `replaceDatabase` swaps in that file | 67.4 MB + 1 MiB | 79.6 MB |
| SQLite opens the file and reads pages as queries need them | its page cache | |

The release of 12 November 2026 has an `ocdb.sqlite.gz` of 14.3 MB, so scale the figures to the manifest's `database.bytes` and the plain size. Writing with `File.write(bytes)` instead would copy the whole plain database once more on iOS, and opening the bytes with `deserializeDatabaseAsync` would hold a second whole copy as an in-memory database. A chain's downloads add up to fewer bytes than the database's (step 3), and the chain is held only while one transaction applies it.

On Android, expo-sqlite's `applyChangesetAsync` takes each changeset as one Kotlin `ByteArray`, so the whole plain changeset must fit on the Java heap with everything else the app holds there. The heap's growth limit is often 256 MB, and 192 MB on some devices, and a changeset can be larger unpacked than the whole database (one of 17 November 2026 was 187 MB, the database 122 MB), which fails the apply with `OutOfMemoryError` on every try. Pass `maxChangesetUnpackedBytes` on Android, well under the heap limit, as the adapter above does: a path with a larger changeset takes the whole database, which the adapter writes to a file a slice at a time. Since data format 13.5 the manifest gives each changeset's `unpacked_bytes` and lists none at least as large unpacked as the database, so the updater can choose before downloading anything.

## On the web

Pass a storage adapter over `localStorage`. The intake answers CORS requests from the origins its operator allows.

```ts
const feedback = createFeedbackClient({
  endpoint: "https://ocdb-feedback-intake.scrytch.workers.dev",
  appKey: "your-app-key",
  appVersion: "1.0.0",
  storage: {
    getItem: (k) => localStorage.getItem(k),
    setItem: (k, v) => localStorage.setItem(k, v),
    removeItem: (k) => localStorage.removeItem(k),
  },
});
```

## What changed by version

What an app moving to 0.46.0 needs to know. A minor version (0.37.0) adds a call, option, field or type, and before 1.0.0 may also break something, as noted here. A patch version (0.28.1) is a fix.

- **0.48.3.** The last planned version of `@opencampingdb/feedback`: the package is now the `feedback` half of `@opencampingdb/ocdb-js` ([Moving from the two packages](https://github.com/opencampingdb/ocdb-js/blob/main/docs/moving.md)). Fixes:
  - Nothing goes after the request to erase it: `eraseReviews` and `erasePhotos` drop the contributor's reviews and photo votes still queued. `erasePhotos` also takes their photos off the waiting list, which `onPhotoSettled` hears as `dropped` with the reason `erased`, and goes after a photo that is uploading. A photo whose place was still being looked up answers `rejected` with `httpStatus` 0 and the error `erased`.
  - What a contributor sends after the request waits for it: a review or photo vote goes in a later flush, and `photo()` answers `offline` while the request cannot go. A review is then not erased too. A photo or photo vote that the same apply run decides as the request is still refused.
  - A correction waits with an earlier report about its place, and an item that always fails no longer holds up other places.
  - A waiting photo is kept through a refusal that is not the service's own JSON, and through a waiting list that cannot be read. `photo()` refuses a contributor the service would refuse.
  - An upload has 30 minutes, and its `attest` call `timeoutMs`. A stored device id that is not a UUID is made again, and a stored item that is not one is passed over.
  - `stripJpegMetadata` removes metadata in segments no decoder reads, and `photo()` refuses a JPEG with a second one inside it.
  - `createReleaseUpdater` downloads the whole database when a changeset is damaged, and says why in `applyError`.
- **0.48.2.** `ATTRIBUTION` is the full line the data asks for, with the credit for G-NAF and Geoscape's suburb boundaries. Check that it fits where your app shows it.
- **0.48.1.** Fixes:
  - `photo()` throws `FeedbackValidationError` for a JPEG that can't be read to its end, as what is left in it can still say where it was taken and a photo service refuses it. The files of a photo of a new place are checked when it is sent, not once the place has its id.
  - A photo whose place `resolveNewPlace` can't look up, because it throws, waits for the next flush without holding up the others. Before, the flush stopped there and rejected.
  - `contactProblem` reads a host with a final dot (`bit.ly.`, `www.facebook.com.`) as the same host.
- **0.48.0.** Fixes to the queue, the hooks and photo metadata. Nothing an app sends to the feedback intake changes:
  - `onAttestationRejected` and `onPhotoSettled` are called once the flush or upload that led to them is over, and may themselves send, `flush()` or ask for a photo pass. One `onAttestationRejected` call runs at a time. Ask again from it only once a new key is registered, as an intake that refuses again calls it again. Before, a hook that waited for the client's own `flush()` never ended, and nor did the queue.
  - A new item is saved at once while a flush is under way. Before, even with `{ wait: false }`, it was saved only after that flush, and was lost if the app was closed first.
  - A call whose items are saved answers `queued` when a later save fails, in place of rejecting, so an app does not send them again as new ones. An item dropped for a full queue is told to `onAnswered` only once the queue is saved without it.
  - A photo waiting for its new place stays for the next `flush()` when the phone's storage is full. Before, it was dropped as `invalid_files`.
  - `photo()` and `stripJpegMetadata` keep only what a decoder needs, and so also remove a maker's own segments, C2PA content credentials and embedded thumbnails. `jpegMetadata` names those `other`, a new `JpegMetadata` value. `PHOTO_REFUSE_METADATA` does not refuse them, so older apps' uploads are taken as before ([photos.md](photos.md)).
- **0.47.0.** Evidence on closures and removals ([Evidence links on closures and removals](#evidence-links-on-closures-and-removals)):
  - A `closed` or `remove` report may carry `source`, a link on any public https host (`evidenceLinkProblem(source)`, exported with `SOURCE_KINDS`). The intake looks it up in URLhaus and holds the report for a person when it is listed or cannot be checked. It is shown to whoever decides the report and never counts as a source on its own.
  - `first_hand` is taken on `remove` too (`FIRST_HAND_KINDS`).
  - Deploy the intake and move the inbox's apply pin to the same commit before an app sends either: an older intake refuses both with `400`.
- **0.46.0.** `FACT_SOURCES`, `isFactSource` and `FactSource` take `gnaf`, the source of an address the release completes from G-NAF and Geoscape's suburb boundaries (data format 13.6). Such an address may hold only `suburb`, `state` and `postcode`, and has no `fact_dates` entry. Nothing an app sends changes: an address in feedback still needs a street or a place.
- **0.45.0.** `createFeedbackClient` and `createPhotoClient` throw when `endpoint` is not https to a host name, or carries a user name, password, query or fragment. An international host name must be given in its `xn--` form, an IP address host is refused (other than the local ones below), and a port must be from 1 to 65535. Plain http is still taken on localhost, 127.0.0.1 and [::1], for an intake run locally. `createReleaseUpdater` throws when `manifestUrl` is not https. An app already sending to an https intake with an ASCII host name needs no change.
- **0.44.1.** An apply that throws after its commit went through (an adapter whose transaction close fails, as expo-sqlite's exclusive transaction can) now answers `updated` when the database is on the manifest's release, instead of downloading the whole database.
- **0.44.0.** An apply that fails:
  - When the adapter's `applyChangesets` throws, the updater no longer stops with `failed` and `apply`: it downloads the whole database in its place, and the new result field `applyError` holds the error the apply threw. A manifest whose chain failed is remembered, as a mismatch is, so later runs take its whole database without applying the chain again, and when that whole database was downloaded in full and then failed for good (a wrong checksum or gzip, a download longer than the manifest says, or a `read` or `replace` failure on two runs in a row), they answer `failed` with the cause `WholeDatabaseHeld` without downloading it again until the manifest changes ([The release updater](#the-release-updater)). An app that reported `reason: "apply"` should report `applyError` instead.
- **0.43.0.** Changesets too large to apply:
  - The updater reads `unpacked_bytes`, the size once gunzipped, from the manifest's database and changesets (data format 13.5), and downloads the whole database when a chain's add up to at least the database's.
  - The new option `maxChangesetUnpackedBytes` caps one changeset's unpacked size: a path with a larger one downloads the whole database. It checks the manifest's size before downloading, then each changeset's gzip trailer and its size once gunzipped. Pass it on Android, where expo-sqlite copies a whole changeset onto the Java heap ([Memory on a phone](#memory-on-a-phone)).
  - Nothing to move on the server. A manifest without `unpacked_bytes` is read as before.
- **0.42.0.** New places past the day's 50, for every app:
  - Each contributor's first 50 new places of the UTC day (each install's, without a contributor) are decided as usual, up from 10. From the 51st the intake no longer answers `429`: it takes the place (`202`) and answers `held` with `new_place_cap`. The place is not listed, and the AI reviewer checks it, then a person when the reviewer is unsure. Every app and traveller has the same 50 ([Reports](#5-send-reports-reviews-checks-and-charges)).
  - `HELD_REASONS` gains `new_place_cap`. Show your own message for it, and treat a code you do not know as `held`.
  - An install's reports about a new place it added that UTC day, listed or held, including those sent with `{ newPlace: ref }`, count as one edit against the install's and the contributor's daily limits, as reports about a released place do. They still count against the App Attest key's and the network's ([Daily limits](#6-reviews-contributors-reports-and-blocking)).
  - A new place held as `daily_cap`, because the contributor had made 50 live changes that day, now goes to the AI reviewer as one held for `new_place_cap` does, once its links pass the malware check, instead of straight to a person.
  - Move both SHAs of the apply engine in the inbox's `apply-feedback.yml` to the 0.42.0 commit before deploying the intake: an older apply does not know `new_place_cap` and would publish such a place.
- **0.41.0.** Photo votes and an owner's hero photo, for photo services ([photos.md](photos.md#photo-votes)):
  - `photo_vote` takes `vote`: `helpful`, `not_helpful` or `none` (takes the vote back), and `votePhoto` takes `vote`. The older `helpful: true | false` is still accepted from apps on older SDKs, as `helpful` and `none`. Photo records gain `not_helpful` and `not_helpful_12m` next to `helpful` and `helpful_12m`, each left out at 0. `PhotoVoteValue` is exported, and `PhotoVoteBody` is now `{photo, vote}` or `{commons, vote}`.
  - `photo_vote` may name a Wikimedia Commons file matched to the place, `commons: "<file name>"` without `File:`, in place of `photo`. The apply run refuses a file not matched to the place or on the do-not-match list, and the photo server serves each place's counts at `GET /v1/places/<place id>/commons.ndjson`.
  - A place's verified owner can choose its hero photo, a traveller photo or a matched Commons file, or clear it, with the photo client's `setHeroPhoto(token, { place, photo | commons | none, consent })`, the new type `photo_hero`, sent at once. The photo intake asks Open Camping DB's new owner check, `POST /v1/owner/check`, first ([owners.md](owners.md#the-owner-check)). Photo records and Commons count lines gain `hero: true`. `PhotoHeroBody`, `PhotoHeroSubmission` and `HeroPhotoInput` are exported. Show the owner's hero first.
  - Move the photo inbox's apply pin to 0.41.0 first, then deploy the photo server and move the Photo sync pin, then deploy the photo intake, and only then ship apps that send `vote`, `commons` or `photo_hero`: an older intake refuses them with `400`. For hero photos, the photo service's Open Camping DB app key needs `"owner_check": true` ([self-hosting.md](self-hosting.md#moving-to-sdk-0410-photo-votes)).
- **0.40.0.** Gap fills and unconfirmed values:
  - A fact report without attestation (from a website after a human check, or an app key without attestation) of a fixed-value fact the place has no value for now goes into the data at the next apply run, without a second source ([gap fills](#reports)). The intake still answers `held` (`not_attested`). Any other change still waits for a second source, and after 7 days goes to the AI reviewer.
  - `RecentList` gains `unconfirmed_values`, the values waiting for a second source, typed `UnconfirmedValue`, and `unconfirmedValuesFor(place, unconfirmedValues)` gives one place's entries less any value it already has ([Values waiting for confirmation](#the-recent-list)). Ask travellers to confirm them with an ordinary `fact` report (Yes) or a `doubt` (No). An older intake leaves `unconfirmed_values` out.
  - `HELD_REASONS` gains `waiting_value`: a doubt about a fact while another source's report of a new value for it waits. It counts against that report, and the place's fact stays.
- **0.39.0.** Source links, sign-in and new held reasons:
  - A `fact` report may carry `source`, a link to a page that shows the value, on a `.gov.au` host or the host of the place's own website ([Source links](#source-links)), and `reportFacts` takes it for the whole edit. `MAX_SOURCE_LENGTH` (500) and `sourceLinkProblem(source, website)` are exported, so an app can check a link before sending. The intake refuses a link on another host with `400 source_not_allowed`. `websiteHost(url)` gives a website's host as the rule compares it: lower case, without final dots or a leading `www.`.
  - Stored items gain `signed_in: true` when the app sent `contributor`. Only such items earn and use [trust from a track record](#trust-from-a-track-record), so send `contributor` with every report from a signed-in traveller.
  - `HELD_REASONS` gains `repeated_text`, `contact_check`, `network_reputation`, `source_link`, `disputed`, `implausible_location` and `ai_cap` ([Live or held](#live-or-held)). `ai_cap` is never given at send time: it shows only on an item's progress. Show your own message for each, and treat a code you do not know as `held`.
  - A website's human check that is missing or does not pass is now dropped silently: the intake answers as it answers an accepted item, so the SDK settles the item as sent and it is lost. Nothing else an app sends is refused that was taken before. Deploy the intake and move the inbox's apply pin to the same commit before an app sends `source`: an older intake refuses it with `400`.
- **0.38.0.** Websites: an app key may set `requires_human_check`, and the `humanCheck` option returns a Cloudflare Turnstile token for each send ([Websites: a human check](#websites-a-human-check)). `HUMAN_CHECK_HEADER`, `HumanCheckError` and `humanCheckErrorIn` are exported.
- **0.37.0.** A new fact source:
  - A place's `fact_sources` may name `overture`, a value from Overture Maps that fills a gap no other source fills: a name for a place with none, a website, a phone or an address. Any other source replaces it, doubts and contact reports take it down as they do a traveller's value, a `clear` of it goes to a person, and it never goes to OpenStreetMap. `FACT_SOURCES`, `isFactSource` and the `FactSource` type are exported, so an app can label where a value came from. Nothing an app sends changes.
- **0.36.0.** New fields and a new call for photo services ([photos.md](photos.md)):
  - `photo()` takes an optional `caption` (at most 200 characters, tidied onto one line with `tidyCaption`) and `taken` (the month the photo was taken, `YYYY-MM`, never in the future or before 1990). `photoTakenMonth(value)` reads the month from Exif text, an ISO date or a `Date`. The apply run publishes both on the photo's record, and leaves out a caption that fails the text checks a review gets, publishing the photo without it.
  - `votePhoto({ place, photo, helpful, contributor, consent })` marks someone else's photo helpful (`helpful: true`) or takes that back (`false`). It is the new feedback type `photo_vote`, queued like a report. One vote per contributor, install or attested key counts per photo, 50 a day. The photo intake refuses a vote on the voter's own photo with `403 own_photo`. Each apply run recounts and writes `helpful` and `helpful_12m` (votes in the last 12 months) on the photo's record.
  - `MAX_PHOTO_CAPTION_LENGTH`, `EARLIEST_PHOTO_TAKEN`, `photoCaptionProblem`, `photoTakenProblem` and the `PhotoVoteInput`, `PhotoVoteBody` and `PhotoVoteSubmission` types are exported. Deploy the photo intake and move the photo inbox's apply pin to 0.36.0 before an app sends any of these: an older intake refuses them with `400`.
- **0.35.0.** A new report kind:
  - A `clear` report takes a value off a place: `{ kind: "clear", fact }`, with no `value`, for any reportable fact, contacts, the address and `brand` among them. When the install that set the place's current value sends it, with attestation, it goes live at once as a correction would: the intake answers `live` and the recent list carries the fact with `value: null`. A clear of a value another traveller set, or one the intake cannot tie to the install, is held for a person with the new held reason `not_own_value`, and a value from OSM, the owner or a data rule is never cleared this way. Deploy the intake and move the inbox's apply pin to 0.35.0 before an app sends a clear: an older intake refuses it with `400`.
- **0.34.0.** New calls:
  - `formatPhone(text)` writes a phone number the standard Australian way: landlines `02 6123 4567` or `+61 2 6123 4567`, mobiles `0412 345 678` or `+61 412 345 678`, `1300 123 456`, `1800 123 456` and `13 12 34`. Domestic numbers stay domestic and +61 numbers stay +61, and a trunk 0 after +61 is dropped. Anything else, such as an overseas number, comes back with its spacing tidied and nothing more. Run it on a phone field when it loses focus and before sending. `formatSubmissionPhones(submission)` runs it on every phone number in a submission (a `phone` or `phone_2` fact report, a new place's `contacts.phone`, an owner's listing or update facts), and an intake at 0.34.0 runs it on everything that arrives, so a number from any app is stored the same way.
- **0.33.0.** New fields:
  - `photo()` takes an optional `focus`, the photo's point of interest (`{ x, y }`, each 0 to 1 from the top left of the full size photo), rounded to 3 decimal places. The intake stores it and the apply run publishes it in the photo's record beside `width` and `height`. `isPhotoFocus` and `PhotoFocus` are exported ([photos.md](photos.md#a-photos-point-of-interest)). An older intake refuses a photo with `focus`, so deploy the photo intake first.
- **0.32.0.** New calls, options and fields:
  - `review()` takes `contributorProof`, and `signContributorProof` takes the action `review` with `photo: "*"` ([Proving a review](#6-reviews-contributors-reports-and-blocking)). A review that replaces the contributor's earlier review of a place from another install is now held for a person unless it carries a proof the intake checked, which marks the stored item `proved`.
  - `photo()` and `stripJpegMetadata` remove IPTC, comments, the multi-picture index and anything after the end of the image as well as Exif and XMP, and keep the colour profile. `jpegMetadata(bytes)` names what a JPEG still carries ([photos.md](photos.md)). A photo service may refuse uploads that still carry metadata with `422 photo_metadata`, so move every build that uploads photos to this version.
  - The release updater fails with `manifest` on a `data_version` that is not a release name or is dated more than 7 days ahead of the phone's clock, and moves a database whose own `data_version` breaks that rule onto the manifest's release. `dataVersionProblem(dataVersion)` applies the rule ([section 10](#10-keeping-the-data-current)).
  - `hasLoneSurrogate`, `isCommonsFileName`, `factFreeText`, `FREE_TEXT_FACTS` and `PYTHON_SPACE` (the characters the data repository's validator reads as whitespace) are exported. `StoredIntakeDecision` gains an optional `links`. `isCommonsFileName` counts a file name's length in code points, as the data repository's validator does.
  - `jpegMetadata` reads a JPEG whose image data runs to the end of the file, with no end of image marker, as complete, so every file a camera or picker makes comes out of `photo()` with nothing a photo service's metadata check refuses. A file still `unreadable` after `stripJpegMetadata` is damaged: decode and encode it again ([photos.md](photos.md)).

  Validation is stricter, for input a genuine app does not send: every text other than a note, review text and a description must be on one line (no U+0085, U+2028 or U+2029), no text may hold a lone surrogate, an email refuses U+001C to U+001F and U+0085, and a `commons_mismatch` report's `file` must have the shape of a Commons file name. The intake applies the same rules to every SDK version. An App Attest key id may be sent in any base64 spelling of its 32 bytes. A key registered under another spelling before this release answers `unknown_key` once: `keyIsUnusable` is true for it, so an app that drops the key in `onAttestationRejected` registers a new one ([section 7](#7-prove-the-app-with-app-attest-or-play-integrity)). `newPlaceStanding` no longer counts a check from the client network the place was added from towards `confirmed`. An intake with the optional per-network limit answers `GET /v1/places/recent` and the progress calls with `429` and `retry-after` past it. A batch refused while other batches still hold part of the app's daily count answers `429` with `retry-after: 60`, not the seconds to midnight, and a network at its own daily limit no longer holds any of the app's count. Photo uploads, photo passes and key registrations answer `503` with `retry-after: 60` when the daily counters cannot be reached, and the `429` for a photo pass or a key registration now carries `retry-after`.
- **0.31.0.** `deviceId` sends a given device id in place of the stored one.
- **0.30.0.** The release updater takes `candidateDataVersion` and `storage`, answers `older_release`, and fails as `manifest` on a database url that isn't https. `onQueueUnreadable` and `<storagePrefix>.queue.corrupt` keep an unreadable queue. A full queue keeps erasures. Photos lose their Exif and XMP before upload (`stripJpegMetadata`). Validation is stricter: a visit may not be in the future, a phone needs 6 digits, local host names with a trailing dot are refused, and `opening_hours` refuses what opening_hours.js refuses.
- **0.29.0 and 0.29.1.** The stored queue is private to the SDK: `flush({ ignoreBackoff })`, `queueSummary()` and `queuedRefs()` answer what apps used to read from storage.
- **0.28.1.** The client reads the queue and device id once and keeps them in memory, so make one client per storage prefix.
- **0.28.0.** `{ wait: false }` on `report`, `reportFacts`, `check` and `review`, `reportFacts` sent as one batch with one attestation, and `timeoutMs`.
- **0.27.0.** `fee()` and fee reports are removed: send the published price as `charge`, `charge_powered` and `charge_conditional`.
- **0.26.0.** `seasonal_closure` is retired in favour of open months in `opening_hours` (`withOpenMonths`), `first_hand` is taken on more report kinds, and `openMonths` reads whole-month dates and closed months.
- **Data releases.** Releases are at format 13 and layout 3, which added the `localities` table. An updater built with `readableLayouts: [1]`, `readableLayouts: [2]` or `readableFormats: [12]` answers `layout_unsupported` or `format_unsupported` until the app reads the new release.
