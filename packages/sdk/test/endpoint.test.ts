// The client only sends to an https intake, or to plain http on this machine.
import { describe, expect, it } from "vitest";
import { createFeedbackClient, createPhotoClient, type FetchLike, type StorageAdapter } from "../src/index.js";

const storage: StorageAdapter = { getItem: async () => null, setItem: async () => undefined, removeItem: async () => undefined };
const fetch: FetchLike = async () => ({ status: 200, json: async () => ({}), headers: { get: () => null } });
const make = (endpoint: string) => () => createFeedbackClient({ endpoint, appKey: "key", appVersion: "1.0.0", storage, fetch });

describe("endpoint", () => {
  it.each([
    "https://intake.example.org",
    "https://intake.example.org/",
    "https://intake.example.org:8443/base",
    "HTTPS://Intake.Example.org",
    "http://localhost:8787",
    "http://127.0.0.1:8787/",
    "http://[::1]:8787",
    "https://xn--bcher-kva.de",
    "https://intake.example.org:65535",
    "https://intake.123.example.org",
    "https://123abc.io",
    "https://0xford.io",
    "https://a.0xbeef.io",
  ])("takes %s", (endpoint) => {
    expect(make(endpoint)).not.toThrow();
  });

  it.each([
    "http://intake.example.org",
    "http://localhost.example.org",
    "ftp://intake.example.org",
    "intake.example.org",
    "https://user:pass@intake.example.org",
    "https://intake.example.org/?key=1",
    "https://intake.example.org/#x",
    "https://intake example.org",
    "",
    "http://localhost@evil.com",
    "http://localhost.evil.com",
    "https://evil.com\\@good.org",
    "https://intake.example.org\n",
    "https://intake.example.org/\nfoo",
    "https://bücher.de",
    "https://[2001:db8::1]",
    "https://-",
    "https://..",
    "https://intake.example.org:0",
    "https://intake.example.org:99999",
    "https://intake.example.org/\u0000",
    "https://1.2.3.4",
    "https://1.2.3.4:443/x",
    "https://0x7f.1",
    "https://2130706433",
    "https://0x7f000001",
    "https://0XA9FEA9FE",
    "https://1.0x7f",
    "https://10.0.0.0xa",
    "https://0x",
    "https://127.0.0.1",
  ])("refuses %s", (endpoint) => {
    expect(make(endpoint)).toThrow(/endpoint must be an https URL/);
  });

  it("refuses an http manifest for the release updater", async () => {
    const { createReleaseUpdater } = await import("../src/index.js");
    expect(() =>
      createReleaseUpdater({ manifestUrl: "http://example.org/manifest.json", readableLayouts: [3], readableFormats: [13] } as unknown as Parameters<typeof createReleaseUpdater>[0]),
    ).toThrow(/manifestUrl must be an https URL/);
  });

  it("refuses an http photo service too", () => {
    expect(() => createPhotoClient({ endpoint: "http://photos.example.org", appKey: "key", appVersion: "1.0.0", storage, fetch })).toThrow(/endpoint must be an https URL/);
  });
});
