import { generateKeyPairSync } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { createHandler, parseAppKeys, type Env, type RateLimiterLike } from "../src/index.js";
import type { VectorizeLike } from "../src/repeated.js";
import { fakeD1 } from "./fake-d1.js";
import { listableKv, type FakeKv } from "./fake-kv.js";

const NOW = Date.parse("2026-12-03T09:00:00Z");
const TEST_KEY = "ocdb-test-0000000000000000";
const REAL_KEY = "real-app-key-0123456789";
const PLACE = "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZA";
const DEVICE = "3b241101-e2bb-4255-8caf-4136c566a962";
const CONTRIBUTOR = "acct_3f9a8b7c6d5e4f30";
const PERSONAL_IP = "203.0.113.7";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

/** Every outside call the intake makes: GitHub, URLhaus, Turnstile, Google, a place's website. */
function fakeFetch() {
  const calls: string[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url.endsWith("/access_tokens")) {
      return new Response(JSON.stringify({ token: "ghs_x", expires_at: new Date(NOW + 3_600_000).toISOString() }), { status: 201 });
    }
    if (url.includes("/contents/")) return new Response("{}", { status: 201 });
    if (url.startsWith("https://urlhaus-api.abuse.ch/")) return new Response(JSON.stringify({ query_status: "no_results" }), { status: 200 });
    void init;
    return new Response("not found", { status: 404 });
  };
  return { fetch, calls };
}

/** Workers AI: an embedding or a Llama Guard verdict. `runs` counts its calls. */
function fakeAi() {
  const ai = {
    runs: 0,
    run: async (model: string) => {
      ai.runs += 1;
      if (model.includes("bge")) return { data: [Array.from({ length: 768 }, () => 0.01)] };
      return { response: { safe: true, categories: [] } };
    },
  };
  return ai;
}

/** A Vectorize index that records every call. */
function fakeVectorize(): VectorizeLike & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    query: async () => {
      calls.push("query");
      return { matches: [] };
    },
    upsert: async () => {
      calls.push("upsert");
      return undefined;
    },
    deleteByIds: async () => {
      calls.push("deleteByIds");
      return undefined;
    },
  };
}

/** A KV namespace that counts its writes. */
function countingKv(): FakeKv & { writes: number } {
  const kv = listableKv() as FakeKv & { writes: number };
  kv.writes = 0;
  const put = kv.put.bind(kv);
  const remove = kv.delete.bind(kv);
  kv.put = async (...args: Parameters<typeof put>) => {
    kv.writes += 1;
    return put(...args);
  };
  kv.delete = async (key: string) => {
    kv.writes += 1;
    return remove(key);
  };
  return kv;
}

/** The PER_IP binding: allows `allowed` calls per key. */
function perIp(allowed = 100): RateLimiterLike & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    limit: async ({ key }) => {
      keys.push(key);
      return { success: keys.filter((k) => k === key).length <= allowed };
    },
  };
}

const report = (body: Record<string, unknown>, place: string | null = PLACE) => ({
  type: "report",
  place,
  device: DEVICE,
  contributor: CONTRIBUTOR,
  app_version: "1.0.0",
  consent: true,
  report: body,
});

const newPlace = () => ({
  ...report({ kind: "new_place", place_kind: "free_camp", name: "Gravel pit", note: "Room for three vans" }, null),
  location: { lat: -36.12345, lon: 146.88765 },
});

const review = {
  type: "review",
  place: PLACE,
  device: DEVICE,
  contributor: CONTRIBUTOR,
  app_version: "1.0.0",
  consent: true,
  review: { stars: 4, text: "Lovely spot by the water", visited: "2026-11" },
};

describe("test mode", () => {
  let outside: ReturnType<typeof fakeFetch>;
  let handle: ReturnType<typeof createHandler>;
  let store: ReturnType<typeof fakeD1>;
  let rateKv: ReturnType<typeof countingKv>;
  let attestKv: ReturnType<typeof countingKv>;
  let photoState: ReturnType<typeof countingKv>;
  let ai: ReturnType<typeof fakeAi>;
  let vectorize: ReturnType<typeof fakeVectorize>;
  let limiter: ReturnType<typeof perIp>;
  let bucketPuts: number;
  let e: Env;

  function env(extra: Partial<Env> = {}): Env {
    return {
      APP_KEYS: JSON.stringify({
        [TEST_KEY]: { app: "example-test", daily_limit: 100, kinds: ["feedback"], test: true },
        [REAL_KEY]: { app: "example-app", daily_limit: 1000, ios: { app_id: "ABCDE12345.com.example.app" } },
      }),
      DEVICE_SALT: "pepper",
      GH_APP_ID: "1",
      GH_APP_PRIVATE_KEY: privateKey,
      GH_INSTALLATION_ID: "2",
      INBOX_REPO: "opencampingdb/inbox",
      RATE_LIMIT: rateKv,
      ATTEST: attestKv,
      RECENT_LIST: store,
      PLACES_TOKEN: "places-token",
      URLHAUS_KEY: "urlhaus-key",
      AI: ai,
      VECTORIZE: vectorize,
      PHOTO_STATE: photoState,
      PHOTOS_PENDING: {
        put: async () => {
          bucketPuts += 1;
          return undefined;
        },
        delete: async () => undefined,
      },
      PHOTO_PASS_SECRET: "pass-secret",
      PHOTO_OPERATOR_TOKEN: "operator-token",
      PER_IP: limiter,
      ...extra,
    };
  }

  beforeEach(() => {
    outside = fakeFetch();
    store = fakeD1();
    rateKv = countingKv();
    attestKv = countingKv();
    photoState = countingKv();
    ai = fakeAi();
    vectorize = fakeVectorize();
    limiter = perIp();
    bucketPuts = 0;
    e = env();
    handle = createHandler({ fetch: outside.fetch, now: () => NOW, randomBytes: () => crypto.getRandomValues(new Uint8Array(16)), contactCheckMs: 200 });
    // A released place with toilets and a website, and no pets.
    store.db
      .prepare("INSERT INTO place_index (id, cell_lon, cell_lat, facts, fact_sources, fact_dates) VALUES (?, ?, ?, ?, ?, '{}')")
      .run(PLACE, 146, -37, JSON.stringify({ toilets: false, website: "https://lake.example.org" }), JSON.stringify({ website: "owner" }));
  });

  const post = (path: string, body: unknown, key: string, headers: Record<string, string> = {}) =>
    new Request(`https://intake.example${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-app-key": key, "cf-connecting-ip": PERSONAL_IP, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  /** What a request did to every store and outside service. */
  function sideEffects() {
    return {
      d1: [...store.statements],
      kvWrites: rateKv.writes + attestKv.writes + photoState.writes,
      outside: [...outside.calls],
      ai: ai.runs,
      vectorize: [...vectorize.calls],
      bucketPuts,
      rows: rowCounts(),
    };
  }

  /** Rows in each table of the D1 database. */
  function rowCounts(): Record<string, unknown> {
    const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[];
    return Object.fromEntries(tables.map(({ name }) => [name, (store.db.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as { n: number }).n]));
  }

  /** Expects nothing to have been written or called outside since `before`. Reads of D1 are fine. */
  function expectNoWrites(before: ReturnType<typeof sideEffects>) {
    const after = sideEffects();
    const statements = after.d1.slice(before.d1.length);
    for (const sql of statements) {
      expect(sql).toMatch(/^\s*(select|with)\b/i);
      expect(sql).not.toMatch(/\b(insert|update|delete|returning)\b/i);
    }
    expect(after.kvWrites).toBe(before.kvWrites);
    expect(after.outside).toEqual(before.outside);
    expect(after.ai).toBe(before.ai);
    expect(after.vectorize).toEqual(before.vectorize);
    expect(after.bucketPuts).toBe(before.bucketPuts);
    // Nothing queued for the inbox, nothing on the recent list, no progress row or counter: every table as it was.
    expect(after.rows).toEqual(before.rows);
  }

  /** The same request with the real key, on a fresh store with the same place, for comparison. */
  async function asRealKey(path: string, body: unknown) {
    const other = fakeD1();
    other.db
      .prepare("INSERT INTO place_index (id, cell_lon, cell_lat, facts, fact_sources, fact_dates) VALUES (?, ?, ?, ?, ?, '{}')")
      .run(PLACE, 146, -37, JSON.stringify({ toilets: false, website: "https://lake.example.org" }), JSON.stringify({ website: "owner" }));
    const res = await handle(post(path, body, REAL_KEY), env({ RECENT_LIST: other }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, store: other };
  }

  describe("POST /v1/feedback", () => {
    it("answers a live clear as the real key does, with test: true, and writes nothing", async () => {
      const body = report({ kind: "clear", fact: "pets" });
      const before = sideEffects();
      const res = await handle(post("/v1/feedback", body, TEST_KEY), e);
      expect(res.status).toBe(202);
      const answer = (await res.json()) as Record<string, unknown>;
      expect(answer).toEqual({ id: expect.stringMatching(/^fb_[0-9A-Z]{26}$/), state: "live", test: true });
      expectNoWrites(before);
      const real = await asRealKey("/v1/feedback", body);
      expect(real.status).toBe(202);
      expect(real.body).toEqual({ id: expect.any(String), state: "live" });
    });

    it("answers a held fact report with its reason, and makes no URLhaus lookup where the real key would", async () => {
      const body = report({ kind: "fact", fact: "website", value: "https://new.example.org" });
      const before = sideEffects();
      const res = await handle(post("/v1/feedback", body, TEST_KEY), e);
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ id: expect.any(String), state: "held", held_reason: "not_attested", test: true });
      expectNoWrites(before);
      const real = await asRealKey("/v1/feedback", body);
      expect(real.body).toMatchObject({ state: "held", held_reason: "not_attested" });
      expect(outside.calls.some((u) => u.startsWith("https://urlhaus-api.abuse.ch/"))).toBe(true);
    });

    it("answers a held new place and a fact report on an unknown place, writing nothing", async () => {
      const before = sideEffects();
      const placeRes = await handle(post("/v1/feedback", newPlace(), TEST_KEY), e);
      expect(placeRes.status).toBe(202);
      expect(await placeRes.json()).toEqual({ id: expect.any(String), state: "held", held_reason: "not_attested", test: true });
      const unknown = await handle(post("/v1/feedback", report({ kind: "fact", fact: "toilets", value: true }, "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZB"), TEST_KEY), e);
      expect(await unknown.json()).toMatchObject({ state: "held", held_reason: "unknown_place", test: true });
      expectNoWrites(before);
      expect((await asRealKey("/v1/feedback", newPlace())).body).toMatchObject({ state: "held", held_reason: "not_attested" });
    });

    it("answers a review as accepted without asking Llama Guard or the repeated text check", async () => {
      const before = sideEffects();
      const res = await handle(post("/v1/feedback", review, TEST_KEY), e);
      expect(res.status).toBe(202);
      expect(await res.json()).toEqual({ id: expect.any(String), test: true });
      expectNoWrites(before);
      const real = await asRealKey("/v1/feedback", review);
      expect(real.status).toBe(202);
      expect(Object.keys(real.body)).toEqual(["id"]);
      expect(ai.runs).toBeGreaterThan(0);
    });

    it("refuses an invalid report as the real key does, with test: true", async () => {
      const body = report({ kind: "fact", fact: "toilets", value: "maybe" });
      const before = sideEffects();
      const res = await handle(post("/v1/feedback", body, TEST_KEY), e);
      expect(res.status).toBe(400);
      const answer = (await res.json()) as Record<string, unknown>;
      expect(answer).toMatchObject({ error: "invalid", test: true });
      expectNoWrites(before);
      const real = await asRealKey("/v1/feedback", body);
      expect(real.status).toBe(400);
      expect({ ...answer, test: undefined }).toEqual({ ...real.body, test: undefined });
    });

    it("applies the body limits and the JSON check", async () => {
      const before = sideEffects();
      const big = await handle(post("/v1/feedback", report({ kind: "fact", fact: "toilets", value: true, note: "x".repeat(20_000) }), TEST_KEY), e);
      expect(big.status).toBe(413);
      expect(await big.json()).toEqual({ error: "too_large", test: true });
      const notJson = await handle(post("/v1/feedback", "{not json", TEST_KEY), e);
      expect(notJson.status).toBe(400);
      expect(await notJson.json()).toMatchObject({ error: "invalid", test: true });
      expectNoWrites(before);
    });

    it("keeps no idempotency answer: the same key sent twice is decided twice", async () => {
      const body = report({ kind: "clear", fact: "pets" });
      const headers = { "idempotency-key": "same-key-0123456789" };
      const before = sideEffects();
      const first = (await (await handle(post("/v1/feedback", body, TEST_KEY, headers), e)).json()) as { id: string };
      const second = (await (await handle(post("/v1/feedback", body, TEST_KEY, headers), e)).json()) as { id: string };
      expect(first.id).not.toBe(second.id);
      const bad = await handle(post("/v1/feedback", body, TEST_KEY, { "idempotency-key": "short" }), e);
      expect(bad.status).toBe(400);
      expectNoWrites(before);
    });

    it("ignores attestation headers: nothing is verified and Google is never asked", async () => {
      const before = sideEffects();
      const res = await handle(
        post("/v1/feedback", report({ kind: "fact", fact: "toilets", value: true }), TEST_KEY, {
          "x-attest-platform": "ios",
          "x-attest-key-id": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
          "x-attest-assertion": "bm90IGFuIGFzc2VydGlvbg==",
        }),
        e,
      );
      expect(res.status).toBe(202);
      expect(await res.json()).toMatchObject({ state: "held", held_reason: "not_attested", test: true });
      expectNoWrites(before);
    });

    it("refuses photo reports, votes, removals and hero choices with test_key_not_allowed", async () => {
      const before = sideEffects();
      const photoReport = {
        type: "photo_report",
        place: PLACE,
        device: DEVICE,
        contributor: CONTRIBUTOR,
        app_version: "1.0.0",
        consent: true,
        photo_report: { photo: "pho_01JBXK3M8Q4R5S6T7V8W9X0YZA", reason: "illegal" },
      };
      const res = await handle(post("/v1/feedback", photoReport, TEST_KEY), e);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "test_key_not_allowed", test: true });
      expectNoWrites(before);
    });

    it("refuses an owner claim with test_key_not_allowed", async () => {
      const before = sideEffects();
      const claim = {
        type: "owner_claim",
        place: PLACE,
        device: DEVICE,
        app_version: "1.0.0",
        terms_accepted: true,
        owner: { name: "Jo Bloggs", email: "jo@example.com" },
        claim: { proof_url: "https://riverbend.example/about" },
      };
      const res = await handle(post("/v1/feedback", claim, TEST_KEY), e);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "test_key_not_allowed", test: true });
      expectNoWrites(before);
    });

    it("never counts against the daily limits", async () => {
      limiter = perIp(1000);
      e = env();
      const before = sideEffects();
      // The test entry's daily_limit is 100: more than that are still answered.
      for (let i = 0; i < 105; i++) {
        const res = await handle(post("/v1/feedback", report({ kind: "clear", fact: "pets" }), TEST_KEY), e);
        expect(res.status).toBe(202);
      }
      expectNoWrites(before);
    });
  });

  describe("POST /v1/feedback/batch", () => {
    it("answers each item as the real key does, with test: true on each and on the batch, and writes nothing", async () => {
      const items = [report({ kind: "clear", fact: "pets" }), report({ kind: "fact", fact: "toilets", value: true }), report({ kind: "fact", fact: "toilets", value: "maybe" }), review];
      const before = sideEffects();
      const res = await handle(post("/v1/feedback/batch", { items, keys: ["k-0123456789abcdef0", "k-0123456789abcdef1", "k-0123456789abcdef2", "k-0123456789abcdef3"] }, TEST_KEY), e);
      expect(res.status).toBe(200);
      const answer = (await res.json()) as { items: Record<string, unknown>[]; test: boolean };
      expect(answer.test).toBe(true);
      expect(answer.items).toEqual([
        { status: 202, id: expect.any(String), state: "live", test: true },
        { status: 202, id: expect.any(String), state: "held", held_reason: "not_attested", test: true },
        { status: 400, error: "invalid", details: expect.any(Array), test: true },
        { status: 202, id: expect.any(String), test: true },
      ]);
      expectNoWrites(before);
      const real = await asRealKey("/v1/feedback/batch", { items });
      expect(real.status).toBe(200);
      const realItems = (real.body as { items: Record<string, unknown>[] }).items;
      expect(realItems.map((i) => [i.status, i.state, i.held_reason, i.error])).toEqual(answer.items.map((i) => [i.status, i.state, i.held_reason, i.error]));
    });

    it("refuses a batch that is not a batch, as the real key does", async () => {
      const before = sideEffects();
      const res = await handle(post("/v1/feedback/batch", { items: [] }, TEST_KEY), e);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: "invalid", test: true });
      expectNoWrites(before);
    });
  });

  describe("other routes", () => {
    it.each(["/v1/photos", "/v1/photos/pass", "/v1/photos/erase", "/v1/owner/check", "/v1/attest/challenge", "/v1/attest/register"])("refuses %s with 403 test_key_not_allowed", async (path) => {
      const before = sideEffects();
      const res = await handle(post(path, {}, TEST_KEY, { authorization: "Bearer operator-token" }), e);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ error: "test_key_not_allowed", test: true });
      expectNoWrites(before);
      expect(limiter.keys).toEqual([]);
    });
  });

  describe("rate limiting", () => {
    it("limits a test key per client network with PER_IP, never by the address itself", async () => {
      limiter = perIp(2);
      e = env();
      const send = (ip: string) => handle(post("/v1/feedback", report({ kind: "clear", fact: "pets" }), TEST_KEY, { "cf-connecting-ip": ip }), e);
      expect((await send("203.0.113.7")).status).toBe(202);
      expect((await send("203.0.113.99")).status).toBe(202);
      const before = sideEffects();
      const over = await send("203.0.113.8");
      expect(over.status).toBe(429);
      expect(over.headers.get("retry-after")).toBe("60");
      expect(await over.json()).toEqual({ error: "rate_limited", test: true });
      expectNoWrites(before);
      expect((await send("198.51.100.1")).status).toBe(202);
      expect(limiter.keys.some((k) => k.includes("203.0.113"))).toBe(false);
      // A batch counts against the same allowance.
      const batch = await handle(post("/v1/feedback/batch", { items: [report({ kind: "clear", fact: "pets" })] }, TEST_KEY), e);
      expect(batch.status).toBe(429);
    });

    it("takes one PER_IP token for each item of a batch", async () => {
      limiter = perIp(5);
      e = env();
      const item = report({ kind: "clear", fact: "pets" });
      const five = await handle(post("/v1/feedback/batch", { items: [item, item, item, item, item] }, TEST_KEY), e);
      expect(five.status).toBe(200);
      expect(limiter.keys).toHaveLength(5);
      const before = sideEffects();
      const over = await handle(post("/v1/feedback/batch", { items: [item] }, TEST_KEY), e);
      expect(over.status).toBe(429);
      expectNoWrites(before);
      // A batch larger than what is left is refused whole.
      limiter = perIp(3);
      e = env();
      const big = await handle(post("/v1/feedback/batch", { items: [item, item, item, item] }, TEST_KEY), e);
      expect(big.status).toBe(429);
      expect(await big.json()).toEqual({ error: "rate_limited", test: true });
    });

    it.each([1, 50])("takes exactly %i tokens for a batch of %i items", async (count) => {
      limiter = perIp(count);
      e = env();
      const item = report({ kind: "clear", fact: "pets" });
      const before = sideEffects();
      const res = await handle(post("/v1/feedback/batch", { items: Array.from({ length: count }, () => item) }, TEST_KEY), e);
      expect(res.status).toBe(200);
      const answer = (await res.json()) as { items: { test?: boolean }[] };
      expect(answer.items).toHaveLength(count);
      expect(answer.items.every((i) => i.test === true)).toBe(true);
      expect(limiter.keys).toHaveLength(count);
      expectNoWrites(before);
    });

    it("leaves a real key's batch untouched by PER_IP", async () => {
      limiter = perIp(0);
      const item = report({ kind: "clear", fact: "pets" });
      const res = await handle(post("/v1/feedback/batch", { items: [item, item, item] }, REAL_KEY), env());
      expect(res.status).toBe(200);
      expect(limiter.keys).toEqual([]);
    });

    it("answers 503 without the PER_IP binding, so a test key is never unlimited", async () => {
      const { PER_IP: _limiter, ...without } = env();
      const before = sideEffects();
      for (const path of ["/v1/feedback", "/v1/feedback/batch"]) {
        const res = await handle(post(path, report({ kind: "clear", fact: "pets" }), TEST_KEY), without);
        expect(res.status).toBe(503);
        expect(res.headers.get("retry-after")).toBe("60");
        expect(await res.json()).toEqual({ error: "unavailable", test: true });
      }
      expectNoWrites(before);
    });

    it("leaves a real key unlimited by PER_IP on feedback", async () => {
      limiter = perIp(0);
      const res = await handle(post("/v1/feedback", report({ kind: "clear", fact: "pets" }), REAL_KEY), env());
      expect(res.status).toBe(202);
      expect(limiter.keys).toEqual([]);
    });
  });

  describe("app keys", () => {
    const entry = (extra: Record<string, unknown>) => parseAppKeys(JSON.stringify({ [TEST_KEY]: { app: "example-test", daily_limit: 100, ...extra } })).get(TEST_KEY);

    it("takes a test entry with kinds feedback", () => {
      expect(entry({ kinds: ["feedback"], test: true })).toEqual({ app: "example-test", daily_limit: 100, kinds: ["feedback"], test: true });
      expect(entry({ kinds: ["feedback"], test: false })).toEqual({ app: "example-test", daily_limit: 100, kinds: ["feedback"] });
    });

    it("ignores a test entry that shares a real app's name, so it cannot read that app's contributors", () => {
      const keys = parseAppKeys(
        JSON.stringify({
          [TEST_KEY]: { app: "real-app", daily_limit: 1, kinds: ["feedback"], test: true },
          "real-key-0123456789abcdef": { app: "real-app", daily_limit: 100 },
        }),
      );
      expect(keys.get(TEST_KEY)).toBeUndefined();
      expect(keys.get("real-key-0123456789abcdef")?.app).toBe("real-app");
    });

    it("skips an entry that is not an object and keeps the rest", () => {
      const keys = parseAppKeys(JSON.stringify({ broken: null, [TEST_KEY]: { app: "example-test", daily_limit: 1, kinds: ["feedback"], test: true } }));
      expect(keys.get(TEST_KEY)?.test).toBe(true);
      expect(keys.size).toBe(1);
    });

    it("ignores a test entry sharing the name of a real entry that did not parse", () => {
      const keys = parseAppKeys(
        JSON.stringify({
          [TEST_KEY]: { app: "real-app", daily_limit: 1, kinds: ["feedback"], test: true },
          "real-key-0123456789abcdef": { app: "real-app", daily_limit: "lots" },
        }),
      );
      expect(keys.size).toBe(0);
    });

    it.each([
      ["without kinds", { test: true }],
      ["with owner kinds", { test: true, kinds: ["feedback", "owner"] }],
      ["with owner_check", { test: true, kinds: ["feedback"], owner_check: true }],
      ["with attestation", { test: true, kinds: ["feedback"], requires_attestation: true, ios: { app_id: "ABCDE12345.com.example.app" } }],
      ["with ios", { test: true, kinds: ["feedback"], ios: { app_id: "ABCDE12345.com.example.app" } }],
      ["with android", { test: true, kinds: ["feedback"], android: { package: "com.example.app" } }],
      ["with a human check", { test: true, kinds: ["feedback"], requires_human_check: true, human_check: { secret: "s", hostnames: ["a.example"] } }],
      ["with photo passes", { test: true, kinds: ["feedback"], photo_pass_unattested: true }],
      ["with a test that is not a boolean", { test: "yes", kinds: ["feedback"] }],
    ])("ignores a test entry %s", (_name, extra) => {
      expect(entry(extra)).toBeUndefined();
    });
  });
});
