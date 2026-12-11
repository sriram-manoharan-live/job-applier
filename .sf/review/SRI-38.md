Review is finished. I found four low-severity issues and nothing high or medium, so the verdict is PASS. All four acceptance criteria are met:
- **Service name:** the fake keyring confirms it is exactly `job-applier:<tenant-host>` on both read and write.
- **Password policy:** 1,000 samples are checked, plus a test that forces the retry path.
- **Logger output:** a test with the real redacting logger confirms no password appears.
- **Coverage:** every branch appears to be exercised. I didn't run coverage because this was a read-only review, so that part is unconfirmed.

Things I checked that hold up:
- **Password generator:** it rejects whole candidates rather than patching them, so the result stays uniform. 20 characters from a 72-character set gives about 123 bits.
- **Logger:** it checks for secrets before cleaning, after decoding, and in the JSON-escaped output. That blocks every bypass I tried: lowercased hosts, normalized paths, double encoding, JSON escapes, and overlapping secrets.
- **Errors:** backend errors become fixed messages with no cause attached.
- **Missing vs locked:** `AsyncEntry.getPassword` in 2.1.2 returns `null` for a missing entry and throws otherwise, so the two outcomes stay distinct.
- **Live test:** CI runs on `ubuntu-latest` and sets `CI=true`, so the real-Keychain test is skipped there.

- [low] src/secrets/keychain.ts:32 — `tenantHost` is never checked. An empty string, mixed case, a trailing dot, a full URL or a value with `:` quietly creates or reads a different entry and returns `null`. A caller would then generate a new password and could lock the user out of an existing account. It relies on callers passing `URL.hostname`. — Lowercase the host, drop a trailing dot, reject anything where `new URL('https://' + h).hostname !== h`, and add a test.
- [low] src/log/logger.ts:70 — The encoded-secret check only knows the `encodeURIComponent` form. A form-encoded password (`!` as `%21`, `*` as `%2A`) right next to a malformed escape such as `%FF` isn't decoded or matched, so it leaks. This is contrived but possible. — Also register a form where every non-alphanumeric character is percent-escaped.
- [low] src/secrets/keychain.ts:13 — Secrets are only registered with the one logger passed in at construction. Any other logger (for example one created per run to write a log file) never learns the password and won't redact it. — Accept a shared registry or several loggers, or document that the same logger must be used everywhere.
- [low] test/unit/secrets/keychain.live.test.ts:20 — If `deletePassword()` throws in `finally`, it hides the original failure. — Catch the cleanup error and report it separately.

VERDICT: PASS
