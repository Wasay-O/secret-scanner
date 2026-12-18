# Secret Scanner

A command-line tool that scans files and folders for likely secrets: cloud access keys, service tokens, private key blocks, and hard-coded passwords. Text and JSON reports replace matched values with `[REDACTED]` while retaining the finding's location and type.

> **Authorship:** Written by AI (Claude) as a practice project. It is not a replacement for a maintained tool such as gitleaks or GitHub secret scanning.

## Why it exists

Secrets end up in git history all the time: a key pasted into a config file, a token left in a script. Once a secret is pushed, anyone with access to the repository can copy it. This tool finds those mistakes before they ship.

## Quick start

Requires Node.js 18 or newer. No packages to install.

```bash
node cli.js path/to/project           # list findings
node cli.js path/to/project --json    # the same, as JSON
node cli.js path/to/repo --history    # every commit, not just today's files
npm run demo                          # scan a made-up project and show the output
npm run history                       # scan this repository's own history
npm test                              # run the tests
```

Exit codes: `0` nothing found, `1` secrets found, `2` a usage or read error. That makes it usable in CI, where a finding fails the build.

## Git history, which is the part that matters

Deleting a secret from a file removes it from the next commit and from nothing else. The old commit still holds it, and anyone who clones the repository can read it with `git show`. `.gitignore` does not help either: it stops a file being added, it does not remove one that was added before.

`--history` scans the lines each commit *added*, so the same secret is reported once, at the commit that introduced it, rather than again in every later commit that left it alone:

```
node cli.js . --history
node cli.js . --history --max-commits 50
```

```
a1b2c3d  config.js:12  GitHub token  [REDACTED]
4e5f6a7  scripts/deploy.js:3  Slack token  [REDACTED]

2 possible secret(s) in 2 commit(s). Deleting a file does not remove it from the history, so revoke the value first. Rewriting history is a separate job.
```

Why added lines only: a secret added in commit 1 and left alone in commits 2 to 40 is one problem, not forty. Scanning the whole of every commit's diff would report it forty times and bury the finding that matters. The commit id is in the output so you can go straight to it.

The cost is real: a big repository is a lot of text to scan. `--max-commits` limits how far back it goes, and a scan of this project's own history is part of the tests.

## What it finds

| Rule | What it looks for |
|---|---|
| AWS access key ID | `AKIA` or `ASIA` followed by 16 characters |
| GitHub token | `ghp_`, `gho_`, `ghu_`, `ghs_` or `ghr_` tokens |
| Slack token | `xoxb-`, `xoxa-`, `xoxp-`, `xoxr-`, `xoxs-` tokens |
| Stripe live secret key | `sk_live_` keys |
| Google API key | `AIza` keys |
| Private key block | `BEGIN ... PRIVATE KEY` headers |
| Hard-coded password or secret | `password`, `secret`, `api_key`, or `token` set to a quoted value that looks random |

## How it avoids false alarms

- **Placeholders are ignored.** Values containing words such as `example`, `changeme`, `your` or `${` are skipped. This covers the AWS documentation example key.
- **Randomness check.** A quoted password value is only reported if it has enough variety (at least 3 bits per character). `"aaaaaaaa"` is not reported. `"Xk9#pL2qRw7z"` is.
- **Explicit skip.** A line containing `secret-scanner:ignore` is skipped. Use it for values that are meant to be public, and say why next to it.
- **Folders skipped.** `.git`, `node_modules`, `dist`, `build` and `coverage` are not scanned. Files over 1 MB and files with binary content are skipped.

## Safety of the output

Each finding shows only the first four and last four characters of the match. The tests check that a full secret never appears in the report, and the demo uses made-up values. The fake values are built from pieces at runtime, so the repository never contains a complete secret-shaped string.

## Files

- `lib/rules.js`: the patterns.
- `lib/scan.js`: reads files, applies the rules and the placeholder and randomness checks, and redacts results.
- `lib/history.js`: reads `git log`, keeps the lines each commit added, and scans those.
- `cli.js`: the command-line tool.
- `examples/fake-values.js`: made-up values used by the tests and the demo.
- `examples/demo.js`: builds a fake project in a temporary folder and scans it.
- `test/`: tests for the rules, the scanner, git history, and the command-line exit codes.
- `WRITEUP.md`: what the project shows and what it doesn't.

## Limitations

- It looks for known shapes and for quoted passwords. It can miss a secret in an unusual format, and it can report something that isn't a secret.
- It only reads text files. Secrets inside images, archives, or compiled files are not found.
- It does not check whether a secret still works.
- `--history` reads what git keeps locally. Commits that were never fetched, and secrets that were rewritten out of history, are not visible to it. It also does not remove anything: rewriting history is a separate, deliberate job, and revoking the value is the part that actually protects you.
- The history scan is not part of CI here. It is run by the tests against throwaway repositories, and by `npm run history` against this one.
- If a real secret is found, revoke or rotate it first. Removing it from the code does not make it safe.
