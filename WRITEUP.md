# Write-up: Secret Scanner

> **Authorship:** Written by AI (Claude) as a practice project.

## The problem

Developers sometimes commit credentials to code: an access key in a config file, a token in a deploy script, a password in a test. Once it is pushed, the secret should be treated as exposed. The fix is to revoke it, not just delete it. A scanner catches these before they spread.

## What I built

A small Node.js command-line tool with no dependencies. It walks a folder, reads text files, and checks each line against:

1. **Known shapes.** Patterns for AWS keys, GitHub, Slack and Stripe tokens, Google API keys and private key headers. These match on format alone.
2. **Named assignments.** Lines such as `password = "..."` are only reported when the value looks random. This is the rule most likely to produce false alarms, so it has the most safeguards.

Every finding is redacted before it is printed, and the exit code makes it usable in CI.

The tool also reads git history: `--history` runs `git log` with patches, keeps only the lines each commit added, and scans those. That is where most real leaks live, because deleting a file does not delete the commit that added it.

## Decisions worth explaining

- **Redaction by default.** The report is meant to be pasted into tickets and chats, so it should never contain a whole secret. The tests check this.
- **Placeholders are skipped.** Documentation examples such as AWS's `EXAMPLE` key would otherwise flood the report.
- **Randomness check for passwords.** Without it, every `password = "..."` in a test file would be flagged. A simple entropy measure separates `"aaaaaaaa"` from `"Xk9#pL2qRw7z"`.
- **Explicit ignore marker.** Sometimes a value really is public. A visible marker, which reviewers can see, is better than a hidden exclusion list.
- **The scanner scans itself.** The CI workflow runs the scanner on its own repository. Test values are built at runtime, so the repository stays clean and the check stays meaningful.
- **Fake secrets built from pieces.** Writing a complete secret-shaped string into the repository would trigger GitHub's own push protection and could confuse other scanners.
- **History scanning reads added lines only.** Scanning every commit's full diff would report one old secret once per later commit that left it alone, which buries it. Added lines give one finding, at the commit that caused it, with the commit id in the output so you can go and look.

## The history scan, and what it does not do

The first version of this project scanned the working tree only, and the README said so. That was honest and useless: the leak that matters is usually already committed, and the fix people reach for — delete the file, add it to `.gitignore` — removes nothing. The old commit still holds the value and `git show` still prints it.

So the scan moved to `git log`. Two decisions came out of doing it:

- **Added lines, not whole diffs.** A secret added in commit 1 and left alone in commits 2 to 40 is one problem. Reporting it forty times is technically accurate and practically useless.
- **Report, do not rewrite.** The tool tells you where the value is and which commit introduced it. Rewriting history is a separate, deliberate operation with its own risks, and the actual protection is revoking the value, which no scanner can do for you.

The tests build throwaway repositories, commit a fake secret, delete it in a later commit, and assert the finding still appears at the first commit. That test would have been impossible against the working-tree scanner, which is the point.

## What I learned

- Pattern matching is quick to write and easy to get wrong in both directions. Most of the work went into the cases that should not be reported.
- A tool that handles secrets must be careful with its own output, not only with what it finds.
- Tests that check for a leak (for example, "the full secret never appears in the output") catch regressions that a normal test would miss.

## Limits

- Known shapes only. New token formats need new rules.
- The randomness check is a heuristic. A strong password that happens to have low variety can be missed, and a weak word-based value can be reported.
- It doesn't check whether a secret is still valid.
- History scanning sees only commits that exist locally, so it cannot find what was never fetched or was already rewritten away.

## Next steps I would take

- Add more rules from real provider documentation, and test each one against its documented example.
- Add a `--fail-on` option so a team can choose which rules block a build.
- Scan pull request diffs before merge, which is where a pre-commit hook and a CI job catch things the history scan finds too late.
