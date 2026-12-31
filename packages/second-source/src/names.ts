/**
 * Whether text names a place, and whether it puts the place in the right
 * town. Pure functions. Names are compared by their words, so punctuation,
 * case and accents don't matter, and a long word may differ by a letter or
 * two, since a traveller types what a sign or a council page spells another way.
 */

/** Words that say what a place is, not which one it is. */
const GENERIC = new Set(
  ("a an and at by in of on the to camp camps camping campground campgrounds campsite campsites caravan caravans park parks tourist holiday holidays village " +
    "resort reserve area areas rest stop site sites ground grounds showground showgrounds free overnight rv motorhome dump point station water tap fill " +
    "bush national state forest accommodation cabins cabin stay stays").split(" "),
);

/** `text` as lower case words of letters and digits, without accents or apostrophes. */
export const wordsOf = (text: string) => casedWords(text).map((w) => w.toLowerCase());

/** The same words with their capitals. */
function casedWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'\u2018\u2019`]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
}

/** Letters to add, drop, change or swap to turn `a` into `b`, or `max` + 1 once it is more than `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row.push(Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    previous = row;
  }
  return previous[b.length]!;
}

/** Whether two words are the same, allowing one letter's difference from 7 letters and two from 10. */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 7 || /\d/.test(a + b)) return false;
  const allowed = shorter >= 10 ? 2 : 1;
  return editDistance(a, b, allowed) <= allowed;
}

/** Where `phrase` starts in `words`, word for word, or -1. */
function phraseAt(words: readonly string[], phrase: readonly string[], from = 0): number {
  if (phrase.length === 0) return -1;
  for (let i = from; i + phrase.length <= words.length; i++) {
    if (phrase.every((w, k) => sameWord(w, words[i + k]!))) return i;
  }
  return -1;
}

/** The words of a name that tell it from others of its kind. */
const distinctive = (name: string) => wordsOf(name).filter((w) => !GENERIC.has(w));

/** How many extra words a name may be spread over. */
const SPREAD = 3;

/**
 * Whether `text` names the place called `name`: every word that sets the name
 * apart, close together. A name that is only a town's in `towns` and what the
 * place is has to appear whole, so "Katanning" alone does not name "Katanning
 * Caravan Park". A name with no such word, such as "Camping Area", names no
 * one place, so no text does.
 */
export function namesPlace(text: string, name: string, towns: Iterable<string> = []): boolean {
  const words = wordsOf(text);
  const whole = wordsOf(name);
  const wanted = distinctive(name);
  if (wanted.length === 0) return false;
  if (phraseAt(words, whole) >= 0) return true;
  const bare = wanted.join(" ");
  for (const town of towns) if (distinctive(town).join(" ") === bare) return false;
  // A single short word is too little to go on.
  if (wanted.length === 1 && wanted[0]!.length < 5) return false;
  const span = wanted.length + SPREAD;
  for (let i = 0; i < words.length; i++) {
    if (!wanted.some((w) => sameWord(w, words[i]!))) continue;
    const window = words.slice(i, i + span);
    if (wanted.every((w) => window.some((x) => sameWord(w, x)))) return true;
  }
  return false;
}

/** Whether two names are the same place's: the same distinctive words, or the same whole name. */
export function sameName(a: string, b: string): boolean {
  const [x, y] = [distinctive(a), distinctive(b)];
  if (x.length === 0 || y.length === 0) return wordsOf(a).length > 0 && wordsOf(a).join(" ") === wordsOf(b).join(" ");
  return x.length === y.length && x.every((w, i) => sameWord(w, y[i]!));
}

const STATES: Record<string, string> = {
  nsw: "NSW", "new south wales": "NSW", vic: "VIC", victoria: "VIC", qld: "QLD", queensland: "QLD", sa: "SA", "south australia": "SA",
  wa: "WA", "western australia": "WA", tas: "TAS", tasmania: "TAS", nt: "NT", "northern territory": "NT", act: "ACT", "australian capital territory": "ACT",
};

/** After a town's name: a street or a body named after the town, which can be anywhere. */
const NOT_A_TOWN_AFTER = new Set(
  ("road rd street st avenue ave drive dr lane ln highway hwy way parade pde crescent cres place pl court ct terrace tce track trail esplanade boulevard blvd " +
    "shire council city region regional district county creek river lake dam bay head heads island national state north south east west").split(" "),
);
/** Before a town's name: somewhere else, measured or told from the town. */
const NOT_IN_TOWN_BEFORE = new Set(
  "from of to near nearby not outside toward towards via past between beyond north south east west northern southern eastern western upper lower new old mount mt port lake until".split(" "),
);

/** Where `words` say something is in `town`: the town's name, not a street's or a council's, and not a direction from it. */
function inTown(words: readonly string[], town: readonly string[]): boolean {
  // Town names are matched exactly: a letter's difference can be another town.
  for (let i = 0; i + town.length <= words.length; i++) {
    if (!town.every((w, k) => w === words[i + k])) continue;
    if (!NOT_A_TOWN_AFTER.has(words[i + town.length] ?? "") && !NOT_IN_TOWN_BEFORE.has(words[i - 1] ?? "") && words[i - 2] !== "not") return true;
  }
  return false;
}

/** Before a town that only tells the way to somewhere else. */
const DIRECTION_BEFORE = new Set(["from", "of", "to", "near", "between", "via", "toward", "towards", "past", "beyond"]);
/** Most words in a town's name. */
const TOWN_WORDS = 4;

/** `words` with each state's full name replaced with a bar, so "Riverbend, South Australia" doesn't read as Riverbend South. */
function withoutStates(words: readonly string[]): string[] {
  const out = [...words];
  for (const long of Object.keys(STATES)) {
    const phrase = long.split(" ");
    if (long.length < 4) continue;
    for (let i = 0; i + phrase.length <= out.length; i++) if (phrase.every((w, k) => w === out[i + k])) out.fill("|", i, i + phrase.length);
  }
  return out;
}

/**
 * A town in `elsewhere`, keyed by its words, that `text` puts something in, or
 * null. Written with a capital, since Sale and Bright are towns too, and not
 * one only given as a direction, such as "40 km north of Farville".
 */
export function otherTown(text: string, name: string, elsewhere: ReadonlySet<string>): string | null {
  const capital = new Set(casedWords(text).filter((w) => /^[A-Z]/.test(w)).map((w) => w.toLowerCase()));
  const words = withoutStates(withoutName(wordsOf(text), name));
  for (let i = 0; i < words.length; i++) {
    if (!capital.has(words[i]!) || DIRECTION_BEFORE.has(words[i - 1] ?? "")) continue;
    for (let n = 1; n <= TOWN_WORDS && i + n <= words.length; n++) {
      const phrase = words.slice(i, i + n);
      if (elsewhere.has(phrase.join(" ")) && !NOT_A_TOWN_AFTER.has(words[i + n] ?? "")) return phrase.join(" ");
    }
  }
  return null;
}

/** `words` with each use of the place's own name replaced with a bar, since many places are named after a town. */
function withoutName(words: string[], name: string): string[] {
  const whole = wordsOf(name);
  const out: string[] = [];
  let from = 0;
  for (let at = phraseAt(words, whole); at >= 0; at = phraseAt(words, whole, from)) {
    out.push(...words.slice(from, at), "|");
    from = at + whole.length;
  }
  return [...out, ...words.slice(from)];
}

/**
 * The town in `towns` that `text` puts the place called `name` in, or null.
 * The place's own name is set aside first. Text that also names a state none
 * of `states` is about somewhere else.
 */
export function townNamed(text: string, name: string, towns: Iterable<string>, states: ReadonlySet<string>): string | null {
  const words = withoutName(wordsOf(text), name);
  // Only capitals count for a state's short form: "sa" and "act" are also words.
  for (const [, short] of text.matchAll(/\b(NSW|VIC|Vic|QLD|Qld|SA|WA|TAS|Tas|NT|ACT)\b/g)) if (!states.has(STATES[short!.toLowerCase()]!)) return null;
  for (const [long, state] of Object.entries(STATES)) {
    if (long.length > 3 && phraseAt(words, long.split(" ")) >= 0 && !states.has(state)) return null;
  }
  const placed = withoutStates(words);
  for (const town of towns) {
    const phrase = wordsOf(town);
    if (phrase.length > 0 && inTown(placed, phrase)) return town;
  }
  return null;
}
