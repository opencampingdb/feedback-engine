import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { put } from "./helpers.js";

const SCRIPT = new URL("../scripts/push.sh", import.meta.url).pathname;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function inbox() {
  const root = mkdtempSync(join(tmpdir(), "second-source-push-"));
  const [remote, seed, mine] = [join(root, "remote.git"), join(root, "seed"), join(root, "mine")];
  const configure = (cwd: string) => ["user.name x", "user.email x@example.org", "commit.gpgsign false"].forEach((c) => git(cwd, "config", ...(c.split(" ") as [string, string])));
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "clone", "-q", remote, seed);
  configure(seed);
  git(seed, "switch", "-qc", "main");
  put(seed, "pending/a.json", {});
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "seed");
  git(seed, "push", "-q", "origin", "main");
  git(root, "clone", "-q", remote, mine);
  configure(mine);
  return { root, remote, seed, mine };
}
const push = (cwd: string) => spawnSync("bash", [SCRIPT, "Record"], { cwd, encoding: "utf8", env: { ...process.env, PUSH_RETRY_SECONDS: "0" } });

it("records only second-source/, on top of what other runs pushed meanwhile", () => {
  const { remote, seed, mine } = inbox();
  put(seed, "pending/b.json", {});
  git(seed, "add", "-A");
  git(seed, "commit", "-qm", "intake");
  git(seed, "push", "-q", "origin", "main");
  put(mine, "second-source/spend.json", {});
  put(mine, "stray.txt", "x");
  expect(push(mine).status).toBe(0);
  expect(git(remote, "ls-tree", "-r", "--name-only", "main").split("\n")).toEqual(["pending/a.json", "pending/b.json", "second-source/spend.json"]);
  expect(push(mine).stdout).toContain("Nothing to record");
});

it("fails when it can't push, so nothing is spent without a record", () => {
  const { remote, mine } = inbox();
  mkdirSync(join(remote, "hooks"), { recursive: true });
  writeFileSync(join(remote, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  put(mine, "second-source/spend.json", {});
  expect(push(mine).status).toBe(1);
});
