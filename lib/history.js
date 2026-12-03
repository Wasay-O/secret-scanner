// Scans git history instead of the current files.
//
// This is the part that matters. A secret that was committed and then deleted is
// still in the repository: anyone who clones it can read the old version. Deleting
// the file, or adding the value to .gitignore, removes nothing.
//
// Only lines a commit *added* are scanned, so the same secret is reported once, at
// the commit that introduced it, rather than again in every later commit that
// happened to leave it alone.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { scanText } from "./scan.js";

const run = promisify(execFile);

// A control character git will not put in a commit message, used to spot the
// header line of each commit in the log output.
const MARK = "\u0001";

// How much log output to allow before git gives up. A big repository can be large.
export const MAX_LOG_BYTES = 256 * 1024 * 1024;

// Runs git log with patches and returns its output.
export async function gitLog(repoPath, { maxCommits } = {}) {
  const args = [
    "-C", repoPath,
    "log",
    "--all",
    "--patch",
    "--unified=0",
    "--no-color",
    "--no-ext-diff",
    `--format=${MARK}%H${MARK}%an${MARK}%aI`,
  ];
  if (maxCommits) args.push(`--max-count=${maxCommits}`);
  const { stdout } = await run("git", args, { maxBuffer: MAX_LOG_BYTES });
  return stdout;
}

// Turns git log output into commits with the lines they added.
//
//   { id, author, date, additions: [{ file, line, text }] }
//
// "line" is the line number in that commit's version of the file, which is what
// someone needs to look the value up. With --unified=0 there is no context, so
// every line starting with + (and not the +++ file header) was added.
export function parseLog(text) {
  const commits = [];
  let commit = null;
  let file = null;
  let newLine = 0;

  for (const raw of text.split("\n")) {
    if (raw.startsWith(MARK)) {
      const [, id, author, date] = raw.split(MARK);
      commit = { id, author, date, additions: [] };
      commits.push(commit);
      file = null;
      continue;
    }
    if (!commit) continue;

    if (raw.startsWith("diff --git ")) {
      file = null;
    } else if (raw.startsWith("+++ ")) {
      const path = raw.slice(4).trim();
      file = path === "/dev/null" ? null : path.replace(/^b\//, "");
    } else if (raw.startsWith("@@")) {
      const hunk = raw.match(/^@@ -\S+ \+(\d+)(?:,\d+)? @@/);
      newLine = hunk ? Number(hunk[1]) : 0;
    } else if (raw.startsWith("+")) {
      if (file) commit.additions.push({ file, line: newLine, text: raw.slice(1) });
      newLine++;
    } else if (raw.startsWith(" ")) {
      newLine++;
    }
  }

  return commits.filter((c) => c.id);
}

// Scans every commit for secrets in the lines it added.
// Findings are newest commit first, the order git log reports them.
export async function scanHistory(repoPath, options = {}) {
  let text;
  try {
    text = await gitLog(repoPath, options);
  } catch (err) {
    const detail = String(err.stderr || err.message || "").trim().split("\n")[0];
    throw new Error(`Could not read git history in ${repoPath}: ${detail || "git failed"}`);
  }

  const findings = [];
  for (const commit of parseLog(text)) {
    for (const added of commit.additions) {
      for (const found of scanText(added.text, added.file)) {
        findings.push({
          ...found,
          line: added.line,
          commit: commit.id.slice(0, 7),
          author: commit.author,
          date: commit.date,
        });
      }
    }
  }
  return findings;
}
