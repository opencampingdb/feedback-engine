import { describe, expect, it } from "vitest";
import { createPhotoClient, jpegMetadata, sha256HexBytes, stripJpegMetadata, type PhotoFetchLike, type PhotoSettled, type StorageAdapter } from "../src/index.js";

const PLACE = "ocdb_01JBXK3M8Q4R5S6T7V8W9X0YZA";
const CONTRIBUTOR = "contributor_0123456789";

function memoryStorage(): StorageAdapter {
  const data = new Map<string, string>();
  return {
    getItem: async (k) => data.get(k) ?? null,
    setItem: async (k, v) => void data.set(k, v),
    removeItem: async (k) => void data.delete(k),
  };
}

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
/** An APPn segment: marker, a length that counts itself, then the payload. */
const segment = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload];
const EXIF = segment(0xe1, [...ascii("Exif"), 0, 0, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]);
const XMP = segment(0xe1, [...ascii("http://ns.adobe.com/xap/1.0/"), 0, ...ascii("<x:xmpmeta/>")]);
const IPTC = segment(0xed, [...ascii("Photoshop 3.0"), 0, ...ascii("8BIM byline")]);
const COMMENT = segment(0xfe, ascii("a comment"));
const ICC = segment(0xe2, [...ascii("ICC_PROFILE"), 0, 1, 1, 9, 9]);
const MPF = segment(0xe2, [...ascii("MPF"), 0, 9, 9]);
const JFIF = segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
/** A frame header, whose last byte the file number fills. */
const FRAME = [0xff, 0xc0, 0x00, 0x0c, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00];
const SCAN = [0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34, 0xff, 0x00, 0x56];

/** A small JPEG, with the given segments after SOI. `n` makes each file differ. */
const jpeg = (n: number, ...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), ...FRAME, n, ...SCAN, 0xff, 0xd9]);

const decodeMeta = (header: string) =>
  JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));

function photoClient(extra: Partial<Parameters<typeof createPhotoClient>[0]> = {}) {
  const uploads: { headers: Record<string, string>; body: Uint8Array }[] = [];
  const fetchPhoto: PhotoFetchLike = async (_url, init) => {
    uploads.push({ headers: init.headers, body: init.body });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { status: 202, json: async () => ({ id: "pho_01JBXK3M8Q4R5S6T7V8W9X0YZA" }), headers: { get: () => null } };
  };
  const settled: PhotoSettled[] = [];
  const c = createPhotoClient({
    endpoint: "https://photos.example",
    appKey: "key",
    appVersion: "1.0.0",
    storage: memoryStorage(),
    fetch: async () => ({ status: 202, json: async () => ({}), headers: { get: () => null } }),
    fetchPhoto,
    onPhotoSettled: (s) => void settled.push(s),
    ...extra,
  });
  return { c, uploads, settled };
}

describe("stripJpegMetadata", () => {
  it("removes the APP1 Exif and XMP segments and keeps the rest", () => {
    expect(stripJpegMetadata(jpeg(1, JFIF, EXIF, XMP))).toEqual(jpeg(1, JFIF));
    expect(stripJpegMetadata(jpeg(1, EXIF))).toEqual(jpeg(1));
  });

  it("gives back the same bytes when there is nothing to remove", () => {
    const plain = jpeg(1, JFIF);
    expect(stripJpegMetadata(plain)).toBe(plain);
  });

  it("removes IPTC, comment and multi-picture segments and keeps the colour profile", () => {
    expect(stripJpegMetadata(jpeg(1, JFIF, IPTC, COMMENT, ICC, MPF))).toEqual(jpeg(1, JFIF, ICC));
  });

  it("removes every other application segment a decoder does not need", () => {
    const others = [
      segment(0xe0, [...ascii("JFXX"), 0, 0x10, 9]), // a thumbnail
      segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 7, 7, 7]), // a JFIF header with a thumbnail in it
      segment(0xe2, [...ascii("FPXR"), 0, 9]),
      segment(0xe3, [...ascii("Meta"), 0, 9]),
      segment(0xeb, [...ascii("JP"), 0, 1, 9]), // C2PA content credentials
      segment(0xec, ascii("Ducky")),
      segment(0xee, ascii("other")),
      segment(0xef, []),
    ];
    const adobe = segment(0xee, [...ascii("Adobe"), 0, 100, 0, 0, 0, 0, 1]);
    for (const other of others) {
      const file = jpeg(1, JFIF, other, ICC, adobe);
      expect(jpegMetadata(file)).toEqual(["other"]);
      expect(stripJpegMetadata(file)).toEqual(jpeg(1, JFIF, ICC, adobe));
    }
  });

  it("keeps stuffed bytes and restart markers in the image data", () => {
    const data = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff, 0xd7, 0x78];
    const bytes = new Uint8Array([...jpeg(1, EXIF).slice(0, -2), ...data, 0xff, 0xd9]);
    expect(stripJpegMetadata(bytes)).toEqual(new Uint8Array([...jpeg(1).slice(0, -2), ...data, 0xff, 0xd9]));
  });

  it("removes a metadata segment between two scans", () => {
    const bytes = new Uint8Array([...jpeg(1).slice(0, -2), ...COMMENT, ...SCAN, 0xff, 0xd9]);
    expect(stripJpegMetadata(bytes)).toEqual(new Uint8Array([...jpeg(1).slice(0, -2), ...SCAN, 0xff, 0xd9]));
  });

  it("drops whatever follows the end of the image, such as a second picture with its own Exif", () => {
    const bytes = new Uint8Array([...jpeg(1, EXIF), ...jpeg(2, EXIF)]);
    expect(stripJpegMetadata(bytes)).toEqual(jpeg(1));
  });

  it("removes the metadata it read before a segment it cannot read, and keeps the rest", () => {
    const bad = [0xff, 0xdb, 0xff, 0xf0, 1, 2, 3];
    const bytes = new Uint8Array([0xff, 0xd8, ...EXIF, ...FRAME, 1, ...bad]);
    expect(stripJpegMetadata(bytes)).toEqual(new Uint8Array([0xff, 0xd8, ...FRAME, 1, ...bad]));
  });

  it("leaves bytes it cannot read as JPEG segments alone", () => {
    const odd = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x01, 0x01, 1, 1, 1]);
    expect(stripJpegMetadata(odd)).toBe(odd);
  });
});

describe("jpegMetadata", () => {
  it("names the metadata a file carries", () => {
    expect(jpegMetadata(jpeg(1, JFIF, ICC))).toEqual([]);
    expect(jpegMetadata(jpeg(1, EXIF, XMP, IPTC, COMMENT))).toEqual(["exif", "xmp", "iptc", "comment"]);
    expect(jpegMetadata(new Uint8Array([...jpeg(1), ...jpeg(2)]))).toEqual(["after_end"]);
    expect(jpegMetadata(new Uint8Array([0xff, 0xd8, ...FRAME, 1, 0xff, 0xdb, 0xff, 0xf0, 1]))).toEqual(["unreadable"]);
  });

  it("finds nothing in a file the SDK has cleaned", () => {
    expect(jpegMetadata(stripJpegMetadata(new Uint8Array([...jpeg(1, JFIF, EXIF, IPTC, COMMENT, MPF), ...jpeg(2, EXIF)])))).toEqual([]);
  });

  it("finds nothing in any file a camera or picker makes once the SDK has cleaned it", () => {
    const data = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff, 0xd7, 0x78];
    const files = [
      jpeg(1),
      jpeg(1, JFIF, ICC),
      jpeg(1, JFIF, EXIF, XMP),
      jpeg(1, EXIF, XMP, IPTC, COMMENT, MPF, ICC),
      new Uint8Array([...jpeg(1, EXIF).slice(0, -2), ...data, 0xff, 0xd9]),
      new Uint8Array([...jpeg(1, EXIF).slice(0, -2), ...COMMENT, ...SCAN, 0xff, 0xd9]),
      new Uint8Array([...jpeg(1, EXIF, MPF), ...jpeg(2, EXIF)]),
      new Uint8Array([...jpeg(1, EXIF), 0, 0, 0]),
      // The image data runs to the end of the file, with no end of image marker.
      jpeg(1, JFIF, EXIF).slice(0, -2),
      new Uint8Array([...jpeg(1, EXIF).slice(0, -2), ...data]),
    ];
    for (const file of files) expect(jpegMetadata(stripJpegMetadata(file))).toEqual([]);
  });
});

describe("photo uploads", () => {
  it("uploads a photo without the EXIF or XMP it carried, and the meta describes the bytes sent", async () => {
    const { c, uploads } = photoClient();
    const full = jpeg(1, JFIF, EXIF, XMP);
    const thumb = jpeg(2, EXIF);
    const result = await c.photo({ place: PLACE, contributor: CONTRIBUTOR, consent: true, full, thumb });
    expect(result).toEqual({ status: "sent", id: "pho_01JBXK3M8Q4R5S6T7V8W9X0YZA" });
    expect(uploads.length).toBe(1);
    const sentFull = jpeg(1, JFIF);
    const sentThumb = jpeg(2);
    expect(uploads[0]!.body).toEqual(new Uint8Array([...sentFull, ...sentThumb]));
    const meta = decodeMeta(uploads[0]!.headers["x-photo-meta"]!);
    expect(meta.photo).toEqual({
      full_sha256: sha256HexBytes(sentFull),
      full_bytes: sentFull.length,
      thumb_sha256: sha256HexBytes(sentThumb),
      thumb_bytes: sentThumb.length,
    });
  });

  it("refuses a damaged photo, whose metadata can't all be removed, also when its place has no id yet", async () => {
    const damaged = new Uint8Array([0xff, 0xd8, ...FRAME, 1, 0xff, 0xdb, 0xff, 0xf0, 1]);
    const { c, uploads } = photoClient({ resolveNewPlace: async () => ({ status: "waiting" }), loadPhoto: async () => null });
    for (const place of [PLACE, { newPlace: "np1" }]) {
      const photo = { place, key: "k1", contributor: CONTRIBUTOR, consent: true };
      await expect(c.photo({ ...photo, full: damaged, thumb: jpeg(2) })).rejects.toThrow("full is damaged: decode it and encode it again");
      await expect(c.photo({ ...photo, full: jpeg(1), thumb: damaged })).rejects.toThrow("thumb is damaged: decode it and encode it again");
    }
    expect(uploads).toEqual([]);
    expect((await c.queuedRefs()).waitingPhotoKeys).toEqual([]);
  });

  it("a photo whose place can't be looked up waits, without holding up the next", async () => {
    let sent = false;
    const { c, settled, uploads } = photoClient({
      resolveNewPlace: async (ref: string) => {
        if (!sent) return { status: "waiting" };
        if (ref === "a") throw new Error("the app's storage is locked");
        return { status: "sent", place: PLACE };
      },
      loadPhoto: async () => ({ full: jpeg(1), thumb: jpeg(2) }),
    });
    for (const ref of ["a", "b"]) await c.photo({ place: { newPlace: ref }, key: ref, contributor: CONTRIBUTOR, consent: true, full: jpeg(1), thumb: jpeg(2) });
    sent = true;
    await c.flush();
    expect(uploads.length).toBe(1);
    expect(settled.map((s) => s.key)).toEqual(["b"]);
    expect((await c.queuedRefs()).waitingPhotoKeys).toEqual(["a"]);
  });

  it("onPhotoSettled is called once for a waiting photo when two flushes overlap", async () => {
    let place: string | undefined;
    const { c, settled, uploads } = photoClient({
      resolveNewPlace: async () => (place ? { status: "sent", place } : { status: "waiting" }),
      loadPhoto: async () => ({ full: jpeg(1), thumb: jpeg(2) }),
    });
    await c.photo({ place: { newPlace: "np1" }, key: "k1", contributor: CONTRIBUTOR, consent: true, full: jpeg(1), thumb: jpeg(2) });
    place = PLACE;
    await Promise.all([c.flush(), c.flush()]); // app foreground and connection regained at the same moment
    expect(settled.length).toBe(1);
    expect(uploads.length).toBe(1);
  });
});
