import { sha256HexBytes } from "./sha256.js";
import { dataVersionProblem, dataVersionTime } from "./recent.js";
import type { StorageAdapter } from "./client.js";

/** Where the data repository publishes the newest release's manifest. */
export const DEFAULT_MANIFEST_URL = "https://github.com/opencampingdb/data/releases/latest/download/manifest.json";

/**
 * The most changesets one update applies. A longer path downloads the whole
 * database instead, as does a chain whose files add up to at least the
 * database's own `bytes`, or, when the manifest gives every `unpacked_bytes`,
 * whose changesets add up unpacked to at least the database's.
 */
export const MAX_CHANGESET_CHAIN = 50;

/**
 * The app's copy of the release database, which the updater reads and moves
 * forward. Each call works on the app's own SQLite library.
 */
export interface ReleaseDatabaseAdapter {
  /** The `data_version` in the database's `release` table, or null when the app has no database yet. */
  currentDataVersion(): Promise<string | null>;
  /** The `layout_version` in the database's `release` table, or null when the app has no database yet. */
  currentLayoutVersion(): Promise<number | null>;
  /**
   * Apply the chain of changesets (each already checked and decompressed) in
   * order, inside one exclusive transaction, all or nothing: when it throws,
   * the database must be on the release it started from. The updater then
   * downloads the whole database instead, so retry a passing problem, such
   * as a busy database, inside this call. Apply on a connection of its own,
   * opened for the apply and closed after it, with SQLite's defensive mode
   * off: a changeset that writes an FTS5 index's own tables fails in
   * defensive mode, and a connection that searched such an index before
   * applying on itself can go on giving the old answers.
   */
  applyChangesets(chain: Uint8Array[]): Promise<void>;
  /**
   * Swap in a whole database file (already checked and decompressed) in one
   * step: when it throws, the app must still read its old database. The
   * updater holds no other copy of `bytes` and drops the download before the
   * call, so writing them to a file straight away keeps the phone's memory
   * to this one copy.
   */
  replaceDatabase(bytes: Uint8Array): Promise<void>;
  /**
   * Optional. The `data_version` in the `release` table of a whole database
   * the updater has downloaded and checked (decompressed, as
   * `replaceDatabase` takes it), or null when it has none. When the adapter
   * has this call, the updater asks it before the swap and swaps only a file
   * that holds the manifest's release, so a manifest that points at an older
   * file cannot roll the app back. Without it, the release is read only after
   * the swap. The adapter may write the bytes to the file it will swap in and
   * keep that file for `replaceDatabase`. When it throws, the update stops
   * with reason `read` and the database is not touched.
   */
  candidateDataVersion?(bytes: Uint8Array): Promise<string | null>;
}

/** The fetch the updater uses: `globalThis.fetch` fits, and must follow redirects. */
export type ReleaseFetchLike = (url: string, init: { method: "GET"; headers: Record<string, string> }) => Promise<{
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** Undoes gzip. */
export type Gunzip = (bytes: Uint8Array) => Promise<Uint8Array> | Uint8Array;

export interface ReleaseUpdaterOptions {
  adapter: ReleaseDatabaseAdapter;
  /** The database layouts (`layout_version`) this build can read. */
  readableLayouts: readonly number[];
  /**
   * The record formats (`format_version`) this build can read. A release of
   * a format higher than all of them is not downloaded (`format_unsupported`).
   * A lower one is read, as the data repository's
   * docs/connecting/format-and-updates.md says.
   */
  readableFormats: readonly number[];
  /** Defaults to `DEFAULT_MANIFEST_URL`. */
  manifestUrl?: string;
  /** Defaults to `globalThis.fetch`. */
  fetch?: ReleaseFetchLike;
  /**
   * Defaults to `DecompressionStream("gzip")`. Pass one where that is missing,
   * such as in React Native.
   */
  gunzip?: Gunzip;
  /**
   * Optional storage (AsyncStorage fits), where the updater keeps, under
   * the key `ocdb.release.failed`, the manifest of a release whose database
   * did not hold the manifest's release (`mismatch`), or whose changesets
   * the adapter failed to apply. The first is not downloaded again until the
   * manifest changes, and the second takes the whole database without
   * trying the changesets again. The updater remembers both in memory
   * without this, and across restarts with it.
   */
  storage?: StorageAdapter;
  /**
   * Optional. The largest changeset, in bytes once gunzipped, that this app
   * can apply. A path with a larger one downloads the whole database
   * instead. The updater reads the size from the manifest's `unpacked_bytes`
   * before downloading anything, and checks each changeset again once
   * gunzipped, so a manifest without the field is covered too (the larger
   * changeset is then downloaded once, and dropped). Set it where the app's
   * SQLite library copies a whole changeset into a heap of its own: on
   * Android, expo-sqlite's `applyChangesetAsync` takes it as one Java byte
   * array, which must fit under the app's heap limit (often 256 MB).
   */
  maxChangesetUnpackedBytes?: number;
}

/**
 * What an update did. `older_release`: the latest manifest names an older
 * release than the database holds, so nothing was downloaded or changed.
 * An apply that throws has no status of its own: the updater takes the
 * whole database and puts the error in `applyError`.
 */
export type ReleaseUpdateStatus = "up_to_date" | "updated" | "replaced" | "older_release" | "layout_unsupported" | "format_unsupported" | "failed";

/**
 * Why an update stopped. `network`: a request failed or answered other than
 * 2xx. `manifest`: the manifest is not one the updater can read. `checksum`: a
 * download's size or SHA-256 is not the manifest's. `gunzip`: a download did
 * not decompress. `read`, `replace`: that adapter call threw. `apply` is no
 * longer answered: when `applyChangesets` throws, the updater takes the
 * whole database and the error is in `applyError`.
 * `mismatch`: the downloaded database (read with `candidateDataVersion`
 * before the swap, or after it), or the database after a chain and then a
 * whole database, names another release than the manifest's. The same
 * manifest is then answered `mismatch` without a download until it changes.
 * A manifest also fails as `manifest` when its database url is not https, or
 * when its `data_version` is not a release name (`<yyyymmdd>T<hhmmss>Z-<short
 * sha>`) or is dated more than 7 days ahead of the device clock.
 */
export type ReleaseUpdateReason = "network" | "manifest" | "checksum" | "gunzip" | "read" | "apply" | "replace" | "mismatch";

export interface ReleaseUpdateResult {
  status: ReleaseUpdateStatus;
  /** The release the app's database holds after the run, or null when it has none. */
  dataVersion: string | null;
  /** Set when `status` is `failed`. */
  reason?: ReleaseUpdateReason;
  /** Set when `status` is `failed`: what went wrong behind `reason`, such as the error an adapter call threw. */
  cause?: ReleaseUpdateCause;
  /**
   * Set when this run's `applyChangesets` threw: the error it threw. Also set
   * when a changeset did not match the manifest or did not decompress. The
   * updater then took the whole database, so `status`, `reason` and `cause`
   * say how that went: `replaced` when it worked.
   */
  applyError?: ReleaseUpdateCause;
}

/**
 * What went wrong behind a failed update's `reason`. For a thrown error, its
 * `name` and `message`. Otherwise the updater's own name for the problem
 * (`HttpStatus`, `SizeMismatch`, `ChecksumMismatch`, `ManifestInvalid`,
 * `ReleaseMismatch`) and what it found. `message` is cut to
 * `MAX_CAUSE_MESSAGE` characters. It carries no stack.
 */
export interface ReleaseUpdateCause {
  name: string;
  message: string;
}

/** The longest `cause.message` an update answers. */
export const MAX_CAUSE_MESSAGE = 500;

export interface ReleaseUpdater {
  /**
   * Bring the app's database to the newest release. `knownDataVersion` is the
   * newest release the app has heard of (the recent list's
   * `release.data_version`): when it is the database's own, the update makes
   * no request. Never throws: every outcome is in the result. A call made
   * while another is running gets the running one's result, whatever its
   * options.
   */
  update(options?: { knownDataVersion?: string }): Promise<ReleaseUpdateResult>;
}

interface ReleaseFile {
  url: string;
  sha256: string;
  bytes: number;
  /** The file's size once gunzipped (`unpacked_bytes`), when the manifest gives it. */
  unpackedBytes?: number;
}

interface ChangesetEntry extends ReleaseFile {
  from: string;
  to: string;
  day: boolean;
}

interface Manifest {
  data_version: string;
  format_version: number;
  layout_version: number;
  database: ReleaseFile;
  changesets: ChangesetEntry[];
}

class UpdateStopped extends Error {
  constructor(
    readonly reason: ReleaseUpdateReason,
    readonly detail: ReleaseUpdateCause,
    /** A download that stopped short of the manifest's size, which another try can complete. */
    readonly stoppedShort = false,
  ) {
    super(reason);
  }
}

const shorten = (message: string) => (message.length > MAX_CAUSE_MESSAGE ? `${message.slice(0, MAX_CAUSE_MESSAGE - 1)}…` : message);

/** The name and message of something thrown, without its stack. */
function causeOf(error: unknown): ReleaseUpdateCause {
  if (error instanceof Error) return { name: error.name || "Error", message: shorten(String(error.message)) };
  let message: string;
  try {
    message = typeof error === "string" ? error : JSON.stringify(error) ?? String(error);
  } catch {
    message = String(error);
  }
  return { name: typeof error, message: shorten(message) };
}

const stopped = (reason: ReleaseUpdateReason, name: string, message: string) => new UpdateStopped(reason, { name, message: shorten(message) });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isFile = (value: unknown): value is ReleaseFile =>
  isRecord(value) && typeof value.url === "string" && typeof value.sha256 === "string" && Number.isInteger(value.bytes);

/** A manifest's `unpacked_bytes`, or undefined when it is missing or not a whole number of bytes. */
const unpackedOf = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined);

/** A url parsed as `fetch` reads it, or undefined when it is not https. */
function httpsUrl(url: string): URL | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  return parsed.protocol === "https:" ? parsed : undefined;
}

/**
 * The release downloads a database url sits in: its origin and its path
 * without the last two parts (the release tag and the file), ending in "/".
 * A shorter path, as a mirror serving every file from one folder has, gives
 * "/".
 */
function downloadsOf(database: URL): { origin: string; path: string } {
  const parts = database.pathname.split("/").slice(1, -2);
  return { origin: database.origin, path: `/${parts.map((part) => `${part}/`).join("")}` };
}

/**
 * The changeset url as fetched, when it is under `home`. It is parsed first,
 * as `fetch` would parse it (which drops tabs and newlines and resolves
 * `..`), and the parsed origin and path are compared, never the raw text.
 */
function underHome(url: string, home: { origin: string; path: string }): string | undefined {
  const parsed = httpsUrl(url);
  if (!parsed || parsed.origin !== home.origin || !parsed.pathname.startsWith(home.path)) return undefined;
  if (/\.\.|%2e/i.test(parsed.pathname.slice(home.path.length))) return undefined;
  return parsed.href;
}

function readManifest(value: unknown): Manifest {
  if (
    !isRecord(value) ||
    typeof value.data_version !== "string" ||
    !Number.isInteger(value.format_version) ||
    !Number.isInteger(value.layout_version) ||
    !isFile(value.database)
  ) {
    throw stopped("manifest", "ManifestInvalid", "the manifest lacks data_version, format_version, layout_version or database");
  }
  const database = httpsUrl(value.database.url);
  if (!database) throw stopped("manifest", "ManifestInvalid", "the manifest's database url is not https");
  // A changeset is downloaded only from where the database is: the same release downloads
  // (for GitHub, https://github.com/<owner>/<repo>/releases/download/), so a bad entry
  // cannot send the app to another host or repository.
  const home = downloadsOf(database);
  const changesets: ChangesetEntry[] = [];
  for (const entry of Array.isArray(value.changesets) ? (value.changesets as unknown[]) : []) {
    if (!isFile(entry) || typeof (entry as unknown as Record<string, unknown>).from !== "string" || typeof (entry as unknown as Record<string, unknown>).to !== "string") continue;
    const url = underHome(entry.url, home);
    if (url === undefined) continue;
    const { from, to, day } = entry as unknown as { from: string; to: string; day?: unknown };
    const unpackedBytes = unpackedOf((entry as unknown as Record<string, unknown>).unpacked_bytes);
    changesets.push({ url, sha256: entry.sha256, bytes: entry.bytes, ...(unpackedBytes === undefined ? {} : { unpackedBytes }), from, to, day: day === true });
  }
  const databaseUnpacked = unpackedOf((value.database as unknown as Record<string, unknown>).unpacked_bytes);
  return {
    data_version: value.data_version,
    format_version: value.format_version as number,
    layout_version: value.layout_version as number,
    database: {
      url: database.href,
      sha256: value.database.sha256,
      bytes: value.database.bytes,
      ...(databaseUnpacked === undefined ? {} : { unpackedBytes: databaseUnpacked }),
    },
    changesets,
  };
}

/**
 * The fewest changesets that lead from `from` to `to`, or null when none do.
 * Of two paths with as few files, the one with more daily changesets wins.
 * A breadth-first search, one level of files at a time.
 */
function changesetPath<C extends { from: string; to: string; day: boolean }>(changesets: readonly C[], from: string, to: string): C[] | null {
  if (from === to) return [];
  // For each release reached: the changeset into it and how many of the path's files are not daily.
  const best = new Map<string, { via: C | null; nonDaily: number }>([[from, { via: null, nonDaily: 0 }]]);
  let frontier = [from];
  while (frontier.length > 0 && !best.has(to)) {
    const level = new Map<string, { via: C; nonDaily: number }>();
    for (const at of frontier) {
      const here = best.get(at)!;
      for (const edge of changesets) {
        if (edge.from !== at || best.has(edge.to)) continue;
        const nonDaily = here.nonDaily + (edge.day ? 0 : 1);
        const known = level.get(edge.to);
        if (!known || nonDaily < known.nonDaily) level.set(edge.to, { via: edge, nonDaily });
      }
    }
    for (const [release, step] of level) best.set(release, step);
    frontier = [...level.keys()];
  }
  if (!best.has(to)) return null;
  const path: C[] = [];
  for (let step = best.get(to)!; step.via; step = best.get(step.via.from)!) path.unshift(step.via);
  return path;
}

async function decompressionStreamGunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }).pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * The release updater: keeps the app's copy of the Open Camping DB release
 * database current from the data repository's manifest, by applying
 * changesets in order or, when that is not possible, downloading the whole
 * database. See docs/integration.md, "Keeping the data current".
 */
export function createReleaseUpdater(options: ReleaseUpdaterOptions): ReleaseUpdater {
  const { adapter, readableLayouts, readableFormats } = options;
  const wholeNumbers = (list: readonly number[] | undefined) => Array.isArray(list) && list.length > 0 && list.every(Number.isInteger);
  if (!wholeNumbers(readableLayouts)) throw new TypeError("createReleaseUpdater: readableLayouts must list the layout versions this build reads");
  if (!wholeNumbers(readableFormats)) throw new TypeError("createReleaseUpdater: readableFormats must list the format versions this build reads");
  const newestFormat = Math.max(...readableFormats);
  const maxChangeset = options.maxChangesetUnpackedBytes;
  if (maxChangeset !== undefined && !(Number.isSafeInteger(maxChangeset) && maxChangeset > 0)) {
    throw new TypeError("createReleaseUpdater: maxChangesetUnpackedBytes must be a whole number of bytes above 0");
  }
  const manifestUrl = options.manifestUrl ?? DEFAULT_MANIFEST_URL;
  if (!httpsUrl(manifestUrl)) throw new TypeError("createReleaseUpdater: manifestUrl must be an https URL");
  const doFetch: ReleaseFetchLike = options.fetch ?? ((url, init) => (globalThis.fetch as unknown as ReleaseFetchLike)(url, init));
  let gunzipFn: Gunzip;
  if (options.gunzip) gunzipFn = options.gunzip;
  else if (typeof globalThis.DecompressionStream === "function") gunzipFn = decompressionStreamGunzip;
  else throw new TypeError("createReleaseUpdater: this runtime has no DecompressionStream, so pass a gunzip option");

  async function get(url: string, accept: string) {
    let res: Awaited<ReturnType<ReleaseFetchLike>>;
    try {
      res = await doFetch(url, { method: "GET", headers: { accept } });
    } catch (error) {
      throw new UpdateStopped("network", causeOf(error));
    }
    if (res.status < 200 || res.status >= 300) throw stopped("network", "HttpStatus", `${url} answered ${res.status}`);
    return res;
  }

  /**
   * Downloads a file, checks its size and SHA-256, and undoes gzip. The
   * download is hashed in place and is unreachable once this returns, so a
   * whole database is held at most twice (compressed and not) while gunzip
   * runs, and once after.
   */
  async function download(file: ReleaseFile, maxUnpacked?: number): Promise<Uint8Array | "too_large"> {
    const res = await get(file.url, "application/octet-stream");
    let gz: Uint8Array;
    try {
      gz = new Uint8Array(await res.arrayBuffer());
    } catch (error) {
      throw new UpdateStopped("network", causeOf(error));
    }
    if (gz.length !== file.bytes) {
      const { reason, detail } = stopped("checksum", "SizeMismatch", `${file.url} is ${gz.length} bytes, the manifest says ${file.bytes}`);
      throw new UpdateStopped(reason, detail, gz.length < file.bytes);
    }
    if (sha256HexBytes(gz) !== file.sha256.toLowerCase()) throw stopped("checksum", "ChecksumMismatch", `${file.url} does not match the manifest's SHA-256`);
    // A gzip file ends with its unpacked size modulo 2^32 (RFC 1952, ISIZE): a
    // file over the limit is dropped without gunzipping it.
    if (maxUnpacked !== undefined && gz.length >= 18) {
      const isize = (gz[gz.length - 4]! | (gz[gz.length - 3]! << 8) | (gz[gz.length - 2]! << 16) | (gz[gz.length - 1]! << 24)) >>> 0;
      if (isize > maxUnpacked) return "too_large";
    }
    let unpacked: Uint8Array;
    try {
      unpacked = await gunzipFn(gz);
    } catch (error) {
      throw new UpdateStopped("gunzip", causeOf(error));
    }
    // ISIZE wraps past 4 GiB, and an app's gunzip may differ: the gunzipped length decides.
    return maxUnpacked !== undefined && unpacked.length > maxUnpacked ? "too_large" : unpacked;
  }

  /** download() for a file that is never over a limit: the whole database. */
  async function downloadWhole(file: ReleaseFile): Promise<Uint8Array> {
    return (await download(file)) as Uint8Array;
  }

  /** Runs an adapter call, stopping the update with `reason` when it throws. */
  async function orStop<T>(reason: ReleaseUpdateReason, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      throw new UpdateStopped(reason, causeOf(error));
    }
  }

  const mismatch = (manifest: Manifest, holds: string | null, when: string): ReleaseUpdateCause => ({
    name: "ReleaseMismatch",
    message: shorten(`the database holds ${holds ?? "no release"} ${when}, the manifest names ${manifest.data_version}`),
  });

  /**
   * Downloads the whole database and, unless the adapter's
   * candidateDataVersion finds it holds another release, swaps it in. Gives
   * the release the app's database holds after, or a mismatch.
   */
  async function replaceWhole(manifest: Manifest): Promise<{ dataVersion: string | null } | { refused: string | null }> {
    const database = await downloadWhole(manifest.database);
    if (adapter.candidateDataVersion) {
      const candidate = await orStop("read", () => adapter.candidateDataVersion!(database));
      if (candidate !== manifest.data_version) return { refused: candidate };
    }
    await orStop("replace", () => adapter.replaceDatabase(database));
    return { dataVersion: await orStop("read", () => adapter.currentDataVersion()) };
  }

  // A manifest whose database did not hold its release, as `<data_version> <database sha256>`,
  // so it is not downloaded again until the manifest changes. Or, as `apply <data_version>
  // <database sha256>`, a manifest whose changesets the adapter failed to apply, so later runs
  // take its whole database without applying them again. Or, as `whole <reason> <data_version>
  // <database sha256>`, a manifest whose whole database, taken after its changesets failed to
  // apply, was downloaded and then failed with <reason>, so it is not downloaded again. Or, as
  // `once <reason> <data_version> <database sha256>`, one whose whole database failed with a
  // read or replace <reason>, held when a read or a replace fails again, or was damaged after a
  // damaged changeset, held when it is damaged again; its changesets are not applied again.
  const FAILED_KEY = "ocdb.release.failed";
  // Failures of a whole database that was downloaded in full, held at once: the bytes the
  // manifest names are wrong, as a download longer than the manifest's size is. A download
  // that stopped short of it (a SizeMismatch with fewer bytes) is not held.
  const HELD_AT_ONCE = ["checksum", "gunzip"] as const;
  // Failures of the app's database that can pass, as "database is locked" does: held when one
  // of them fails twice in a row for the same manifest, a read and a replace counting as the
  // same failure. A network failure is never held.
  const HELD_ON_REPEAT = ["read", "replace"] as const;
  const HELD_REASONS: readonly string[] = [...HELD_AT_ONCE, ...HELD_ON_REPEAT];
  let failedRelease: string | null | undefined;
  const failedKeyOf = (manifest: Manifest) => `${manifest.data_version} ${manifest.database.sha256.toLowerCase()}`;
  async function readFailed(): Promise<string | null> {
    if (failedRelease !== undefined) return failedRelease;
    try {
      failedRelease = (await options.storage?.getItem(FAILED_KEY)) ?? null;
    } catch {
      failedRelease = null;
    }
    return failedRelease;
  }
  async function writeFailed(value: string | null): Promise<void> {
    if (failedRelease === value) return;
    failedRelease = value;
    try {
      if (value === null) await options.storage?.removeItem(FAILED_KEY);
      else await options.storage?.setItem(FAILED_KEY, value);
    } catch {
      // Kept in memory: a failed save only means one more download after a restart.
    }
  }

  /**
   * Whether to apply a path rather than download the whole database: it is
   * 1 to MAX_CHANGESET_CHAIN files, its downloads add up to fewer bytes than
   * the database's, its changesets add up unpacked to fewer bytes than the
   * database's when the manifest gives every size, and none is known to be
   * larger unpacked than maxChangesetUnpackedBytes.
   */
  function takesChain(path: readonly ChangesetEntry[], database: ReleaseFile): boolean {
    if (path.length === 0 || path.length > MAX_CHANGESET_CHAIN) return false;
    if (path.reduce((sum, entry) => sum + entry.bytes, 0) >= database.bytes) return false;
    const unpacked = path.map((entry) => entry.unpackedBytes);
    if (database.unpackedBytes !== undefined && unpacked.every((size) => size !== undefined)) {
      if (unpacked.reduce((sum: number, size) => sum + size!, 0) >= database.unpackedBytes) return false;
    }
    return maxChangeset === undefined || unpacked.every((size) => size === undefined || size <= maxChangeset);
  }

  let running: Promise<ReleaseUpdateResult> | undefined;

  return {
    update(updateOptions = {}) {
      running ??= run(updateOptions).finally(() => {
        running = undefined;
      });
      return running;
    },
  };

  async function run(updateOptions: { knownDataVersion?: string }): Promise<ReleaseUpdateResult> {
    let dataVersion: string | null = null;
    // What this run's applyChangesets threw, when it did.
    let applyError: ReleaseUpdateCause | undefined;
    // Whether that was a changeset damaged on its way, which may be sound next time, as may a whole database damaged after it.
    let damagedOnTheWay = false;
    // The manifest's failed key, once the run is taking the whole database because its chain failed to apply.
    let wholeAfterApply: string | undefined;
    try {
      dataVersion = await orStop("read", () => adapter.currentDataVersion());
      if (updateOptions.knownDataVersion !== undefined && updateOptions.knownDataVersion === dataVersion) {
        return { status: "up_to_date", dataVersion };
      }
      const res = await get(manifestUrl, "application/json");
      let body: unknown;
      try {
        body = await res.json();
      } catch (error) {
        throw new UpdateStopped("manifest", causeOf(error));
      }
      const manifest = readManifest(body);
      const versionProblem = dataVersionProblem(manifest.data_version);
      if (versionProblem) throw stopped("manifest", "ManifestInvalid", `the manifest's data_version ${manifest.data_version}: ${versionProblem}`);
      if (manifest.format_version > newestFormat) return { status: "format_unsupported", dataVersion };
      if (!readableLayouts.includes(manifest.layout_version)) return { status: "layout_unsupported", dataVersion };
      const layout = dataVersion === null ? null : await orStop("read", () => adapter.currentLayoutVersion());
      if (manifest.data_version === dataVersion && manifest.layout_version === layout) return { status: "up_to_date", dataVersion };
      // A manifest older than the database the app has (an older release marked latest) is never applied:
      // rolling back would bring back everything later releases took out. A database whose own
      // data_version is not a release name, or is dated more than 7 days ahead of the clock, gives
      // no time to keep: it is moved onto the manifest's release.
      const manifestTime = dataVersionTime(manifest.data_version)!;
      const localTime = dataVersion === null || dataVersionProblem(dataVersion) ? undefined : dataVersionTime(dataVersion);
      if (localTime !== undefined && manifestTime < localTime) return { status: "older_release", dataVersion };
      const failedKey = failedKeyOf(manifest);
      if ((await readFailed()) === failedKey) {
        const cause = { name: "ReleaseMismatch", message: shorten(`an earlier update found this manifest's database does not hold ${manifest.data_version}, so it is not downloaded again until the manifest changes`) };
        return { status: "failed", dataVersion, reason: "mismatch", cause };
      }

      // An apply that threw for this manifest is not tried again: its whole database is taken.
      const applyFailedKey = `apply ${failedKey}`;
      const remembered = await readFailed();
      // And when that whole database was downloaded and then failed, it is not downloaded again.
      const held = remembered?.startsWith("whole ") && remembered.endsWith(` ${failedKey}`) ? remembered.split(" ")[1] : undefined;
      if (held !== undefined) {
        const reason: ReleaseUpdateReason = HELD_REASONS.includes(held) ? (held as ReleaseUpdateReason) : "replace";
        const cause = {
          name: "WholeDatabaseHeld",
          message: shorten(`an earlier update could not use this manifest's changesets, then downloaded its whole database and failed with ${reason}, so it is not downloaded again until the manifest changes`),
        };
        return { status: "failed", dataVersion, reason, cause };
      }
      const applyFailedBefore = remembered === applyFailedKey || (remembered?.startsWith("once ") === true && remembered.endsWith(` ${failedKey}`));
      const path = dataVersion !== null && layout === manifest.layout_version && !applyFailedBefore ? changesetPath(manifest.changesets, dataVersion, manifest.data_version) : null;
      if (path && takesChain(path, manifest.database)) {
        // Download and check every file before touching the database, so a
        // failed download leaves it on its release.
        let chain: Uint8Array[] | null = [];
        for (const entry of path) {
          let bytes: Uint8Array | "too_large";
          try {
            bytes = await download(entry, maxChangeset);
          } catch (error) {
            // One that is damaged where it is published would otherwise hold the app on its release until the manifest changes.
            if (!(error instanceof UpdateStopped) || (error.reason !== "checksum" && error.reason !== "gunzip")) throw error;
            applyError = error.detail;
            damagedOnTheWay = true;
            chain = null;
            break;
          }
          // Larger once gunzipped than the app can apply, as a manifest without
          // unpacked_bytes, or one that understates it, can hide: take the whole database instead.
          if (bytes === "too_large") {
            chain = null;
            break;
          }
          chain.push(bytes);
        }
        if (chain) {
          const ready = chain;
          try {
            await adapter.applyChangesets(ready);
          } catch (error) {
            // An adapter whose commit went through and whose close then threw
            // (expo-sqlite closes its exclusive connection in a finally) is on
            // the manifest's release already: nothing more to download.
            const after = await adapter.currentDataVersion().catch(() => dataVersion);
            if (after === manifest.data_version) {
              await writeFailed(null);
              return { status: "updated", dataVersion: after };
            }
            // The adapter's contract leaves the database on the release it
            // started from, so take the whole database instead: an apply that
            // fails the same way each time would otherwise keep the phone on
            // its release for good. Remembered before the download, so that
            // when the download fails, or the app is closed during it, later
            // runs for this manifest do not apply the chain again.
            applyError = causeOf(error);
            await writeFailed(applyFailedKey);
            // As the contract says, unless the adapter broke it.
            dataVersion = after;
          }
          if (!applyError) {
            dataVersion = await orStop("read", () => adapter.currentDataVersion());
            if (dataVersion === manifest.data_version) {
              await writeFailed(null);
              return { status: "updated", dataVersion };
            }
            // The chain left another release than the manifest's, as an apply
            // that settles conflicts by replacing rows can: start again from the
            // whole database.
          }
        }
      }
      const withApplyError = applyError ? { applyError } : {};
      wholeAfterApply = applyError !== undefined || applyFailedBefore ? failedKey : undefined;
      const replaced = await replaceWhole(manifest);
      if ("refused" in replaced) {
        await writeFailed(failedKey);
        return { status: "failed", dataVersion, reason: "mismatch", cause: mismatch(manifest, replaced.refused, "in the downloaded file, which was not swapped in"), ...withApplyError };
      }
      dataVersion = replaced.dataVersion;
      if (dataVersion !== manifest.data_version) {
        await writeFailed(failedKey);
        return { status: "failed", dataVersion, reason: "mismatch", cause: mismatch(manifest, dataVersion, "after the replace"), ...withApplyError };
      }
      await writeFailed(null);
      return { status: "replaced", dataVersion, ...withApplyError };
    } catch (error) {
      const reason = error instanceof UpdateStopped ? error.reason : "read";
      const cause = error instanceof UpdateStopped ? error.detail : causeOf(error);
      // A failed chain or replace leaves the database on the release it had.
      const now = await adapter.currentDataVersion().catch(() => dataVersion);
      // The whole database taken after an apply failed was downloaded in full and then failed:
      // remember it, so a phone whose disk is full does not download it on every run. A newer
      // manifest, which a release brings several times a day, tries again.
      if (wholeAfterApply !== undefined) {
        if ((HELD_AT_ONCE as readonly string[]).includes(reason) && !(error instanceof UpdateStopped && error.stoppedShort)) {
          // Two damaged downloads in one run can be the network, so the whole database is taken once more.
          await writeFailed(`${damagedOnTheWay ? "once" : "whole"} ${reason} ${wholeAfterApply}`);
        } else if ((HELD_ON_REPEAT as readonly string[]).includes(reason)) {
          // A read and a replace are one failure of the app's database: either after the other holds it.
          const before = await readFailed();
          const again = HELD_ON_REPEAT.some((r) => before === `once ${r} ${wholeAfterApply}`);
          await writeFailed(again ? `whole ${reason} ${wholeAfterApply}` : `once ${reason} ${wholeAfterApply}`);
        }
      }
      return { status: "failed", dataVersion: now, reason, cause, ...(applyError ? { applyError } : {}) };
    }
  }
}
