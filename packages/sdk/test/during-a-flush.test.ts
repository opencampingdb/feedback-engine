// What a client does while a flush is under way, and what the app's own hooks may do.
import { describe, expect, it } from "vitest";
import { createFeedbackClient, createPhotoClient, type Answer, type FeedbackClientOptions, type FetchLike, type PhotoSettled, type StorageAdapter } from "../src/index.js";

const PLACE = "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZA";
const CONTRIBUTOR = "contributor_0123456789";
const QUEUE = "ocdb.feedback.queue";
const closed = (ref: string) => ({ place: PLACE, report: { kind: "closed" as const }, consent: true as const, ref });
const reply = (status: number, body: unknown) => ({ status, json: async () => body, headers: { get: () => null } });
const accepted = (n: number) => reply(202, { id: `fb_01JBXK3M8Q4R5S6T7V8W9X0Y${String(n).padStart(2, "0")}` });
const refusedProof = () => reply(401, { error: "attestation_invalid" });
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
/** Rejects when `work` has not ended within a second, as when two calls wait for each other. */
const ends = <T>(work: Promise<T>) => Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("never ended")), 1000))]);

function setup(fetch: FetchLike, extra: Partial<FeedbackClientOptions> = {}) {
  const data = new Map<string, string>();
  const fails = { value: false };
  const storage: StorageAdapter = {
    getItem: async (k) => data.get(k) ?? null,
    setItem: async (k, v) => {
      if (fails.value && k === QUEUE) throw new Error("disk full");
      data.set(k, v);
    },
    removeItem: async (k) => void data.delete(k),
  };
  const answers: Answer[] = [];
  const options: FeedbackClientOptions = {
    endpoint: "https://intake.example",
    appKey: "key",
    appVersion: "1.0.0",
    storage,
    fetch,
    now: () => Date.UTC(2026, 10, 12),
    random: () => 0.5,
    onAnswered: (a) => void answers.push(a),
    ...extra,
  };
  const stored = () => (JSON.parse(data.get(QUEUE) ?? "[]") as { ref: string }[]).map((item) => item.ref);
  return { c: createFeedbackClient(options), answers, fails, stored, options };
}

/** An intake whose first request waits until `release` is called. */
function slowIntake() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const bodies: unknown[] = [];
  const fetch: FetchLike = async (_url, init) => {
    const n = bodies.push(JSON.parse(init.body));
    if (n === 1) await held;
    return accepted(n);
  };
  return { fetch, bodies, release: () => release() };
}

describe("a call made while a flush waits for the intake", () => {
  it("saves a new item at once, and sends it after", async () => {
    const intake = slowIntake();
    const { c, stored, answers } = setup(intake.fetch);
    const first = c.report(closed("a"));
    await settle();
    expect(await ends(c.report(closed("b"), { wait: false }))).toEqual({ status: "queued" });
    expect(stored()).toEqual(["a", "b"]);
    expect(await ends(c.pending())).toBe(2);
    intake.release();
    expect((await first).status).toBe("sent");
    await settle();
    expect(answers.map((a) => a.ref)).toEqual(["a", "b"]);
    expect(intake.bodies).toHaveLength(2);
    expect(stored()).toEqual([]);
  });

  it("saves a sent new place's id with it, so it is known after the app is closed mid-flush", async () => {
    let n = 0;
    const hang = new Promise<never>(() => undefined);
    const { c, options, stored } = setup(async () => (++n === 1 ? accepted(1) : hang), { maxBatchSize: 1 });
    await c.report({ place: null, location: { lat: -30, lon: 150 }, report: { kind: "new_place", name: "River Bend", place_kind: "campground" }, consent: true, ref: "np" }, { wait: false });
    void c.report({ ...closed("a"), place: { newPlace: "np" } });
    await settle();
    await c.report(closed("b"), { wait: false });
    expect(n).toBe(2);
    expect(stored()).toEqual(["a", "b"]);
    expect(await createFeedbackClient(options).newPlace("np")).toEqual({ status: "sent", place: "ocdb_01JBXK3M8Q4R5S6T7V8W9X0Y01" });
  });

  it("does not drop the item being sent to make room", async () => {
    const intake = slowIntake();
    const { c, answers } = setup(intake.fetch, { maxQueueLength: 1 });
    const first = c.report(closed("a"));
    await settle();
    await c.report(closed("b"), { wait: false });
    await c.report(closed("c"), { wait: false });
    intake.release();
    expect((await first).status).toBe("sent");
    await settle();
    expect(answers.map((a) => [a.ref, a.outcome.kind])).toEqual([["b", "dropped"], ["a", "sent"], ["c", "sent"]]);
  });

  it("keeps the flush's own answers when a save fails meanwhile", async () => {
    const intake = slowIntake();
    const { c, fails, answers, stored } = setup(intake.fetch);
    const first = c.report(closed("a"));
    await settle();
    fails.value = true;
    await expect(c.report(closed("b"), { wait: false })).rejects.toThrow("disk full");
    fails.value = false;
    intake.release();
    expect((await first).status).toBe("sent");
    expect(answers.map((a) => a.ref)).toEqual(["a"]);
    expect(stored()).toEqual([]);
    expect(intake.bodies).toHaveLength(1);
  });
});

describe("a failed save", () => {
  it("of the flush does not send or tell an item again in this session, whatever fails after it", async () => {
    let n = 0;
    const { c, answers, options } = setup(async () => accepted(++n));
    const remove = options.storage.removeItem;
    options.storage.removeItem = async (k) => {
      if (k === QUEUE) throw new Error("disk full");
      return remove(k);
    };
    expect((await c.report(closed("a"))).status).toBe("sent");
    await expect(c.report({ ...closed("b"), place: "nowhere" })).rejects.toThrow("not valid");
    options.storage.removeItem = remove;
    await c.flush();
    expect(answers.map((a) => a.ref)).toEqual(["a"]);
    expect(n).toBe(1);
  });

  it("of the flush after a report was saved answers queued, as the report is", async () => {
    const at: { fails?: { value: boolean } } = {};
    const { c, fails, stored } = setup(async () => {
      at.fails!.value = true;
      throw new TypeError("Network request failed");
    });
    at.fails = fails;
    expect(await c.report(closed("a"))).toEqual({ status: "queued" });
    expect(stored()).toEqual(["a"]);
  });

  it("does not tell of an item dropped to make room, which stays in the queue", async () => {
    const { c, fails, answers, stored } = setup(async () => { throw new TypeError("Network request failed"); }, { maxQueueLength: 1 });
    await c.report(closed("a"));
    fails.value = true;
    await expect(c.report(closed("b"))).rejects.toThrow("disk full");
    fails.value = false;
    await c.flush();
    expect(answers).toEqual([]);
    expect(stored()).toEqual(["a"]);
  });
});

describe("a waiting photo", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const photo = (key: string, newPlace: string) => ({ place: { newPlace }, key, contributor: CONTRIBUTOR, consent: true as const, full: jpeg, thumb: jpeg });

  it("stays when storage is full, and one settled before the fault is told once", async () => {
    const settled: PhotoSettled[] = [];
    let isSent = false;
    let isFull = true;
    const { options } = setup(async () => accepted(1));
    const set = options.storage.setItem;
    options.storage.setItem = async (k, v) => {
      if (isSent && isFull && k.endsWith(".device")) throw new Error("disk full");
      return set(k, v);
    };
    const photos = createPhotoClient({
      ...options,
      fetchPhoto: async () => reply(202, { id: "pho_01JBXK3M8Q4R5S6T7V8W9X0YZA" }),
      resolveNewPlace: async (ref) => (!isSent ? { status: "waiting" } : ref === "gone" ? { status: "dropped" } : { status: "sent", place: PLACE }),
      loadPhoto: async () => ({ full: jpeg, thumb: jpeg }),
      onPhotoSettled: (one) => void settled.push(one),
    });
    await photos.photo(photo("a", "gone"));
    await photos.photo(photo("b", "np"));
    isSent = true;
    await expect(photos.flush()).rejects.toThrow("disk full");
    expect(settled.map((one) => one.key)).toEqual(["a"]);
    expect((await photos.queuedRefs()).waitingPhotoKeys).toEqual(["b"]);
    isFull = false;
    await photos.flush();
    expect(settled.map((one) => [one.key, one.outcome.status])).toEqual([["a", "dropped"], ["b", "sent"]]);
  });
});

describe("hooks that call the client", () => {
  it("onAttestationRejected may send and flush", async () => {
    let refused = 0;
    let n = 0;
    const t = setup(async () => (++n === 1 ? refusedProof() : accepted(n)), {
      onAttestationRejected: async () => {
        refused += 1;
        await t.c.flush({ ignoreBackoff: true });
        await t.c.report(closed("again"));
      },
    });
    expect((await ends(t.c.report(closed("a")))).status).toBe("sent");
    expect(refused).toBe(1);
    expect(t.answers.map((a) => a.ref)).toEqual(["a", "again"]);
  });

  it("onAnswered may send and flush", async () => {
    let n = 0;
    const seen: (string | undefined)[] = [];
    const t = setup(async () => accepted(++n), {
      onAnswered: async ({ ref }) => {
        seen.push(ref);
        if (ref === "a") await t.c.report(closed("b"));
      },
    });
    await ends(t.c.report(closed("a")));
    expect(seen).toEqual(["a", "b"]);
  });

  it("the photo client's onPhotoSettled, onAttestationRejected and photoPass hooks may flush and ask again", async () => {
    let status: { status: "waiting" } | { status: "sent"; place: string } = { status: "waiting" };
    const settled: PhotoSettled[] = [];
    const refused: string[] = [];
    let uploads = 0;
    let passes = 0;
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const { options } = setup(async () => (++passes === 1 ? refusedProof() : reply(200, { pass: "p", expires: "2026-11-12T01:00:00Z" })));
    const photos = createPhotoClient({
      ...options,
      fetchPhoto: async () => (++uploads === 1 ? refusedProof() : reply(202, { id: "pho_01JBXK3M8Q4R5S6T7V8W9X0YZA" })),
      resolveNewPlace: async () => status,
      loadPhoto: async () => ({ full: jpeg, thumb: jpeg }),
      onPhotoSettled: async (photo) => {
        settled.push(photo);
        await photos.flush();
      },
      onAttestationRejected: async (error) => {
        refused.push(error);
        await photos.flush();
        await photos.photoPass();
      },
    });
    await photos.photo({ place: { newPlace: "np" }, key: "k", contributor: CONTRIBUTOR, consent: true, full: jpeg, thumb: jpeg });
    status = { status: "sent", place: PLACE };
    await ends(photos.flush());
    expect(refused).toEqual(["attestation_invalid", "attestation_invalid"]);
    expect(settled.map((photo) => photo.outcome.status)).toEqual(["sent"]);
    expect((await ends(photos.photoPass())).status).toBe("ok");
  });
});
