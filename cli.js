#!/usr/bin/env node
// Command-line tool. Scans a file, a folder, or a repository's git history for
// likely secrets.
//
//   node cli.js <file or folder>            list findings (values are redacted)
//   node cli.js <file or folder> --json     the same, as JSON
//   node cli.js <repository> --history      scan every commit, not just today's files
//   node cli.js <repository> --history --max-commits 50
//
// Exit codes: 0 = nothing found, 1 = secrets found, 2 = usage or read error.

import { scanPath } from "./lib/scan.js";
import { scanHistory } from "./lib/history.js";

const USAGE = `Usage: node cli.js <file or folder> [--json]
       node cli.js <repository> --history [--max-commits N] [--json]`;

const args = process.argv.slice(2);

if (args.includes("--help")) {
  console.log(USAGE);
  process.exit(0);
}

const target = args.find((arg, i) => !arg.startsWith("--") && !(i > 0 && args[i - 1] === "--max-commits"));
if (!target) {
  console.error(USAGE);
  process.exit(2);
}

const history = args.includes("--history");
const maxIndex = args.indexOf("--max-commits");
let maxCommits;
if (maxIndex !== -1) {
  maxCommits = Number(args[maxIndex + 1]);
  if (!Number.isInteger(maxCommits) || maxCommits < 1) {
    console.error("--max-commits needs a whole number of commits, 1 or more");
    process.exit(2);
  }
}

let findings;
try {
  findings = history ? await scanHistory(target, { maxCommits }) : await scanPath(target);
} catch (err) {
  console.error(`Could not scan ${target}: ${err.message}`);
  process.exit(2);
}

if (args.includes("--json")) {
  console.log(JSON.stringify(findings, null, 2));
} else if (findings.length === 0) {
  console.log(history ? "No secrets found in the history." : "No secrets found.");
} else if (history) {
  for (const f of findings) {
    console.log(`${f.commit}  ${f.file}:${f.line}  ${f.name}  ${f.match}`);
  }
  const commits = new Set(findings.map((f) => f.commit)).size;
  console.log(
    `\n${findings.length} possible secret(s) in ${commits} commit(s). Deleting a file does not remove it from the history, so revoke the value first. Rewriting history is a separate job.`,
  );
} else {
  for (const f of findings) {
    console.log(`${f.file}:${f.line}  ${f.name}  ${f.match}`);
  }
  console.log(
    `\n${findings.length} possible secret(s) found. If any are real, revoke them first, then remove them from the code.`,
  );
}

process.exitCode = findings.length > 0 ? 1 : 0;
