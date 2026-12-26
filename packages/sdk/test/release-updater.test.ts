import { describe, expect, it } from "vitest";
import {
  MAX_CAUSE_MESSAGE,
  createReleaseUpdater,
  sha256HexBytes,
  type ReleaseDatabaseAdapter,
  type ReleaseFetchLike,
  type ReleaseUpdaterOptions,
  type StorageAdapter,
} from "../src/index.js";

const MANIFEST_URL = "https://example.org/releases/latest/download/manifest.json";
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder().decode(bytes));

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }).pipeThrough(new CompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A release's data version, numbered so tests read as "release 3". */
const v = (n: number) => `202611${String(1 + Math.floor(n / 24)).padStart(2, "0")}T${String(n % 24).padStart(2, "0")}0000Z-${String(n).padStart(7, "0")}`;

/**
 * A fake release database: a changeset is JSON { from, to } and refuses to
 * apply to any other release, and a whole database is JSON { data_version,
 * layout_version }. A chain is applied all or nothing, as one transaction.
 */
function fakeDatabase(start: { dataVersion: string | null; layout: number | null }, failApplyAt?: string) {
  const state = { dataVersion: start.dataVersion, layout: start.layout, applied: [] as string[], chains: [] as number[], replaced: [] as string[], failApplyAt };
  const adapter: ReleaseDatabaseAdapter = {
    currentDataVersion: async () => state.dataVersion,
    currentLayoutVersion: async () => state.layout,
    applyChangesets: async (chain) => {
      state.chains.push(chain.length);
      let at = state.dataVersion;
      const applied: string[] = [];
      for (const bytes of chain) {
        const { from, to } = decode(bytes) as { from: string; to: string };
        if (from !== at) throw new Error(`changeset from ${from} applied to ${at}`);
        if (to === state.failApplyAt) throw new Error("conflict");
        applied.push(`${from}>${to}`);
        at = to;
      }
      state.applied.push(...applied);
      state.dataVersion = at;
    },
    replaceDatabase: async (bytes) => {
      const db = decode(bytes) as { data_version: string; layout_version: number };
      state.replaced.push(db.data_version);
      state.dataVersion = db.data_version;
      state.layout = db.layout_version;
    },
  };
  return { adapter, state };
}

/** A run of `length` bytes that gzip can't shrink, so a test database is larger than its changesets. */
function noise(length: number): string {
  let x = 2463534242;
  let out = "";
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    out += String.fromCharCode(33 + ((x >>> 0) % 94)).replace(/["\\]/, "x");
  }
  return out;
}

interface Hop {
  from: number;
  to: number;
  day?: boolean;
}

interface ReleaseShape {
  layout?: number;
  format?: number;
  /** Undefined leaves format_version out. */
  formatVersion?: number | null;
  /** Bytes of noise in the whole database, so it is larger than a chain. Default 20,000. */
  databaseNoise?: number;
  /** Serve the files as they are, without gzip, padded to these sizes (for an updater with `gunzip: (b) => b`). */
  plain?: { databaseBytes: number };
  /** The data_version the whole database holds. Defaults to the manifest's. */
  databaseVersion?: string;
  /** Give every entry `unpacked_bytes`, its size once gunzipped. */
  unpacked?: boolean;
}

/** A manifest for release `latest` with the given changesets, and the files it points at. */
async function release(latest: number, hops: Hop[], shape: ReleaseShape | number = {}) {
  const opts: ReleaseShape = typeof shape === "number" ? { layout: shape } : shape;
  const layout = opts.layout ?? 1;
  const files = new Map<string, Uint8Array>();
  const entry = async (file: string, raw: Uint8Array, size?: number) => {
    const padded = size === undefined ? raw : new Uint8Array([...raw, ...new Array(Math.max(0, size - raw.length)).fill(0x20)]);
    const served = opts.plain ? padded : await gzip(padded);
    const url = `https://example.org/releases/download/data-${latest}/${file}`;
    files.set(url, served);
    return { file, url, sha256: sha256HexBytes(served), bytes: served.length, ...(opts.unpacked ? { unpacked_bytes: padded.length } : {}) };
  };
  const database = { data_version: opts.databaseVersion ?? v(latest), layout_version: layout, ...(opts.plain ? {} : { noise: noise(opts.databaseNoise ?? 20_000) }) };
  const manifest = {
    ...(opts.formatVersion === null ? {} : { format_version: opts.formatVersion ?? opts.format ?? 12 }),
    format_minor: 2,
    layout_version: layout,
    data_version: v(latest),
    database: await entry("ocdb.sqlite.gz", encode(database), opts.plain?.databaseBytes),
    changesets: await Promise.all(
      hops.map(async (hop) => ({
        ...(await entry(`changeset-${hop.day ? "day-" : ""}${hop.from}-${hop.to}.bin.gz`, encode({ from: v(hop.from), to: v(hop.to) }))),
        from: v(hop.from),
        to: v(hop.to),
        day: hop.day ?? false,
      })),
    ),
  };
  return { manifest, files };
}

/** An updater over the fake manifest URL, reading layout 1 and format 12. */
const updaterFor = (adapter: ReleaseDatabaseAdapter, fetch: ReleaseFetchLike, extra: Partial<ReleaseUpdaterOptions> = {}) =>
  createReleaseUpdater({ adapter, readableLayouts: [1], readableFormats: [12], fetch, manifestUrl: MANIFEST_URL, ...extra });

/** A fake fetch serving a manifest and its files, recording every URL asked for. */
function fakeFetch(served: { manifest: unknown; files: Map<string, Uint8Array> }, broken: (url: string) => "throw" | "404" | "corrupt" | undefined = () => undefined) {
  const requests: string[] = [];
  const fetch: ReleaseFetchLike = async (url) => {
    requests.push(url);
    const fault = broken(url);
    if (fault === "throw") throw new TypeError("Network request failed");
    const body = url === MANIFEST_URL ? encode(served.manifest) : served.files.get(url);
    if (!body || fault === "404") return { status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    const bytes = fault === "corrupt" ? body.map((b, i) => (i === body.length - 1 ? b ^ 0xff : b)) : body;
    return { status: 200, json: async () => decode(bytes), arrayBuffer: async () => bytes.slice().buffer };
  };
  return { fetch, requests };
}

const chain = (from: number, to: number): Hop[] => Array.from({ length: to - from }, (_, i) => ({ from: from + i, to: from + i + 1 }));

describe("createReleaseUpdater", () => {
  it("applies a chain of three changesets in order and reports the new release", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "updated", dataVersion: v(3) });
    expect(state.applied).toEqual([`${v(0)}>${v(1)}`, `${v(1)}>${v(2)}`, `${v(2)}>${v(3)}`]);
    // The whole chain goes to the adapter in one call, to apply in one transaction.
    expect(state.chains).toEqual([3]);
    expect(state.replaced).toEqual([]);
  });

  it("never replaces the database with an older release than the one it has", async () => {
    const served = await release(1, []);
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(5), layout: 1 });
    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "older_release", dataVersion: v(5) });
    expect(state.replaced).toEqual([]);
    expect(requests).toEqual([MANIFEST_URL]);
  });

  it("refuses options without a readable layout or format", () => {
    const { adapter } = fakeDatabase({ dataVersion: null, layout: null });
    const fetch: ReleaseFetchLike = async () => ({ status: 503, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) });
    expect(() => updaterFor(adapter, fetch, { readableFormats: [] })).toThrow(/readableFormats/);
    expect(() => updaterFor(adapter, fetch, { readableLayouts: [] })).toThrow(/readableLayouts/);
    expect(() => updaterFor(adapter, fetch, { readableFormats: [12.5] })).toThrow(/readableFormats/);
  });
});

describe("createReleaseUpdater: changesets from elsewhere (audit run-2 OCDB-NV-02)", () => {
  for (const foreign of ["https://evil.example/releases/download/data-3/x.bin.gz", "https://example.org/someone-else/download/data-3/x.bin.gz"]) {
    it(`never downloads a changeset from outside the database's own release downloads: ${foreign}`, async () => {
      const served = await release(3, chain(0, 3));
      // A forged entry with a valid checksum that makes the path one file long.
      const bytes = served.files.get(served.manifest.changesets[0]!.url)!;
      served.files.set(foreign, await gzip(encode({ from: v(0), to: v(3) })));
      const forged = { ...served.manifest.changesets[0]!, url: foreign, to: v(3), sha256: sha256HexBytes(served.files.get(foreign)!), bytes: served.files.get(foreign)!.length };
      served.manifest.changesets.push(forged);
      expect(bytes).toBeDefined();
      const { fetch, requests } = fakeFetch(served);
      const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
      expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "updated", dataVersion: v(3) });
      expect(requests).not.toContain(foreign);
      expect(state.applied).toEqual([`${v(0)}>${v(1)}`, `${v(1)}>${v(2)}`, `${v(2)}>${v(3)}`]);
    });
  }
});

describe("createReleaseUpdater: when to ask", () => {
  it("makes no request when the recent list's release is the one the app has", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(3), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update({ knownDataVersion: v(3) })).toEqual({ status: "up_to_date", dataVersion: v(3) });
    expect(requests).toEqual([]);
  });

  it("asks for the manifest alone when the app turns out to be current", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(3), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update({ knownDataVersion: v(4) })).toEqual({ status: "up_to_date", dataVersion: v(3) });
    expect(requests).toEqual([MANIFEST_URL]);
  });

  it("uses the data repository's latest manifest unless told otherwise", async () => {
    const urls: string[] = [];
    const fetch: ReleaseFetchLike = async (url) => {
      urls.push(url);
      return { status: 503, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    expect(await createReleaseUpdater({ adapter, readableLayouts: [1], readableFormats: [12], fetch }).update()).toEqual({ status: "failed", dataVersion: v(0), reason: "network", cause: { name: "HttpStatus", message: "https://github.com/opencampingdb/data/releases/latest/download/manifest.json answered 503" } });
    expect(urls).toEqual(["https://github.com/opencampingdb/data/releases/latest/download/manifest.json"]);
  });
});

describe("createReleaseUpdater: the whole database", () => {
  it("downloads the whole database when the path is more than 50 changesets", async () => {
    const served = await release(51, chain(0, 51));
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(51) });
    expect(state.applied).toEqual([]);
    expect(requests).toEqual([MANIFEST_URL, served.manifest.database.url]);
  });

  it("applies a path of exactly 50 changesets", async () => {
    const served = await release(50, chain(0, 50));
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "updated", dataVersion: v(50) });
    expect(state.applied).toHaveLength(50);
  });

  it("downloads the whole database across a layout change", async () => {
    const served = await release(3, [], 2);
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(2), layout: 1 });
    const updater = updaterFor(adapter, fetch, { readableLayouts: [1, 2] });

    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(state.layout).toBe(2);
  });

  it("downloads the whole database when the app's release is older than the changesets listed", async () => {
    const served = await release(5, chain(2, 5));
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(5) });
    expect(state.applied).toEqual([]);
  });

  it("downloads the whole database when the app has none", async () => {
    const served = await release(5, chain(2, 5));
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: null, layout: null });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(5) });
  });
});

describe("createReleaseUpdater: a layout the app can't read", () => {
  it("stays on its release and downloads nothing", async () => {
    const served = await release(3, [], 2);
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(2), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "layout_unsupported", dataVersion: v(2) });
    expect(requests).toEqual([MANIFEST_URL]);
    expect(state).toMatchObject({ dataVersion: v(2), layout: 1, applied: [], replaced: [] });
  });
});

describe("createReleaseUpdater: failures leave the release", () => {
  it("throws away a changeset whose checksum is wrong, before applying any, and takes the whole database", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch } = fakeFetch(served, (url) => (url === served.manifest.changesets[2]!.url ? "corrupt" : undefined));
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(3), applyError: { name: "ChecksumMismatch", message: `${served.manifest.changesets[2]!.url} does not match the manifest's SHA-256` } });
    expect(state.applied).toEqual([]);
  });

  it("throws away a whole database whose size is wrong", async () => {
    const served = await release(3, []);
    served.manifest.database.bytes += 1;
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "failed", dataVersion: v(0), reason: "checksum", cause: { name: "SizeMismatch", message: expect.stringMatching(/is \d+ bytes, the manifest says \d+$/) } });
    expect(state.replaced).toEqual([]);
  });

  it("applies nothing when a download fails partway through the chain", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch } = fakeFetch(served, (url) => (url === served.manifest.changesets[1]!.url ? "throw" : undefined));
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "failed", dataVersion: v(0), reason: "network", cause: { name: "TypeError", message: "Network request failed" } });
    expect(state.applied).toEqual([]);
  });

  it("rolls the whole chain back when a changeset partway through it fails, and takes the whole database", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 }, v(2));
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(3), applyError: { name: "Error", message: "conflict" } });
    expect(state.applied).toEqual([]);
    expect(state.chains).toEqual([3]);
    expect(state.replaced).toEqual([v(3)]);
  });

  it("reports updated, and downloads nothing more, when the apply throws after its commit went through", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const closing = {
      ...adapter,
      applyChangesets: async (chain: Uint8Array[]) => {
        await adapter.applyChangesets(chain);
        throw new Error("close failed");
      },
    };
    const updater = updaterFor(closing, fetch);

    expect(await updater.update()).toEqual({ status: "updated", dataVersion: v(3) });
    expect(state.replaced).toEqual([]);
    expect(requests.some((url) => url.endsWith("/ocdb.sqlite.gz"))).toBe(false);
    expect(await updater.update()).toEqual({ status: "up_to_date", dataVersion: v(3) });
  });

  it("keeps the old database when the replace fails", async () => {
    const served = await release(3, []);
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const failing = { ...adapter, replaceDatabase: async () => Promise.reject(new Error("disk full")) };
    const updater = updaterFor(failing, fetch);

    expect(await updater.update()).toEqual({ status: "failed", dataVersion: v(0), reason: "replace", cause: { name: "Error", message: "disk full" } });
  });

  it("fails on a manifest it can't read", async () => {
    const { fetch } = fakeFetch({ manifest: { data_version: v(3) }, files: new Map() });
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "failed", dataVersion: v(0), reason: "manifest", cause: { name: "ManifestInvalid", message: expect.any(String) } });
  });
  it("says why the adapter's apply failed, with no stack", async () => {
    const served = await release(1, chain(0, 1));
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const failing = { ...adapter, applyChangesets: async () => Promise.reject(new RangeError("database or disk is full (code 13)")) };

    const result = await updaterFor(failing, fetch).update();
    expect(result).toEqual({ status: "replaced", dataVersion: v(1), applyError: { name: "RangeError", message: "database or disk is full (code 13)" } });
    expect(JSON.stringify(result)).not.toContain("at ");
  });

  it("says why when the adapter throws something that isn't an Error, and cuts a long message", async () => {
    const served = await release(1, chain(0, 1));
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const stringly = { ...adapter, applyChangesets: async () => Promise.reject("x".repeat(MAX_CAUSE_MESSAGE * 2)) };

    const result = await updaterFor(stringly, fetch).update();
    expect(result.applyError?.name).toBe("string");
    expect(result.applyError?.message).toHaveLength(MAX_CAUSE_MESSAGE);
  });

  it("says why a manifest that isn't JSON failed", async () => {
    const fetch: ReleaseFetchLike = async () => ({ status: 200, json: async () => JSON.parse("<html>"), arrayBuffer: async () => new ArrayBuffer(0) });
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "failed", dataVersion: v(0), reason: "manifest", cause: { name: "SyntaxError", message: expect.any(String) } });
  });

  it("says why reading the database failed", async () => {
    const { fetch } = fakeFetch(await release(1, []));
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const unreadable = { ...adapter, currentDataVersion: async () => Promise.reject(new Error("no such table: release")) };

    expect(await updaterFor(unreadable, fetch).update()).toEqual({ status: "failed", dataVersion: null, reason: "read", cause: { name: "Error", message: "no such table: release" } });
  });
});

describe("createReleaseUpdater: an apply that throws", () => {
  /** A database whose apply always throws, as one in defensive mode does on a layout 4 changeset. */
  function refusingDatabase() {
    const fake = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const adapter = {
      ...fake.adapter,
      applyChangesets: async (chain: Uint8Array[]) => {
        fake.state.chains.push(chain.length);
        throw new Error("table places_search_data may not be modified");
      },
    };
    return { adapter, state: fake.state };
  }
  const applyError = { name: "Error", message: "table places_search_data may not be modified" };
  const changesetUrls = (served: Awaited<ReturnType<typeof release>>) => served.manifest.changesets.map((c) => c.url);

  function memoryStorage() {
    const data = new Map<string, string>();
    const storage: StorageAdapter = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, value) => void data.set(k, value),
      removeItem: (k) => void data.delete(k),
    };
    return { storage, data };
  }

  it("downloads the whole database in its place, and says why the apply failed", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = refusingDatabase();

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "replaced", dataVersion: v(3), applyError });
    expect(requests).toEqual([MANIFEST_URL, ...changesetUrls(served), served.manifest.database.url]);
    expect(state.chains).toEqual([3]);
    expect(state.replaced).toEqual([v(3)]);
  });

  it("keeps the apply's error when the whole database fails too, and leaves the release", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch } = fakeFetch(served, (url) => (url === served.manifest.database.url ? "throw" : undefined));
    const { adapter, state } = refusingDatabase();

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "failed", dataVersion: v(0), reason: "network", cause: { name: "TypeError", message: "Network request failed" }, applyError });
    expect(state.replaced).toEqual([]);
  });

  it("keeps the apply's error when the whole database names another release", async () => {
    const served = await release(3, chain(0, 3), { databaseVersion: v(2) });
    const { fetch } = fakeFetch(served);
    const { adapter } = refusingDatabase();

    expect(await updaterFor(adapter, fetch).update()).toMatchObject({ status: "failed", reason: "mismatch", applyError });
  });

  it("does not apply the chain again for the same manifest: the next run takes the whole database", async () => {
    const served = await release(3, chain(0, 3));
    let databaseDown = true;
    const { fetch, requests } = fakeFetch(served, (url) => (databaseDown && url === served.manifest.database.url ? "404" : undefined));
    const { adapter, state } = refusingDatabase();
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toMatchObject({ status: "failed", reason: "network", applyError });
    const first = requests.length;

    // Still down: one request for the manifest and one for the database, no changeset, no apply.
    expect(await updater.update()).toEqual({ status: "failed", dataVersion: v(0), reason: "network", cause: { name: "HttpStatus", message: `${served.manifest.database.url} answered 404` } });
    expect(requests.slice(first)).toEqual([MANIFEST_URL, served.manifest.database.url]);

    databaseDown = false;
    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(state.chains).toEqual([3]);
    expect(requests.filter((url) => changesetUrls(served).includes(url))).toHaveLength(3);
  });

  it("remembers the failed apply across a restart when it has storage", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served, (url) => (url === served.manifest.database.url ? "throw" : undefined));
    const { storage, data } = memoryStorage();
    const { adapter, state } = refusingDatabase();

    await updaterFor(adapter, fetch, { storage }).update();
    expect([...data.keys()]).toEqual(["ocdb.release.failed"]);
    const first = requests.length;

    expect(await updaterFor(adapter, fetch, { storage }).update()).toMatchObject({ status: "failed", reason: "network" });
    expect(requests.slice(first)).toEqual([MANIFEST_URL, served.manifest.database.url]);
    expect(state.chains).toEqual([3]);
  });

  it("forgets it once the whole database is in", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch } = fakeFetch(served);
    const { storage, data } = memoryStorage();
    const { adapter } = refusingDatabase();

    expect(await updaterFor(adapter, fetch, { storage }).update()).toMatchObject({ status: "replaced", applyError });
    expect(data.size).toBe(0);
  });

  it("does not download the whole database again when it was downloaded and failed twice, as on a full disk", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { storage } = memoryStorage();
    const full = { name: "Error", message: "database or disk is full" };
    const { adapter: refusing, state } = refusingDatabase();
    const adapter = { ...refusing, replaceDatabase: async () => Promise.reject(new Error(full.message)) };

    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({ status: "failed", dataVersion: v(0), reason: "replace", cause: full, applyError });
    // A replace can fail once and pass, so it is tried a second time.
    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({ status: "failed", dataVersion: v(0), reason: "replace", cause: full });
    const first = requests.length;

    // After the same failure twice, and after a restart too: only the manifest is asked for.
    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({
      status: "failed",
      dataVersion: v(0),
      reason: "replace",
      cause: { name: "WholeDatabaseHeld", message: expect.stringContaining("not downloaded again until the manifest changes") },
    });
    expect(requests.slice(first)).toEqual([MANIFEST_URL]);
    expect(state.chains).toEqual([3]);
  });

  it("downloads the whole database again after a download that stopped short", async () => {
    const served = await release(3, chain(0, 3));
    const database = served.manifest.database;
    let short = true;
    const { fetch: serve, requests } = fakeFetch(served);
    // A download that stopped short, or a captive portal's page: fewer bytes than the manifest's.
    const fetch: ReleaseFetchLike = async (url, init) => {
      const res = await serve(url, init);
      if (!short || url !== database.url) return res;
      const bytes = new Uint8Array(await res.arrayBuffer()).slice(0, 100);
      return { ...res, arrayBuffer: async () => bytes.buffer };
    };
    const { storage } = memoryStorage();
    const { adapter, state } = refusingDatabase();

    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({
      status: "failed",
      dataVersion: v(0),
      reason: "checksum",
      cause: { name: "SizeMismatch", message: `${database.url} is 100 bytes, the manifest says ${database.bytes}` },
      applyError,
    });
    const first = requests.length;

    short = false;
    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(requests.slice(first)).toEqual([MANIFEST_URL, database.url]);
    expect(state.chains).toEqual([3]);
  });

  it("holds a whole database longer than the manifest says at once", async () => {
    const served = await release(3, chain(0, 3));
    const database = served.manifest.database;
    const { fetch: serve, requests } = fakeFetch(served);
    // More bytes than the manifest names, as a server that appends a page to the file: downloading again gives the same.
    const fetch: ReleaseFetchLike = async (url, init) => {
      const res = await serve(url, init);
      if (url !== database.url) return res;
      const full = new Uint8Array(await res.arrayBuffer());
      const bytes = new Uint8Array(full.length + 10);
      bytes.set(full);
      return { ...res, arrayBuffer: async () => bytes.buffer };
    };
    const { storage } = memoryStorage();
    const { adapter, state } = refusingDatabase();

    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({
      status: "failed",
      dataVersion: v(0),
      reason: "checksum",
      cause: { name: "SizeMismatch", message: `${database.url} is ${database.bytes + 10} bytes, the manifest says ${database.bytes}` },
      applyError,
    });
    const first = requests.length;

    expect(await updaterFor(adapter, fetch, { storage }).update()).toMatchObject({ status: "failed", reason: "checksum", cause: { name: "WholeDatabaseHeld" } });
    expect(requests.slice(first)).toEqual([MANIFEST_URL]);
    expect(state.chains).toEqual([3]);
  });

  it("takes the whole database once more when it and a changeset were both damaged on their way", async () => {
    const served = await release(3, chain(0, 3));
    for (const mended of [true, false]) {
      let bad = true;
      const { fetch, requests } = fakeFetch(served, (url) => (bad && url !== MANIFEST_URL ? "corrupt" : undefined));
      const { storage } = memoryStorage();
      const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
      const update = () => updaterFor(adapter, fetch, { storage }).update();
      expect(await update()).toMatchObject({ status: "failed", reason: "checksum", dataVersion: v(0) });
      if (mended) bad = false;
      expect(await update()).toMatchObject(mended ? { status: "replaced", dataVersion: v(3) } : { status: "failed", cause: { name: "ChecksumMismatch" } });
      if (mended) continue;
      // Damaged where it is published, it is not downloaded a third time.
      const before = requests.length;
      expect(await update()).toMatchObject({ status: "failed", reason: "checksum", cause: { name: "WholeDatabaseHeld" } });
      expect(requests.slice(before)).toEqual([MANIFEST_URL]);
    }
  });

  it("holds the whole database when a read and a replace fail by turns", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { storage } = memoryStorage();
    const { adapter: refusing, state } = refusingDatabase();
    // A replace that fails, then one that passes with a read after it that fails, and so on.
    let turn = 0;
    let readFails = false;
    const adapter = {
      ...refusing,
      currentDataVersion: async () => {
        if (readFails) {
          readFails = false;
          throw new Error("disk I/O error");
        }
        return refusing.currentDataVersion();
      },
      replaceDatabase: async () => {
        if (turn++ % 2 === 0) throw new Error("database or disk is full");
        readFails = true;
      },
    };

    expect(await updaterFor(adapter, fetch, { storage }).update()).toMatchObject({ status: "failed", reason: "replace", applyError });
    expect(await updaterFor(adapter, fetch, { storage }).update()).toMatchObject({ status: "failed", reason: "read", cause: { name: "Error", message: "disk I/O error" } });
    const first = requests.length;

    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({
      status: "failed",
      dataVersion: v(0),
      reason: "read",
      cause: { name: "WholeDatabaseHeld", message: expect.stringContaining("not downloaded again until the manifest changes") },
    });
    expect(requests.slice(first)).toEqual([MANIFEST_URL]);
    expect(state.chains).toEqual([3]);
  });

  it("downloads the whole database again after a replace that failed once, as on a locked database", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { storage } = memoryStorage();
    const { adapter: refusing, state } = refusingDatabase();
    let locked = 1;
    const adapter = {
      ...refusing,
      replaceDatabase: async (bytes: Uint8Array) => (locked-- > 0 ? Promise.reject(new Error("database is locked")) : refusing.replaceDatabase(bytes)),
    };

    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({ status: "failed", dataVersion: v(0), reason: "replace", cause: { name: "Error", message: "database is locked" }, applyError });
    const first = requests.length;

    expect(await updaterFor(adapter, fetch, { storage }).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(requests.slice(first)).toEqual([MANIFEST_URL, served.manifest.database.url]);
    expect(state.chains).toEqual([3]);
  });

  it("holds a whole database whose checksum is wrong at the full size, at once", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served, (url) => (url === served.manifest.database.url ? "corrupt" : undefined));
    const { storage } = memoryStorage();
    const { adapter } = refusingDatabase();

    expect(await updaterFor(adapter, fetch, { storage }).update()).toMatchObject({ status: "failed", reason: "checksum", cause: { name: "ChecksumMismatch" }, applyError });
    const first = requests.length;

    expect(await updaterFor(adapter, fetch, { storage }).update()).toMatchObject({ status: "failed", reason: "checksum", cause: { name: "WholeDatabaseHeld" } });
    expect(requests.slice(first)).toEqual([MANIFEST_URL]);
  });

  it("downloads a whole database that stopped short again when no apply failed before it", async () => {
    const served = await release(3, []);
    const database = served.manifest.database;
    let short = true;
    const { fetch: serve, requests } = fakeFetch(served);
    const fetch: ReleaseFetchLike = async (url, init) => {
      const res = await serve(url, init);
      if (!short || url !== database.url) return res;
      const bytes = new Uint8Array(await res.arrayBuffer()).slice(0, 100);
      return { ...res, arrayBuffer: async () => bytes.buffer };
    };
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toMatchObject({ status: "failed", reason: "checksum", cause: { name: "SizeMismatch" } });
    short = false;
    expect(await updater.update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(requests.filter((url) => url === database.url)).toHaveLength(2);
  });

  it("holds nothing when a whole database that is not taken after a failed apply fails", async () => {
    const served = await release(3, []);
    const { fetch, requests } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const failing = { ...adapter, replaceDatabase: async () => Promise.reject(new Error("disk full")) };
    const updater = updaterFor(failing, fetch);

    await updater.update();
    await updater.update();
    expect(requests.filter((url) => url === served.manifest.database.url)).toHaveLength(2);
  });

  it("tries changesets again when the manifest changes", async () => {
    const first = await release(3, chain(0, 3));
    const next = await release(4, chain(0, 4));
    let served = first;
    const fetch: ReleaseFetchLike = async (url, init) => fakeFetch(served, (u) => (u === served.manifest.database.url ? "throw" : undefined)).fetch(url, init);
    const fake = fakeDatabase({ dataVersion: v(0), layout: 1 });
    let refuse = true;
    const adapter = { ...fake.adapter, applyChangesets: async (chain: Uint8Array[]) => (refuse ? Promise.reject(new Error("table places_search_data may not be modified")) : fake.adapter.applyChangesets(chain)) };
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toMatchObject({ status: "failed", reason: "network", applyError });
    served = next;
    refuse = false;
    expect(await updater.update()).toEqual({ status: "updated", dataVersion: v(4) });
  });
});

describe("createReleaseUpdater: the path", () => {
  it("takes a daily changeset when it makes the path shorter", async () => {
    const served = await release(4, [...chain(0, 4), { from: 1, to: 4, day: true }]);
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "updated", dataVersion: v(4) });
    expect(state.applied).toEqual([`${v(0)}>${v(1)}`, `${v(1)}>${v(4)}`]);
    expect(requests).toHaveLength(3);
  });

  it("of two paths with as few files, takes the one through a daily changeset", async () => {
    const served = await release(3, [{ from: 0, to: 2 }, { from: 0, to: 1 }, { from: 2, to: 3 }, { from: 1, to: 3, day: true }]);
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const updater = updaterFor(adapter, fetch);

    expect(await updater.update()).toEqual({ status: "updated", dataVersion: v(3) });
    expect(state.applied).toEqual([`${v(0)}>${v(1)}`, `${v(1)}>${v(3)}`]);
  });
});

describe("createReleaseUpdater: a format the app can't read", () => {
  it("stays on its release and downloads nothing when the format is newer than any it reads", async () => {
    const served = await release(3, chain(0, 3), { format: 13 });
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch, { readableFormats: [11, 12] }).update()).toEqual({ status: "format_unsupported", dataVersion: v(0) });
    expect(requests).toEqual([MANIFEST_URL]);
    expect(state).toMatchObject({ dataVersion: v(0), applied: [], replaced: [] });
  });

  it("reads a release of a format older than the newest it reads", async () => {
    const served = await release(1, chain(0, 1), { format: 11 });
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "updated", dataVersion: v(1) });
  });

  it("fails on a manifest without a format_version", async () => {
    const served = await release(1, chain(0, 1), { formatVersion: null });
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "failed", dataVersion: v(0), reason: "manifest", cause: { name: "ManifestInvalid", message: expect.any(String) } });
  });
});

describe("createReleaseUpdater: a chain as large as the database", () => {
  const sizes = async (databaseBytes: number) => {
    const plain = await release(3, chain(0, 3), { plain: { databaseBytes: 1 } });
    const chainBytes = plain.manifest.changesets.reduce((sum, c) => sum + c.bytes, 0);
    return release(3, chain(0, 3), { plain: { databaseBytes: databaseBytes === 0 ? chainBytes : chainBytes + databaseBytes } });
  };
  const identity = (bytes: Uint8Array) => bytes;

  it("downloads the whole database when the chain's files add up to as many bytes", async () => {
    const served = await sizes(0);
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch, { gunzip: identity }).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(requests).toEqual([MANIFEST_URL, served.manifest.database.url]);
    expect(state.applied).toEqual([]);
  });

  it("applies the chain when its files add up to fewer bytes than the database", async () => {
    const served = await sizes(1);
    const { fetch, requests } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch, { gunzip: identity }).update()).toEqual({ status: "updated", dataVersion: v(3) });
    expect(requests).not.toContain(served.manifest.database.url);
  });
});

describe("createReleaseUpdater: a release other than the manifest's", () => {
  it("replaces the whole database when the chain leaves the database on another release", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    // An adapter whose apply settles conflicts by replacing rows can end anywhere.
    const drifting = { ...adapter, applyChangesets: async () => void (state.dataVersion = v(2)) };

    expect(await updaterFor(drifting, fetch).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(state.replaced).toEqual([v(3)]);
    expect(requests.at(-1)).toBe(served.manifest.database.url);
  });

  it("fails with mismatch, once, when the whole database names another release", async () => {
    const served = await release(3, chain(0, 3), { databaseVersion: v(2) });
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const drifting = { ...adapter, applyChangesets: async () => void (state.dataVersion = v(1)) };

    expect(await updaterFor(drifting, fetch).update()).toEqual({ status: "failed", dataVersion: v(2), reason: "mismatch", cause: { name: "ReleaseMismatch", message: `the database holds ${v(2)} after the replace, the manifest names ${v(3)}` } });
    expect(requests.filter((url) => url === served.manifest.database.url)).toHaveLength(1);
  });

  it("fails with mismatch when a whole database downloaded at the start names another release", async () => {
    const served = await release(3, [], { databaseVersion: v(2) });
    const { fetch, requests } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: null, layout: null });

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "failed", dataVersion: v(2), reason: "mismatch", cause: { name: "ReleaseMismatch", message: expect.stringContaining(v(2)) } });
    expect(requests).toEqual([MANIFEST_URL, served.manifest.database.url]);
  });

  it("keeps the database the chain left when the replace after it fails", async () => {
    const served = await release(3, chain(0, 3));
    served.manifest.database.bytes += 1;
    const { fetch } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const drifting = { ...adapter, applyChangesets: async () => void (state.dataVersion = v(2)) };

    expect(await updaterFor(drifting, fetch).update()).toEqual({ status: "failed", dataVersion: v(2), reason: "checksum", cause: { name: "SizeMismatch", message: expect.any(String) } });
  });
});

describe("createReleaseUpdater: memory", () => {
  it("hands the adapter the whole database exactly as gunzip gave it, without a copy", async () => {
    const served = await release(3, []);
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: null, layout: null });
    const given: Uint8Array[] = [];
    const received: Uint8Array[] = [];
    const gunzip = (bytes: Uint8Array) => {
      const out = encode({ data_version: v(3), layout_version: 1 });
      given.push(out);
      return out;
    };
    const watching = { ...adapter, replaceDatabase: async (bytes: Uint8Array) => (received.push(bytes), adapter.replaceDatabase(bytes)) };

    expect(await updaterFor(watching, fetch, { gunzip }).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(given).toHaveLength(1);
    expect(received).toHaveLength(1);
    expect(received[0]).toBe(given[0]);
  });
});

describe("createReleaseUpdater: gzip", () => {
  it("hands the adapter the changeset with gzip undone", async () => {
    const served = await release(1, chain(0, 1));
    const { fetch } = fakeFetch(served);
    const seen: unknown[] = [];
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const watching = { ...adapter, applyChangesets: async (chain: Uint8Array[]) => (seen.push(...chain.map(decode)), adapter.applyChangesets(chain)) };
    await updaterFor(watching, fetch).update();

    expect(seen).toEqual([{ from: v(0), to: v(1) }]);
  });

  it("uses the gunzip the app passes", async () => {
    const served = await release(1, chain(0, 1));
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const calls: number[] = [];
    const gunzip = async (bytes: Uint8Array) => {
      calls.push(bytes.length);
      return encode({ from: v(0), to: v(1) });
    };

    expect(await updaterFor(adapter, fetch, { gunzip }).update()).toEqual({ status: "updated", dataVersion: v(1) });
    expect(calls).toEqual([served.manifest.changesets[0]!.bytes]);
  });

  it("fails on a download that isn't gzip", async () => {
    const served = await release(1, chain(0, 1));
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const gunzip = () => {
      throw new Error("incorrect header check");
    };

    expect(await updaterFor(adapter, fetch, { gunzip }).update()).toEqual({
      status: "failed",
      dataVersion: v(0),
      reason: "gunzip",
      cause: { name: "Error", message: "incorrect header check" },
      applyError: { name: "Error", message: "incorrect header check" },
    });
  });
});

describe("createReleaseUpdater: unpacked sizes", () => {
  it("downloads the whole database when the chain's changesets add up unpacked to as many bytes as it", async () => {
    const served = await release(3, chain(0, 3), { unpacked: true });
    const total = served.manifest.changesets.reduce((sum, c) => sum + c.unpacked_bytes!, 0);
    served.manifest.database.unpacked_bytes = total;
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(requests).toEqual([MANIFEST_URL, served.manifest.database.url]);
    expect(state.applied).toEqual([]);
  });

  it("applies the chain when its changesets add up unpacked to fewer bytes than the database", async () => {
    const served = await release(3, chain(0, 3), { unpacked: true });
    served.manifest.database.unpacked_bytes = served.manifest.changesets.reduce((sum, c) => sum + c.unpacked_bytes!, 0) + 1;
    const { fetch, requests } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "updated", dataVersion: v(3) });
    expect(requests).not.toContain(served.manifest.database.url);
  });

  it("goes by the downloads alone when a changeset has no unpacked size", async () => {
    const served = await release(3, chain(0, 3), { unpacked: true });
    served.manifest.database.unpacked_bytes = 1;
    delete (served.manifest.changesets[1] as { unpacked_bytes?: number }).unpacked_bytes;
    const { fetch } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "updated", dataVersion: v(3) });
  });

  it("ignores a changeset's unpacked size that is not a whole number of bytes, under a cap", async () => {
    for (const bad of ["99999", -1, 1.5, true, null]) {
      const served = await release(3, chain(0, 3), { unpacked: true });
      // Read as a number, "99999" would be over the cap and take the whole file.
      (served.manifest.changesets[0] as { unpacked_bytes?: unknown }).unpacked_bytes = bad;
      const { fetch } = fakeFetch(served);
      const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

      expect(await updaterFor(adapter, fetch, { maxChangesetUnpackedBytes: 1_000 }).update()).toEqual({ status: "updated", dataVersion: v(3) });
    }
  });

  it("ignores an unpacked size that is not a whole number of bytes", async () => {
    // Read as a number, each would make the chain as large as the database and take the whole file.
    for (const bad of ["1", -1, 1.5, true, null]) {
      const served = await release(3, chain(0, 3), { unpacked: true });
      (served.manifest.database as { unpacked_bytes?: unknown }).unpacked_bytes = bad;
      (served.manifest.changesets[0] as { unpacked_bytes?: unknown }).unpacked_bytes = bad;
      const { fetch } = fakeFetch(served);
      const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

      expect(await updaterFor(adapter, fetch).update()).toEqual({ status: "updated", dataVersion: v(3) });
    }
  });
});

describe("createReleaseUpdater: maxChangesetUnpackedBytes", () => {
  const largest = (served: Awaited<ReturnType<typeof release>>) => Math.max(...served.manifest.changesets.map((c) => c.unpacked_bytes!));

  it("downloads the whole database, and no changeset, when the manifest names one larger than the cap", async () => {
    const served = await release(3, chain(0, 3), { unpacked: true });
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch, { maxChangesetUnpackedBytes: largest(served) - 1 }).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(requests).toEqual([MANIFEST_URL, served.manifest.database.url]);
    expect(state.applied).toEqual([]);
  });

  it("applies the chain when every changeset is at most the cap", async () => {
    const served = await release(3, chain(0, 3), { unpacked: true });
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch, { maxChangesetUnpackedBytes: largest(served) }).update()).toEqual({ status: "updated", dataVersion: v(3) });
    expect(requests).not.toContain(served.manifest.database.url);
    expect(state.chains).toEqual([3]);
  });

  it("checks the gunzipped size when the manifest has none, and takes the whole database for a larger changeset", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const sizes: number[] = [];
    const gunzip = async (bytes: Uint8Array) => {
      const out = new Uint8Array(await new Response(new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>)).arrayBuffer());
      sizes.push(out.length);
      return out;
    };
    // Every changeset here gunzips to the same length, so the first is already one byte over.
    const unpacked = encode({ from: v(1), to: v(2) }).length;

    expect(await updaterFor(adapter, fetch, { gunzip, maxChangesetUnpackedBytes: unpacked - 1 }).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    // It stops at the first changeset over the cap, applies nothing and downloads the database.
    expect(requests).toEqual([MANIFEST_URL, served.manifest.changesets[0]!.url, served.manifest.database.url]);
    expect(state.applied).toEqual([]);
    expect(state.chains).toEqual([]);
    // The gzip trailer already says the changeset is too large, so only the whole database is gunzipped.
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).not.toBe(unpacked);
  });

  it("checks the gunzipped size when the gzip trailer and the manifest understate it", async () => {
    const served = await release(3, chain(0, 3), { unpacked: true });
    for (const c of served.manifest.changesets) c.unpacked_bytes = 1;
    const { fetch, requests } = fakeFetch(served);
    const { adapter, state } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const unpacked = encode({ from: v(0), to: v(1) }).length;
    // An app's own gunzip, here one that pads, decides over what the trailer says.
    const gunzip = async (bytes: Uint8Array) => {
      const out = new Uint8Array(await new Response(new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>)).arrayBuffer());
      return new Uint8Array([...out, ...new Array(10).fill(0x20)]);
    };

    expect(await updaterFor(adapter, fetch, { gunzip, maxChangesetUnpackedBytes: unpacked + 5 }).update()).toEqual({ status: "replaced", dataVersion: v(3) });
    expect(requests).toEqual([MANIFEST_URL, served.manifest.changesets[0]!.url, served.manifest.database.url]);
    expect(state.applied).toEqual([]);
  });

  it("applies a chain without unpacked sizes when every changeset gunzips to at most the cap", async () => {
    const served = await release(3, chain(0, 3));
    const { fetch, requests } = fakeFetch(served);
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });

    expect(await updaterFor(adapter, fetch, { maxChangesetUnpackedBytes: 1_000 }).update()).toEqual({ status: "updated", dataVersion: v(3) });
    expect(requests).not.toContain(served.manifest.database.url);
  });

  it("refuses a cap that is not a whole number of bytes above 0", async () => {
    const { adapter } = fakeDatabase({ dataVersion: v(0), layout: 1 });
    const { fetch } = fakeFetch(await release(1, chain(0, 1)));
    for (const bad of [0, -1, 1.5, Number.NaN, Infinity]) {
      expect(() => updaterFor(adapter, fetch, { maxChangesetUnpackedBytes: bad })).toThrow(TypeError);
    }
  });
});
