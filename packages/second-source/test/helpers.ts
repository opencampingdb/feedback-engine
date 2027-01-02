import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Fetch } from "@opencampingdb/apply/pages";
import { placePath } from "@opencampingdb/apply/serialise";

export const NOW = Date.parse("2026-12-20T00:00:00Z");
export const RUN = "2026-12-19T00:00:00Z";
export const id = (n: number) => String(n).padStart(26, "0");
export const newPlaceId = (n: number) => `ocdb_${id(n)}`;

export const put = (root: string, path: string, value: unknown) => {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value)}\n`);
};

export function folders() {
  const root = mkdtempSync(join(tmpdir(), "second-source-"));
  const [inbox, data] = [join(root, "inbox"), join(root, "data")];
  mkdirSync(inbox);
  mkdirSync(data);
  const git = (...args: string[]) => execFileSync("git", ["-C", data, "-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", ...args]);
  git("init", "-q");
  put(data, "localities/localities.ndjson", [
    { name: "Riverbend", type: "village", lat: -32.0, lon: 152.5 },
    { name: "Farville", type: "town", lat: -33.5, lon: 150.0 },
  ].map((l) => JSON.stringify(l)).join("\n"));
  return { root, inbox, data, plan: join(root, "plan.json"), commit: () => (git("add", "-A"), git("commit", "-qm", "x")) };
}

/** A place as the data holds it, near Riverbend. */
export const place = (n: number, over: Record<string, unknown> = {}) => ({
  id: newPlaceId(n), name: "Mason Creek Campground", kind: "campground", group: "overnight", location: { lat: -32.001, lon: 152.501 }, osm: null,
  facts: {}, fact_sources: { name: "feedback", location: "feedback" }, status: "open", rating: null, standing: "shown", updated: RUN, ...over,
});

const base = (n: number, person: string) => ({
  id: `fb_${id(n)}`, received: "2026-12-18T00:00:00Z", app: "example-app", device: `device-${person}`, origin: `origin-${person}`, contributor: `ctr_${person}`, app_version: "1", consent: true,
});
const outcome = (reason: string, run = RUN) => ({ outcome: { result: "applied", reason, run } });
export const added = (n: number, person = "ann", report: Record<string, unknown> = {}) => ({
  ...base(n, person), type: "report", place: null, location: { lat: -32.001, lon: 152.501 }, report: { kind: "new_place", name: "Mason Creek Campground", ...report }, ...outcome("new place published as shown"),
});
export const fact = (n: number, placeId: string, name: string, value: unknown, person = "ann", run = RUN) => ({
  ...base(n, person), type: "report", place: placeId, report: { kind: "fact", fact: name, value }, ...outcome(`${name} set to ${String(value)}`, run),
});
export const seen = (n: number, placeId: string, person: string, nearby = true) => ({
  ...base(n, person), type: "check", place: placeId, check: { visited: "2026-12-18", still_there: true, ...(nearby ? { nearby: true } : {}) }, ...outcome("check recorded"),
});
export const apply = (inbox: string, ...items: { id: string }[]) => items.forEach((i) => put(inbox, `applied/2026-12-18/${i.id}.json`, i));
export const publish = (data: string, p: ReturnType<typeof place>) => put(data, placePath(p.id), p);

const html = (text: string) => new Response(text, { headers: { "content-type": "text/html" } });

/** The web: pages by address, RDAP answers for old domains, and a record of what was opened. */
export function web(pages: Record<string, string | Response>, registered = "2015-01-01T00:00:00Z") {
  const opened: string[] = [];
  const fetch: Fetch = async (url) => {
    opened.push(url);
    if (url === "https://data.iana.org/rdap/dns.json") return Response.json({ services: [[["example", "au", "com"], ["https://rdap.example/"]]] });
    if (url.startsWith("https://rdap.example/")) return Response.json({ events: [{ eventAction: "registration", eventDate: registered }] });
    const page = pages[url];
    return page === undefined ? new Response("", { status: 404 }) : typeof page === "string" ? html(page) : page.clone();
  };
  return { fetch, opened };
}

type Asked = { place: { name: string }; details: { fact: string; value: string }[]; pages: { page: number; url: string; text: string }[] };
export const NONE = { page: 0, name_quote: "", service_quote: "", town_quote: "" };

/** The model: `read` answers a question about pages, and `found` is what a web search gives. */
export function modelApi(read: (asked: Asked) => { place?: object; details?: object[] } = () => ({}), found: string[] = [], usage: object = {}) {
  const asked: Asked[] = [];
  const searches: { query: string; domains: string[] }[] = [];
  const reply = (content: unknown, more: object = {}) =>
    Response.json({ id: "msg", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", content, usage: { input_tokens: 1000, output_tokens: 100, ...usage, ...more } });
  const fetch = (async (_url: unknown, init: { body: string }) => {
    const body = JSON.parse(init.body) as { messages: { content: string }[]; tools?: { allowed_domains: string[] }[] };
    if (body.tools) {
      searches.push({ query: body.messages[0]!.content, domains: body.tools[0]!.allowed_domains });
      return reply(
        [{ type: "server_tool_use", id: "s", name: "web_search", input: {} }, { type: "web_search_tool_result", tool_use_id: "s", content: found.map((url) => ({ type: "web_search_result", url, title: "Page", encrypted_content: "" })) }],
        { server_tool_use: { web_search_requests: 1 } },
      );
    }
    const question = JSON.parse(body.messages[0]!.content) as Asked;
    asked.push(question);
    return reply([{ type: "text", text: JSON.stringify({ place: NONE, details: [], ...read(question) }) }]);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked, searches };
}
