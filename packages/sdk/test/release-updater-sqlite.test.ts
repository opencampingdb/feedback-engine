import type { DatabaseSync as Database } from "node:sqlite";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createReleaseUpdater, sha256HexBytes, type ReleaseDatabaseAdapter, type ReleaseFetchLike } from "../src/index.js";

// A real changeset made with SQLite's session extension (node:sqlite), applied
// through the updater to a real database that also holds a traveller's own table.
// Skipped on a Node whose node:sqlite has no sessions (before 22.13).
const sqlite = await import("node:sqlite").catch(() => undefined);
const sessions = typeof sqlite?.DatabaseSync.prototype.createSession === "function";
const { DatabaseSync, constants } = (sqlite ?? {}) as typeof import("node:sqlite");

const MANIFEST_URL = "https://example.org/manifest.json";
const V1 = "20261101T000000Z-aaaaaaa";
const V2 = "20261101T010000Z-bbbbbbb";
const V3 = "20261101T020000Z-ccccccc";

const LAYOUT = `
  CREATE TABLE release (id INTEGER PRIMARY KEY, data_version TEXT NOT NULL, layout_version INTEGER NOT NULL);
  CREATE TABLE places (id TEXT PRIMARY KEY, name TEXT, kind TEXT NOT NULL, record TEXT NOT NULL);
`;

function releaseDatabase(dataVersion: string, places: [string, string | null, string][]): Database {
  const db = new DatabaseSync(":memory:");
  db.exec(LAYOUT);
  db.prepare("INSERT INTO release VALUES (1, ?, 1)").run(dataVersion);
  const insert = db.prepare("INSERT INTO places VALUES (?, ?, ?, '{}')");
  for (const place of places) insert.run(...place);
  return db;
}

/** The changeset that turns `from` into `to`, made the way the release build does: a session diff of every table. */
function changeset(from: Database, to: Database): Uint8Array {
  const work = new DatabaseSync(":memory:");
  work.exec(LAYOUT);
  for (const table of ["release", "places"]) {
    for (const row of from.prepare(`SELECT * FROM ${table}`).all()) {
      const values = Object.values(row);
      work.prepare(`INSERT INTO ${table} VALUES (${values.map(() => "?").join(", ")})`).run(...(values as never[]));
    }
  }
  const session = work.createSession();
  work.exec("DELETE FROM release; DELETE FROM places;");
  for (const table of ["release", "places"]) {
    for (const row of to.prepare(`SELECT * FROM ${table}`).all()) {
      const values = Object.values(row);
      work.prepare(`INSERT INTO ${table} VALUES (${values.map(() => "?").join(", ")})`).run(...(values as never[]));
    }
  }
  return session.changeset();
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * The adapter an app writes, over node:sqlite: the whole chain in one
 * exclusive transaction, aborting on any conflict, as the data repository's
 * docs/connecting/sqlite-and-changesets.md says.
 */
function adapterFor(db: Database): ReleaseDatabaseAdapter {
  return {
    currentDataVersion: async () => (db.prepare("SELECT data_version FROM release").get()?.data_version as string | undefined) ?? null,
    currentLayoutVersion: async () => (db.prepare("SELECT layout_version FROM release").get()?.layout_version as number | undefined) ?? null,
    applyChangesets: async (chain) => {
      db.exec("BEGIN EXCLUSIVE");
      try {
        for (const bytes of chain) {
          const applied = db.applyChangeset(bytes, { onConflict: () => constants.SQLITE_CHANGESET_ABORT });
          if (!applied) throw new Error("a changeset conflicts with the database");
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    replaceDatabase: async () => {
      throw new Error("not used here");
    },
  };
}

async function serve(changesets: { from: string; to: string; bytes: Uint8Array }[], latest: string, layout = 1) {
  const files = new Map<string, Uint8Array>();
  const entries = await Promise.all(
    changesets.map(async (c, i) => {
      const gz = await gzip(c.bytes);
      const url = `https://example.org/changeset-${i}.bin.gz`;
      files.set(url, gz);
      return { file: `changeset-${i}.bin.gz`, url, sha256: sha256HexBytes(gz), bytes: gz.length, from: c.from, to: c.to, day: false };
    }),
  );
  const manifest = {
    format_version: 12,
    data_version: latest,
    layout_version: layout,
    database: { file: "ocdb.sqlite.gz", url: "https://example.org/ocdb.sqlite.gz", sha256: "0".repeat(64), bytes: 1_000_000 },
    changesets: entries,
  };
  const fetch: ReleaseFetchLike = async (url) => {
    const body = url === MANIFEST_URL ? new TextEncoder().encode(JSON.stringify(manifest)) : files.get(url);
    if (!body) return { status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
    return { status: 200, json: async () => JSON.parse(new TextDecoder().decode(body)), arrayBuffer: async () => body.slice().buffer };
  };
  return fetch;
}

describe.skipIf(!sessions)("createReleaseUpdater with node:sqlite", () => {
  const r1 = sessions && releaseDatabase(V1, [["ocdb_a", "River Bend", "camp_site"], ["ocdb_b", "Old Rest Stop", "rest_area"]]);
  const r2 = sessions && releaseDatabase(V2, [["ocdb_a", "River Bend Reserve", "camp_site"], ["ocdb_b", "Old Rest Stop", "rest_area"], ["ocdb_c", null, "toilets"]]);
  const r3 = sessions && releaseDatabase(V3, [["ocdb_a", "River Bend Reserve", "camp_site"], ["ocdb_c", "Main Street Toilets", "toilets"]]);

  it("applies real changesets and leaves the traveller's own table alone", async () => {
    const fetch = await serve([{ from: V1, to: V2, bytes: changeset(r1 as Database, r2 as Database) }, { from: V2, to: V3, bytes: changeset(r2 as Database, r3 as Database) }], V3);
    const phone = releaseDatabase(V1, [["ocdb_a", "River Bend", "camp_site"], ["ocdb_b", "Old Rest Stop", "rest_area"]]);
    phone.exec("CREATE TABLE own_places (id TEXT PRIMARY KEY, name TEXT); INSERT INTO own_places VALUES ('new_1', 'My Spot');");

    const result = await createReleaseUpdater({ adapter: adapterFor(phone), readableLayouts: [1], readableFormats: [12], fetch, manifestUrl: MANIFEST_URL }).update();

    expect(result).toEqual({ status: "updated", dataVersion: V3 });
    expect(phone.prepare("SELECT id, name, kind FROM places ORDER BY id").all().map((row) => ({ ...row }))).toEqual(
      (r3 as Database).prepare("SELECT id, name, kind FROM places ORDER BY id").all().map((row) => ({ ...row })),
    );
    expect({ ...phone.prepare("SELECT * FROM own_places").get() }).toEqual({ id: "new_1", name: "My Spot" });
  });

  it("leaves the database as it was when a changeset conflicts", async () => {
    const fetch = await serve([{ from: V1, to: V2, bytes: changeset(r1 as Database, r2 as Database) }], V2);
    // Someone wrote to a release table, which a changeset expects untouched.
    const phone = releaseDatabase(V1, [["ocdb_a", "Edited on the phone", "camp_site"], ["ocdb_b", "Old Rest Stop", "rest_area"]]);

    const result = await createReleaseUpdater({ adapter: adapterFor(phone), readableLayouts: [1], readableFormats: [12], fetch, manifestUrl: MANIFEST_URL }).update();

    // The apply rolls back, and the updater asks for the whole database, which this test does not serve.
    expect(result).toEqual({ status: "failed", dataVersion: V1, reason: "network", cause: { name: "HttpStatus", message: "https://example.org/ocdb.sqlite.gz answered 404" }, applyError: { name: "Error", message: "a changeset conflicts with the database" } });
    expect(phone.prepare("SELECT id, name FROM places ORDER BY id").all().map((row) => ({ ...row }))).toEqual([
      { id: "ocdb_a", name: "Edited on the phone" },
      { id: "ocdb_b", name: "Old Rest Stop" },
    ]);
  });

  it("leaves the database on the release it started from when a later changeset in the chain conflicts", async () => {
    const fetch = await serve([{ from: V1, to: V2, bytes: changeset(r1 as Database, r2 as Database) }, { from: V2, to: V3, bytes: changeset(r2 as Database, r3 as Database) }], V3);
    // The first changeset leaves ocdb_b alone and applies. The second deletes it, which conflicts with the edit.
    const phone = releaseDatabase(V1, [["ocdb_a", "River Bend", "camp_site"], ["ocdb_b", "Edited on the phone", "rest_area"]]);

    const result = await createReleaseUpdater({ adapter: adapterFor(phone), readableLayouts: [1], readableFormats: [12], fetch, manifestUrl: MANIFEST_URL }).update();

    // The apply rolls back, and the updater asks for the whole database, which this test does not serve.
    expect(result).toEqual({ status: "failed", dataVersion: V1, reason: "network", cause: { name: "HttpStatus", message: "https://example.org/ocdb.sqlite.gz answered 404" }, applyError: { name: "Error", message: "a changeset conflicts with the database" } });
    expect(phone.prepare("SELECT id, name FROM places ORDER BY id").all().map((row) => ({ ...row }))).toEqual([
      { id: "ocdb_a", name: "River Bend" },
      { id: "ocdb_b", name: "Edited on the phone" },
    ]);
  });
});

// Layout 4: an FTS5 table whose own tables changesets carry as ordinary rows.
const fts5 = (() => {
  if (!sessions) return false;
  try {
    new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(x)");
    return true;
  } catch {
    return false;
  }
})();

const SEARCH_LAYOUT = `
  CREATE TABLE release (id INTEGER PRIMARY KEY, data_version TEXT NOT NULL, layout_version INTEGER NOT NULL);
  CREATE TABLE places (id TEXT PRIMARY KEY, name TEXT);
  CREATE VIRTUAL TABLE places_search USING fts5(id UNINDEXED, name, tokenize = 'unicode61 remove_diacritics 2');
`;
const SEARCH_TABLES = ["release", "places", "places_search_data", "places_search_idx", "places_search_content", "places_search_docsize", "places_search_config"];

/** A connection with defensive mode off, which node:sqlite turns on by default from Node 24.14 and 25.5. */
function open(path: string): Database {
  const db = new DatabaseSync(path);
  (db as Database & { enableDefensive?: (on: boolean) => void }).enableDefensive?.(false);
  return db;
}

function searchRelease(path: string, dataVersion: string, places: [string, string][]): void {
  const db = open(path);
  db.exec(SEARCH_LAYOUT);
  db.prepare("INSERT INTO release VALUES (1, ?, 4)").run(dataVersion);
  for (const [id, name] of places) {
    db.prepare("INSERT INTO places VALUES (?, ?)").run(id, name);
    db.prepare("INSERT INTO places_search (id, name) VALUES (?, ?)").run(id, name);
  }
  db.close();
}

/** The changeset from one search release to the next, the FTS5 tables carried row by row as the release build does. */
function searchChangeset(fromPath: string, toPath: string, workPath: string): Uint8Array {
  copyFileSync(fromPath, workPath);
  const work = open(workPath);
  work.prepare("ATTACH DATABASE ? AS next").run(toPath);
  const session = work.createSession();
  for (const table of SEARCH_TABLES) work.exec(`DELETE FROM main.${table}; INSERT INTO main.${table} SELECT * FROM next.${table};`);
  const bytes = session.changeset();
  work.close();
  return bytes;
}

/** The adapter the guide describes: each apply on a connection of its own, closed after it. */
function searchAdapter(path: string, defensive: boolean): ReleaseDatabaseAdapter {
  const read = (sql: string) => {
    const db = open(path);
    try {
      return db.prepare(sql).get();
    } finally {
      db.close();
    }
  };
  return {
    currentDataVersion: async () => (read("SELECT data_version FROM release")?.data_version as string | undefined) ?? null,
    currentLayoutVersion: async () => (read("SELECT layout_version FROM release")?.layout_version as number | undefined) ?? null,
    applyChangesets: async (chain) => {
      const db = open(path);
      if (defensive) (db as Database & { enableDefensive: (on: boolean) => void }).enableDefensive(true);
      try {
        db.exec("BEGIN EXCLUSIVE");
        try {
          for (const bytes of chain) {
            if (!db.applyChangeset(bytes, { onConflict: () => constants.SQLITE_CHANGESET_ABORT })) throw new Error("a changeset conflicts with the database");
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      } finally {
        db.close();
      }
    },
    replaceDatabase: async () => {
      throw new Error("not used here");
    },
  };
}

describe.skipIf(!fts5)("createReleaseUpdater with node:sqlite: a full-text index (layout 4)", () => {
  const dir = fts5 ? mkdtempSync(join(tmpdir(), "ocdb-layout-4-")) : "";
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const r1 = join(dir, "r1.sqlite");
  const r2 = join(dir, "r2.sqlite");
  let bytes: Uint8Array = new Uint8Array();
  if (fts5) {
    searchRelease(r1, V1, [["ocdb_a", "River Bend"], ["ocdb_b", "Old Rest Stop"]]);
    searchRelease(r2, V2, [["ocdb_a", "Creek Camp"], ["ocdb_b", "Old Rest Stop"], ["ocdb_c", "Café du Lac"]]);
    bytes = searchChangeset(r1, r2, join(dir, "work.sqlite"));
  }
  const search = (db: Database, words: string) => db.prepare("SELECT id FROM places_search WHERE places_search MATCH ? ORDER BY id").all(words).map((row) => row.id);
  const updaterOver = async (adapter: ReleaseDatabaseAdapter) =>
    createReleaseUpdater({ adapter, readableLayouts: [4], readableFormats: [12], fetch: await serve([{ from: V1, to: V2, bytes }], V2, 4), manifestUrl: MANIFEST_URL });

  it("applies the index's own tables, and a reader that searched before sees the new answers", async () => {
    const phone = join(dir, "phone.sqlite");
    copyFileSync(r1, phone);
    const reader = open(phone);
    expect(search(reader, "river")).toEqual(["ocdb_a"]);

    expect(await (await updaterOver(searchAdapter(phone, false))).update()).toEqual({ status: "updated", dataVersion: V2 });

    expect(search(reader, "river")).toEqual([]);
    expect(search(reader, "creek")).toEqual(["ocdb_a"]);
    expect(search(reader, "cafe")).toEqual(["ocdb_c"]);
    reader.exec("INSERT INTO places_search (places_search) VALUES ('integrity-check')");
    reader.close();
  });

  it.skipIf(typeof (DatabaseSync?.prototype as { enableDefensive?: unknown } | undefined)?.enableDefensive !== "function")(
    "fails the apply in defensive mode, leaves the database as it was and asks for the whole database",
    async () => {
      const phone = join(dir, "defensive.sqlite");
      copyFileSync(r1, phone);

      const result = await (await updaterOver(searchAdapter(phone, true))).update();

      expect(result).toMatchObject({ status: "failed", dataVersion: V1, reason: "network", applyError: { name: "Error" } });
      const db = open(phone);
      expect(search(db, "river")).toEqual(["ocdb_a"]);
      db.close();
    },
  );
});

