# The second source check records before it acts

A place or a changed value from one attested traveller goes live, and the only automatic second source was another traveller, a link they sent, or their phone number on the place's website. Most places never get a second traveller. A check that looks for a public second source can settle more of them, but a wrong answer would confirm a place that isn't there or take down a value that is right.

So the check runs first as a record. It writes its answers, and what the rules would do with them, to the private inbox, in a workflow job with no write access to the data. A person compares a sample with what they find themselves before any rule uses the answers.

Code decides wherever it can. Phones, links and prices are compared by code. A model is asked only to point to words on a page the engine has fetched, and the words must be on that page. So a page can't put a value into the data, and most wrong answers from the model come to nothing. Not all: words that are really on the page can still be about something else, such as another place listed beside this one. The record is there to show how often that happens.

A place's website on record is sometimes its page on a listing or booking site. That one page is read to confirm a report, as the contact checks already did. Nothing on it is copied into the data or the record, no link on it is followed, and a contradiction there goes to a person, because the site's own phone number and its other listings are on the same page. Some of these sites' terms restrict automatic reading. The project lead accepted that for confirming a report. People open the listings that no record points to.

## Considered options

- **Act from the first day.** Nothing would show how often it is wrong until places were.
- **Run it inside the apply job.** Its answers would be ready for that run, but a slow website or API would hold up every other report.
- **Let the model read the web itself.** Its words could not be checked against a page, and it could keep what it read. Web search is used only for the addresses it finds, limited to government domains.

## Consequences

The inbox gains a `second-source/` folder and, to turn the check on, an Anthropic API key as an Actions secret with a monthly limit the check keeps itself. Acting on the answers is a separate change to the shared rules.
