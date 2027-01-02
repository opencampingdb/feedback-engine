# The second source check

After an apply run, `packages/second-source` looks for a second source for what travellers sent. It is **record only**: it writes what it finds, and what the rules would do with it, to `second-source/` in the private inbox. It has no write access to the data repository, and nothing it finds adds, confirms, holds or takes down anything.

## What it checks

- Each place a traveller added that is in the data now, with the contacts, address and fee sent with it.
- Each fact report whose value the place holds now. Reports of a name, a kind, a description, a location or a closure are not checked.

What was decided in the last 7 days, and what a person has let through since, is checked once. With `backfill-since`, places travellers added and changes to values already there are checked back to that day too, once each.

## How

For one place at a time:

1. **Overture Maps**, from the copy the data repository holds: the place is matched already, or Overture has the same name within 250 m. A candidate a reviewer rejected does not count. Free.
2. **The place's own website**: the page on record and up to three pages of the same site it links to. For a [listing site](#listing-sites), only the page on record.
3. **An official page**, when something is still open: a web search limited to the government domains of the states the place may be in, then up to two pages it finds, read by the engine's own page reader.

Phones, emails, links, prices, operators and addresses are compared by code and never sent to a model. For everything else, Claude Haiku 5.5 is asked to point to words on the pages. Its answer counts only when code finds those words on that page and, for a fact the engine knows the words for, when they are about that fact and do not say the opposite. The model is sent the place's name, kind of service, towns and the reported values, never who sent them.

Page text is evidence only. A page that speaks to a reviewer or an AI is not used, and neither is the rest of its site. A page that can't be opened is no answer. A page counts only when it names the place, and a name such as "Camping Area" names no one place, so no page confirms it. A website a traveller supplied counts only when it also gives an address in the pin's town and its domain is at least 90 days old.

### A place is confirmed by

- an official `.gov.au` page that names it, says people can camp or stay there, and puts it in the pin's town or suburb, with those words close together and no other town between them. For a dump point or a drinking water point, the page must name that instead; or
- two confirmations, each a nearby traveller on another install and network, or one public match. Overture, the place's own website and a listing count once together.

### What the record says would happen

| The report | Confirmed | Contradicted | Not mentioned |
|---|---|---|---|
| Fills a blank (`blank`) | `live` | `take_down` | `live` |
| Changes a value already there (`change`) | `live` | `hold_for_person` | `wait_for_second`, then a person after 7 days |
| Corrects the same install's own entry (`own`) | `live` | `hold_for_person` | `live` |
| Changes something the owner set (`owner`) | `person` | `person` | `person` |

A phone is contradicted only by the place's own website, when it shows one or two other numbers of the same kind (landline, mobile, or 13 and 1800). A price, an email, a link, or a detail the engine has no words for is never contradicted, only confirmed or not mentioned.

## Listing sites

When the website on record is the place's page on a listing, map or booking site (`listingSite` in `packages/apply/src/pages.ts`), that one page is read to confirm a report, and no link on it is followed. It can confirm the place or a detail, and a reported phone that is the site's own help line too. Anyone can make a listing, so settle how much one a traveller supplied may count before any rule acts on the answers. It never contradicts a phone, which may be the site's own number, and when it contradicts anything else a person decides. None of its words are kept, only the answer, its address and the date. A page the site does not serve is no answer. The check does not search these sites.

`second-source/stuck.md` gives a person links to Google Maps, and to a search of WikiCamps and Hipcamp, for each place one confirmation short and each change nothing backed up. The person answers through the form in [`inbox-second-source-answer.yml`](../packages/second-source/examples/inbox-second-source-answer.yml). Only the question, the answer, the site's name and the date are kept. A no only ever sends a detail to a person.

## Cost

`second-source/spend.json` holds each month's total, apart from the AI reviewer's. Before a run asks anything, it adds US$0.10 a place and pushes that. Afterwards the real cost, from the usage the API reports, replaces it. A run that dies leaves the larger figure. The last US$0.60 under the limit is never set aside, because the text a web search returns is billed and has no cap of its own.

A check that does not finish is tried again on another day, on its own and after any new places, and given up once that has happened on 5 days (`second-source/attempts.json`). At the limit (`cap-usd`, US$5 by default) checks wait for the next month and nothing is approved in their place.

## Turn it on

1. Add the secret `ANTHROPIC_API_KEY` to the inbox repository. Without it nothing is checked.
2. Add the job in [`inbox-second-source-job.yml`](../packages/second-source/examples/inbox-second-source-job.yml) to the inbox's `apply-feedback.yml`, and copy the answer form beside it, with the same engine commit as the apply workflow.

It is a job of its own, after the apply job and outside its concurrency group, so it never holds up feedback. A check that fails does not fail the run.

## Files in the inbox

| Path | Holds |
|---|---|
| `second-source/places/<place id>.json` | Each check of a place: the feedback ids it covered, each detail's answer, the source, its address, the date, and a short quote from the place's own or an official page |
| `second-source/answers/<place id>.json` | A person's answers about listings |
| `second-source/stuck.md` | What a person can settle |
| `second-source/spend.json` | Each month's spending, in billionths of a US dollar |
