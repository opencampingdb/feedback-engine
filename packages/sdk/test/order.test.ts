import { describe, expect, it, vi } from "vitest";
import {
  createFeedbackClient,
  createPhotoClient,
  jpegMetadata,
  stripJpegMetadata,
  type Answer,
  type FeedbackClientOptions,
  type FetchLike,
  type NewPlaceStatus,
  type PhotoClient,
  type PhotoClientOptions,
  type PhotoFetchLike,
  type PhotoSettled,
  type StorageAdapter,
} from "../src/index.js";

// What must hold when things sent at different times meet on the way.

const PLACE = "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZA";
const ELSEWHERE = "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZB";
const PHOTO = "pho_01JBXK3M8Q4R5S6T7V8W9X0YZA";
const SOMEONE = "contributor_0123456789";
const ANOTHER = "another_0123456789";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);

function setup() {
  const values = new Map<string, string>();
  const clock = { now: 1_794_700_000_000 };
  const faults: { write?: string | undefined; read?: string | undefined } = {};
  const storage: StorageAdapter = {
    getItem: async (key) => {
      if (key === faults.read) throw new Error("the disk could not be read");
      return values.get(key) ?? null;
    },
    setItem: async (key, value) => {
      if (key === faults.write) throw new Error("the disk is full");
      values.set(key, value);
    },
    removeItem: async (key) => {
      if (key === faults.write) throw new Error("the disk is full");
      values.delete(key);
    },
  };

  // An intake that takes everything, or answers as told, and remembers what came in which order.
  const service = {
    arrived: [] as string[],
    mode: "takes" as "takes" | "offline" | { status: number; body: string },
    fails: undefined as string | undefined,
    tries: 0,
    held: undefined as { release: () => void; wait: Promise<void>; waiting: number } | undefined,
    hold() {
      let release = () => {};
      const wait = new Promise<void>((done) => (release = done));
      service.held = { release, wait, waiting: 0 };
    },
    release() {
      service.held?.release();
      service.held = undefined;
    },
  };
  const answer = (status: number, body: string) => ({ status, json: async () => JSON.parse(body) as unknown, headers: { get: () => null } });
  const take = (item: Record<string, any>) => {
    const value = item.review?.stars ?? item.report?.value ?? item.photo_vote?.vote;
    const name = [item.type, value].filter((part) => part !== undefined).join(" ");
    if (name === service.fails) {
      service.tries += 1;
      return { status: 500 };
    }
    service.arrived.push(name);
    return { status: 202, id: `fb_01JBXK3M8Q4R5S6T7V8W9X0Y${10 + service.arrived.length}` };
  };
  const fetch: FetchLike = async (_url, init) => {
    if (service.mode === "offline") throw new TypeError("offline");
    if (service.mode !== "takes") return answer(service.mode.status, service.mode.body);
    const body = JSON.parse(init.body) as Record<string, any>;
    if (body.items) return answer(200, JSON.stringify({ items: body.items.map(take) }));
    const one = take(body);
    return answer(one.status, JSON.stringify(one));
  };
  const fetchPhoto: PhotoFetchLike = async () => {
    if (service.mode === "offline") throw new TypeError("offline");
    if (service.mode !== "takes") return answer(service.mode.status, service.mode.body);
    if (service.held) {
      service.held.waiting += 1;
      await service.held.wait;
    }
    service.arrived.push("photo");
    return answer(202, JSON.stringify({ id: PHOTO }));
  };
  const options = { endpoint: "https://intake.example.org", appKey: "example-key", appVersion: "1.0.0", storage, fetch, now: () => clock.now };
  const feedback = (extra: Partial<FeedbackClientOptions> = {}) => createFeedbackClient({ ...options, ...extra });

  const settled: PhotoSettled[] = [];
  const place = { status: { status: "waiting" } as NewPlaceStatus };
  const photos = (extra: Partial<PhotoClientOptions> = {}) =>
    createPhotoClient({
      ...options,
      fetchPhoto,
      storagePrefix: "ocdb.photos",
      resolveNewPlace: async () => place.status,
      loadPhoto: async () => ({ full: jpeg, thumb: jpeg }),
      onPhotoSettled: (one) => void settled.push(one),
      ...extra,
    });
  return { values, clock, faults, service, feedback, photos, settled, place };
}

const review = (stars: 1 | 2 | 3 | 4, contributor = SOMEONE) => ({ place: PLACE, contributor, consent: true, review: { stars, text: "Shady", visited: "2026-10" } }) as const;
const showers = (value: boolean, place = PLACE) => ({ place, consent: true, report: { kind: "fact", fact: "showers", value } }) as const;
const waitingPhoto = (photos: PhotoClient, key: string, contributor = SOMEONE) =>
  photos.photo({ place: { newPlace: "new" }, key, contributor, consent: true, full: jpeg, thumb: jpeg });
const outcomes = (settled: PhotoSettled[]) => settled.map(({ outcome }) => (outcome.status === "dropped" ? outcome.reason : outcome.status));

describe("the order things are sent in", () => {
  it("does not send a review after the request to erase it", async () => {
    const { clock, service, feedback } = setup();
    const answers: Answer[] = [];
    const client = feedback({ onAnswered: (one) => void answers.push(one) });
    service.mode = "offline";
    await client.report({ place: null, location: { lat: -30, lon: 150 }, report: { kind: "new_place" }, consent: true, ref: "new" } as never);
    await client.review({ ...review(1), ref: "one" });
    await client.review({ ...review(2), place: { newPlace: "new" }, ref: "two" });
    await client.review(review(3, ANOTHER));
    await client.eraseReviews({ contributor: SOMEONE, consent: true });
    clock.now += 5000;
    // One written after the request stays.
    await client.review(review(4));
    service.mode = "takes";
    clock.now += DAY;
    await client.flush();
    await client.flush();
    expect(service.arrived).toEqual(["report", "review 3", "review_erasure", "review 4"]);
    expect(await client.pending()).toBe(0);
    expect(answers.filter((one) => one.outcome.kind === "dropped").map((one) => one.ref)).toEqual(["one", "two"]);
  });

  it("does not send a photo vote after the request to erase it", async () => {
    const { clock, service, photos } = setup();
    const client = photos();
    service.mode = "offline";
    await client.votePhoto({ place: PLACE, photo: PHOTO, vote: "helpful", contributor: SOMEONE, consent: true });
    service.mode = "takes";
    clock.now += 5000;
    await client.erasePhotos({ contributor: SOMEONE, consent: true });
    clock.now += DAY;
    await client.flush();
    expect(service.arrived).toEqual(["photo_erasure"]);
  });

  it("sends what was written after a request to erase in a later flush than the request", async () => {
    const { clock, service, feedback } = setup();
    const client = feedback();
    service.mode = "offline";
    await client.eraseReviews({ contributor: SOMEONE, consent: true });
    clock.now += HOUR;
    await client.review(review(4));
    // A correction to the same place waits with it, and others do not.
    await client.report(showers(true));
    await client.report(showers(false, ELSEWHERE));
    service.mode = "takes";
    service.fails = "review_erasure";
    clock.now += DAY;
    await client.flush();
    expect(service.arrived).toEqual(["report false"]);
    service.fails = undefined;
    clock.now += DAY;
    await client.flush();
    expect(service.arrived).toEqual(["report false", "review_erasure"]);
    await client.flush();
    expect(service.arrived).toEqual(["report false", "review_erasure", "review 4", "report true"]);
  });

  it("passes over a stored item that is not one", async () => {
    const { values, clock, service, feedback } = setup();
    service.mode = "offline";
    await feedback().report(showers(true));
    clock.now += DAY;
    const queue = JSON.parse(values.get("ocdb.feedback.queue")!) as unknown[];
    values.set("ocdb.feedback.queue", JSON.stringify([null, {}, { body: null }, ...queue]));
    service.mode = "takes";
    const client = feedback();
    expect(await client.pending()).toBe(1);
    await client.flush();
    expect(service.arrived).toEqual(["report true"]);
  });

  it("sends a correction after what it corrects", async () => {
    const { clock, service, feedback } = setup();
    const client = feedback({ random: () => 1 });
    service.mode = "offline";
    await client.report(showers(true));
    await client.report(showers(true, ELSEWHERE));
    clock.now += 5000;
    service.mode = "takes";
    await client.report(showers(false));
    // The other place's waits for its own time.
    expect(service.arrived).toEqual(["report true", "report false"]);
    expect(await client.pending()).toBe(1);
  });

  it("keeps one that always fails from holding up other places", async () => {
    const { clock, service, feedback } = setup();
    const client = feedback({ maxBatchSize: 1 });
    service.fails = "report true";
    await client.report(showers(true));
    await client.report(showers(false));
    for (const stars of [1, 2, 3] as const) await client.review({ ...review(stars), place: ELSEWHERE });
    for (let i = 0; i < 20; i++) {
      clock.now += 3 * HOUR;
      await client.flush();
    }
    expect(service.arrived).toEqual(["review 1", "review 2", "review 3"]);
    expect(await client.pending()).toBe(2);
    expect(service.tries).toBeLessThan(20);
  });

  it("holds a correction back with what the intake asked to wait", async () => {
    const { values, clock, service, feedback } = setup();
    service.mode = "offline";
    await feedback().report(showers(true));
    const [stored] = JSON.parse(values.get("ocdb.feedback.queue")!) as Record<string, unknown>[];
    values.set("ocdb.feedback.queue", JSON.stringify([{ ...stored, nextAttemptAt: clock.now + 60_000, intakeWaitUntil: clock.now + 60_000 }]));
    service.mode = "takes";
    const client = feedback();
    expect(await client.report(showers(false))).toEqual({ status: "queued" });
    await client.flush({ ignoreBackoff: true });
    expect(service.arrived).toEqual([]);
    clock.now += 61_000;
    await client.flush();
    expect(service.arrived).toEqual(["report true", "report false"]);
  });

  it("makes a stored device id that is not a UUID again", async () => {
    const { values, service, feedback } = setup();
    values.set("ocdb.feedback.device", "damaged");
    await feedback().report(showers(true));
    expect(service.arrived).toHaveLength(1);
    expect(values.get("ocdb.feedback.device")).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  });
});

describe("photos of a new place", () => {
  it("does not send one after the request to erase it", async () => {
    const { service, photos, settled, place } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    await waitingPhoto(client, "two", ANOTHER);
    await client.erasePhotos({ contributor: SOMEONE, consent: true });
    expect(settled).toEqual([{ key: "one", newPlace: "new", outcome: { status: "dropped", reason: "erased" } }]);
    expect((await client.queuedRefs()).waitingPhotoKeys).toEqual(["two"]);
    place.status = { status: "sent", place: PLACE };
    await client.flush();
    expect(service.arrived).toEqual(["photo_erasure", "photo"]);
  });

  it("saves a request to erase while a photo uploads, and sends it after", async () => {
    const { values, service, photos, settled, place } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    await waitingPhoto(client, "two");
    place.status = { status: "sent", place: PLACE };
    service.hold();
    const uploading = client.flush();
    await vi.waitFor(() => expect(service.held?.waiting).toBe(1));
    expect(await client.erasePhotos({ contributor: SOMEONE, consent: true })).toEqual({ status: "queued" });
    expect(values.get("ocdb.photos.queue")).toContain("photo_erasure");
    expect(outcomes(settled)).toEqual(["erased", "erased"]);
    // Neither does another flush send it before the photo.
    const flushing = client.flush();
    service.release();
    await Promise.all([uploading, flushing]);
    await client.flush();
    expect(service.arrived).toEqual(["photo", "photo_erasure"]);
    expect(settled).toHaveLength(2);
    expect((await client.queuedRefs()).waitingPhotoKeys).toEqual([]);
  });

  it("sends a request to erase after a photo sent at once", async () => {
    const { service, photos } = setup();
    const client = photos();
    service.hold();
    const sending = client.photo({ place: PLACE, contributor: SOMEONE, consent: true, full: jpeg, thumb: jpeg });
    await vi.waitFor(() => expect(service.held?.waiting).toBe(1));
    expect(await client.erasePhotos({ contributor: SOMEONE, consent: true })).toEqual({ status: "queued" });
    service.release();
    await sending;
    // The end of the upload sends it, with no flush of the app's own.
    await vi.waitFor(() => expect(service.arrived).toEqual(["photo", "photo_erasure"]));
  });

  it("leaves the waiting photos when the request to erase is refused", async () => {
    const { photos, settled } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    await expect(client.erasePhotos({ contributor: SOMEONE, contributorProof: "damaged", consent: true })).rejects.toThrow();
    expect((await client.queuedRefs()).waitingPhotoKeys).toEqual(["one"]);
    expect(settled).toEqual([]);
  });

  it.each([
    [403, "<html>blocked</html>"],
    [302, ""],
  ])("keeps one through an answer that is not the service's (%i)", async (status, body) => {
    const { service, photos, settled, place } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    place.status = { status: "sent", place: PLACE };
    service.mode = { status, body };
    await client.flush();
    expect((await client.queuedRefs()).waitingPhotoKeys).toEqual(["one"]);
    service.mode = { status: 403, body: '{"error":"blocked"}' };
    await client.flush();
    expect(settled.map((one) => one.outcome)).toEqual([{ status: "dropped", reason: "rejected", httpStatus: 403, error: "blocked" }]);
  });

  it("tells of one once when the list cannot be saved", async () => {
    const { faults, service, photos, settled, place } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    place.status = { status: "sent", place: PLACE };
    faults.write = "ocdb.photos.waitingphotos";
    await expect(client.flush()).rejects.toThrow("the disk is full");
    faults.write = undefined;
    await client.flush();
    expect(settled).toHaveLength(1);
    expect(service.arrived).toEqual(["photo"]);
    expect((await client.queuedRefs()).waitingPhotoKeys).toEqual([]);
  });

  it("tells of one though the list could not be read at that moment", async () => {
    const { faults, service, photos, settled, place } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    place.status = { status: "sent", place: PLACE };
    service.hold();
    const uploading = client.flush();
    await vi.waitFor(() => expect(service.held?.waiting).toBe(1));
    faults.read = "ocdb.photos.waitingphotos";
    service.release();
    await expect(uploading).rejects.toThrow("could not be read");
    // Nor is the list saved over while it cannot be read.
    place.status = { status: "waiting" };
    await expect(waitingPhoto(client, "two")).rejects.toThrow("could not be read");
    faults.read = undefined;
    place.status = { status: "sent", place: PLACE };
    await client.flush();
    expect(outcomes(settled)).toEqual(["sent"]);
    expect((await client.queuedRefs()).waitingPhotoKeys).toEqual([]);
  });

  it("sends a photo that has the key of an erased one", async () => {
    const { clock, service, photos, settled, place } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    place.status = { status: "sent", place: PLACE };
    service.hold();
    const uploading = client.flush();
    await vi.waitFor(() => expect(service.held?.waiting).toBe(1));
    await client.erasePhotos({ contributor: SOMEONE, consent: true });
    clock.now += 5000;
    place.status = { status: "waiting" };
    await waitingPhoto(client, "one");
    service.release();
    await uploading;
    expect((await client.queuedRefs()).waitingPhotoKeys).toEqual(["one"]);
    expect(outcomes(settled)).toEqual(["erased"]);
    place.status = { status: "sent", place: PLACE };
    await client.flush();
    expect(service.arrived.filter((one) => one === "photo")).toHaveLength(2);
    expect(outcomes(settled)).toEqual(["erased", "sent"]);
  });

  it("sends no photo before a request to erase that is still queued", async () => {
    const { clock, service, photos, settled, place } = setup();
    const client = photos();
    const now = () => client.photo({ place: PLACE, contributor: SOMEONE, consent: true, full: jpeg, thumb: jpeg });
    service.fails = "photo_erasure";
    expect(await client.erasePhotos({ contributor: SOMEONE, consent: true })).toEqual({ status: "queued" });
    clock.now += HOUR;
    expect(await now()).toEqual({ status: "offline" });
    await waitingPhoto(client, "one");
    place.status = { status: "sent", place: PLACE };
    await client.flush();
    expect(settled).toEqual([]);
    expect(service.arrived).toEqual([]);
    service.fails = undefined;
    expect(await now()).toEqual({ status: "sent", id: PHOTO });
    await client.flush();
    expect(service.arrived).toEqual(["photo_erasure", "photo", "photo"]);
    expect(outcomes(settled)).toEqual(["sent"]);
  });

  it("sends the request to erase past an item that always fails, and nothing else with it", async () => {
    const { clock, service, photos } = setup();
    const client = photos({ maxBatchSize: 1 });
    const vote = (contributor: string) => client.votePhoto({ place: PLACE, photo: PHOTO, vote: "helpful", contributor, consent: true });
    service.fails = "photo_vote helpful";
    await vote(ANOTHER);
    service.mode = "offline";
    await vote(SOMEONE);
    await client.erasePhotos({ contributor: SOMEONE, consent: true });
    service.mode = "takes";
    clock.now += HOUR;
    const tries = service.tries;
    expect(await client.photo({ place: PLACE, contributor: SOMEONE, consent: true, full: jpeg, thumb: jpeg })).toEqual({ status: "sent", id: PHOTO });
    expect(service.arrived).toEqual(["photo_erasure", "photo"]);
    expect(service.tries).toBe(tries);
    // The vote from before the request is dropped by it, and the other stays.
    expect(await client.pending()).toBe(1);
  });

  it.each([{ status: "waiting" }, { status: "sent", place: PLACE }] as const)(
    "does not send one whose place was being looked up when the request to erase came ($status)",
    async (status) => {
      const { service, photos, place } = setup();
      let look = () => {};
      const looking = new Promise<void>((done) => (look = done));
      const client = photos({
        resolveNewPlace: async () => {
          await looking;
          return status;
        },
      });
      const sending = waitingPhoto(client, "one");
      await client.erasePhotos({ contributor: SOMEONE, consent: true });
      look();
      expect(await sending).toEqual({ status: "rejected", httpStatus: 0, error: "erased" });
      place.status = { status: "sent", place: PLACE };
      await client.flush();
      expect(service.arrived).toEqual(["photo_erasure"]);
      expect((await client.queuedRefs()).waitingPhotoKeys).toEqual([]);
    },
  );

  it("answers erased, not offline, for one looked up while the request to erase could not go", async () => {
    const { service, photos } = setup();
    let look = () => {};
    const looking = new Promise<void>((done) => (look = done));
    const client = photos({
      resolveNewPlace: async () => {
        await looking;
        return { status: "sent", place: PLACE };
      },
    });
    service.mode = "offline";
    const sending = waitingPhoto(client, "one");
    expect(await client.erasePhotos({ contributor: SOMEONE, consent: true })).toEqual({ status: "queued" });
    look();
    expect(await sending).toEqual({ status: "rejected", httpStatus: 0, error: "erased" });
  });

  it("tells of the erased photos when the request cannot be saved", async () => {
    const { faults, photos, settled } = setup();
    const client = photos();
    await waitingPhoto(client, "one");
    faults.write = "ocdb.photos.queue";
    await expect(client.erasePhotos({ contributor: SOMEONE, consent: true })).rejects.toThrow("the disk is full");
    expect(outcomes(settled)).toEqual(["erased"]);
  });

  it.each(["attest", "fetch"])("gives up on an upload that never ends, and then sends the request to erase (%s)", async (which) => {
    vi.useFakeTimers();
    try {
      const { service, photos } = setup();
      const never = () => new Promise<never>(() => {});
      const attest: PhotoClientOptions["attest"] = async ({ body }) => (body.includes("photo_erasure") ? { keyId: "key", assertion: "one" } : never());
      const client = photos(which === "attest" ? { attest } : { fetchPhoto: never });
      const sending = client.photo({ place: PLACE, contributor: SOMEONE, consent: true, full: jpeg, thumb: jpeg });
      await vi.advanceTimersByTimeAsync(1);
      expect(await client.erasePhotos({ contributor: SOMEONE, consent: true })).toEqual({ status: "queued" });
      await vi.advanceTimersByTimeAsync(31 * 60_000);
      await sending;
      expect(service.arrived.at(-1)).toBe("photo_erasure");
    } finally {
      vi.useRealTimers();
    }
  });

  it("needs a contributor the service takes", async () => {
    const { values, photos } = setup();
    await expect(waitingPhoto(photos(), "one", "me@example.com")).rejects.toThrow("contributor must be 16 to 128 characters");
    expect(values.has("ocdb.photos.waitingphotos")).toBe(false);
  });
});

describe("metadata in odd places", () => {
  it("removes the segments no decoder reads, and those of the wrong length", () => {
    const exif = [...new TextEncoder().encode("Exif\0\0GPS")];
    for (const marker of [0xc8, 0xde, 0xdf, 0xdc, 0xdd]) {
      const file = Uint8Array.from([0xff, 0xd8, 0xff, marker, 0, exif.length + 2, ...exif, ...jpeg.slice(2)]);
      expect(jpegMetadata(file)).toEqual(["other"]);
      expect([...stripJpegMetadata(file)]).toEqual([...jpeg]);
    }
    const restarts = Uint8Array.from([0xff, 0xd8, 0xff, 0xdd, 0, 4, 0, 8, ...jpeg.slice(2)]);
    expect([...stripJpegMetadata(restarts)]).toEqual([...restarts]);
  });

  const picture = [0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9];
  const text = (value: string) => [...new TextEncoder().encode(value)];

  it.each([0xf0, 0x02, 0xbf])("removes segment %i", (marker) => {
    expect(stripJpegMetadata(Uint8Array.from([0xff, 0xd8, 0xff, marker, 0, 14, ...text("Exif\0\0GPSxxx"), ...picture]))).toEqual(Uint8Array.from([0xff, 0xd8, ...picture]));
  });

  it("removes an Adobe segment that holds more than the colour transform", () => {
    expect(stripJpegMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xee, 0, 17, ...text("Adobe GPS -33.8"), ...picture]))).toEqual(Uint8Array.from([0xff, 0xd8, ...picture]));
    const transform = Uint8Array.from([0xff, 0xd8, 0xff, 0xee, 0, 14, ...text("Adobe"), 0, 100, 0, 0, 0, 0, 1, ...picture]);
    expect(stripJpegMetadata(transform)).toEqual(transform);
  });

  it("does not read a second picture inside the first", () => {
    expect(jpegMetadata(Uint8Array.from([0xff, 0xd8, 0xff, 0xd8, ...picture]))).toEqual(["unreadable"]);
  });
});
