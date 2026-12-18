import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseLog, scanHistory } from "../lib/history.js";
import { FAKE } from "../examples/fake-values.js";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "cli.js");

// A throwaway repository with a fixed identity, so commits are repeatable.
async function newRepo() {
  const dir = await mkdtemp(join(tmpdir(), "scan-history-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "user.name", "Test Person");
  git(dir, "config", "commit.gpgsign", "false");
  return dir;
}

function git(dir, ...args) {
  const result = spawnSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z" },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function commit(dir, file, content, message) {
  await writeFile(join(dir, file), content);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

// ---- Reading the log -------------------------------------------------------

test("parseLog keeps only lines a commit added", () => {
  const log = [
    "\u0001abc123\u0001Test Person\u00012026-01-01T00:00:00Z",
    "",
    "diff --git a/config.js b/config.js",
    "index 111..222 100644",
    "--- a/config.js",
    "+++ b/config.js",
    "@@ -0,0 +1,3 @@",
    "+const a = 1;",
    "+const value = 'x';",
    "+const c = 3;",
    "",
  ].join("\n");

  const commits = parseLog(log);
  assert.equal(commits.length, 1);
  assert.equal(commits[0].id, "abc123");
  assert.equal(commits[0].author, "Test Person");
  assert.deepEqual(
    commits[0].additions.map((a) => [a.file, a.line, a.text]),
    [
      ["config.js", 1, "const a = 1;"],
      ["config.js", 2, "const value = 'x';"],
      ["config.js", 3, "const c = 3;"],
    ],
  );
});

test("parseLog ignores the file header and deleted lines", () => {
  const log = [
    "\u0001def456\u0001Test Person\u00012026-01-01T00:00:00Z",
    "diff --git a/old.js b/old.js",
    "--- a/old.js",
    "+++ b/old.js",
    "@@ -4,0 +5,1 @@",
    "-const removed = true;",
    "+const kept = true;",
  ].join("\n");

  const [commit] = parseLog(log);
  assert.deepEqual(commit.additions.map((a) => a.text), ["const kept = true;"]);
  assert.equal(commit.additions[0].line, 5, "the line number comes from the hunk header");
});

test("parseLog reports nothing for a commit that only deleted files", () => {
  const log = [
    "\u0001aaa\u0001Test Person\u00012026-01-01T00:00:00Z",
    "diff --git a/old.js b/old.js",
    "--- a/old.js",
    "+++ /dev/null",
    "@@ -1,2 +0,0 @@",
    "-const a = 1;",
    "-const b = 2;",
  ].join("\n");

  const [commit] = parseLog(log);
  assert.deepEqual(commit.additions, []);
});

// ---- Scanning a real history ----------------------------------------------

test("a secret that was deleted is still found, in the commit that added it", async () => {
  const dir = await newRepo();
  const secret = FAKE.githubToken();
  try {
    const first = await commit(dir, "config.js", `const value = "${secret}";\n`, "add config");
    await commit(dir, "config.js", "const value = process.env.TOKEN;\n", "remove the value");

    const findings = await scanHistory(dir);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].commit, first.slice(0, 7));
    assert.equal(findings[0].file, "config.js");
    assert.equal(findings[0].rule, "github-token");
    assert.equal(findings[0].line, 1);
    assert.ok(!JSON.stringify(findings).includes(secret), "the full secret was printed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the same secret is reported once, not again in every later commit", async () => {
  const dir = await newRepo();
  try {
    await commit(dir, "config.js", `const value = "${FAKE.slackToken()}";\n`, "add config");
    await commit(dir, "readme.md", "# Notes\n", "add a readme");
    await commit(dir, "readme.md", "# Notes\n\nMore text.\n", "edit the readme");

    const findings = await scanHistory(dir);
    assert.equal(findings.length, 1, "only the commit that added the line should report it");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a clean history finds nothing", async () => {
  const dir = await newRepo();
  try {
    await commit(dir, "index.js", "const value = process.env.TOKEN;\n", "safe code");
    await commit(dir, "readme.md", "# Nothing here\n", "readme");
    assert.deepEqual(await scanHistory(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("findings are newest commit first", async () => {
  const dir = await newRepo();
  try {
    await commit(dir, "one.js", `const a = "${FAKE.githubToken()}";\n`, "first");
    const second = await commit(dir, "two.js", `const b = "${FAKE.slackToken()}";\n`, "second");
    const findings = await scanHistory(dir);
    assert.equal(findings.length, 2);
    assert.equal(findings[0].commit, second.slice(0, 7));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the ignore marker works in history too", async () => {
  const dir = await newRepo();
  try {
    await commit(dir, "config.js", `const value = "${FAKE.githubToken()}"; // secret-scanner:ignore\n`, "public value");
    assert.deepEqual(await scanHistory(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("maxCommits limits how far back the scan goes", async () => {
  const dir = await newRepo();
  try {
    await commit(dir, "old.js", `const a = "${FAKE.githubToken()}";\n`, "old secret");
    await commit(dir, "readme.md", "# Later\n", "later commit");
    assert.equal((await scanHistory(dir)).length, 1);
    assert.equal((await scanHistory(dir, { maxCommits: 1 })).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a folder that is not a repository gives a clear error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "not-a-repo-"));
  try {
    await assert.rejects(() => scanHistory(dir), /Could not read git history/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- The command line -----------------------------------------------------

test("--history prints the commit, the file, and a redacted value", async () => {
  const dir = await newRepo();
  const secret = FAKE.githubToken();
  try {
    const first = await commit(dir, "config.js", `const value = "${secret}";\n`, "add config");
    const result = run([dir, "--history"]);
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(first.slice(0, 7)));
    assert.match(result.stdout, /config\.js:1  GitHub token  \[REDACTED\](?:\r?\n|$)/);
    assert.ok(!result.stdout.includes(secret), "the full secret was printed");
    assert.match(result.stdout, /Deleting a file does not remove it from the history/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--history --json is parseable and keeps the commit", async () => {
  const dir = await newRepo();
  try {
    await commit(dir, "config.js", `const value = "${FAKE.slackToken()}";\n`, "add config");
    const result = run([dir, "--history", "--json"]);
    assert.equal(result.status, 1);
    const findings = JSON.parse(result.stdout);
    assert.equal(findings.length, 1);
    assert.match(findings[0].commit, /^[0-9a-f]{7}$/);
    assert.equal(findings[0].match, "[REDACTED]");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--history on a clean repository exits 0", async () => {
  const dir = await newRepo();
  try {
    await commit(dir, "index.js", "const value = process.env.TOKEN;\n", "safe code");
    const result = run([dir, "--history"]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /No secrets found in the history/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("--max-commits needs a number", () => {
  const result = run([".", "--history", "--max-commits", "soon"]);
  assert.equal(result.status, 2);
});
