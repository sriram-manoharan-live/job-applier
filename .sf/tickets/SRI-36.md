# SRI-36: Label matcher with a synonym table and a deterministic option matcher

Depends on SRI-32, which is merged. This ticket uses `normalizeQuestionKey` and `Profile` from
`src/profile/`. It blocks SRI-44 (field primitives) and SRI-47 (needs-input flow). Scope refs are R11
and Q2. The matcher is pure: it uses no browser, no fs and no network. Everything it returns is
deterministic, and when it is unsure it returns a non-match instead of a guess.

## Files (`src/fill/match/`, replacing `src/fill/.gitkeep`)

### Data (JSON, imported with `with { type: 'json' }`, the same way as `src/version.ts`)
- `data/synonyms.json` maps profile paths to label variants:
  `[{ "path": "person.firstName", "labels": ["first name", "given name", "legal first name", …] }, …]`.
  It covers these paths:
  - `person.firstName` and `person.lastName`
  - `preferredName` and `pronouns`
  - `contact.email`, `contact.phone` and `phoneType`
  - `address.line1`, `address.line2`, `address.city`, `address.state`, `address.postalCode` and
    `address.country`
  - `location`
  - `links.linkedin`, `links.github` and `links.website` (also "portfolio", "personal website")
  - `workAuthorization.authorizedUS` and `workAuthorization.requiresSponsorship` (with variants
    such as "are you legally authorized to work in the us", "will you now or in the future require
    sponsorship …")
  - `voluntary.gender`, `voluntary.race`, `voluntary.hispanicLatino`, `voluntary.veteran` and
    `voluntary.disability`
  - `gpa`

  The labels are stored readable. They are normalized when the index is built, so an entry written
  as "Are you legally authorized to work in the U.S.?" works.
- `data/option-classes.json` holds the equivalence classes as `{ "kind", "members": [...] }`:
  - `decline`: "Decline to self-identify", "I don't wish to answer", "Prefer not to say", "I prefer
    not to answer", "Decline to answer", "I do not wish to self-identify", "Choose not to disclose", …
  - `boolean`: `yes` = yes / y / true, and `no` = no / n / false.
  - `gender`: male / man, and female / woman.
  - `country`: a curated list of countries, each with its name, ISO alpha-2 code, alpha-3 code and
    common aliases (for example "United States", "US", "USA", "United States of America").
  - `state`: the 50 US states plus DC, each as a name and its USPS code.

### `tables.ts`
- It validates the JSON with zod when the module loads. A bad data file fails loudly.
- `buildSynonymIndex(entries)` returns a `Map<normalizedLabel, Set<path>>`. A variant listed under
  two paths stays in the index as a conflict, and a lookup of that variant returns `ambiguous`.
- `buildOptionClasses(classes)` returns the normalized classes.
- `mergeSynonyms(base, extra)` and `mergeOptionClasses(base, extra)` return new tables and never
  mutate the defaults. This is how drivers extend the tables (R11: "drivers can extend them"). They
  pass the merged tables through an optional `tables` argument.
- `defaultTables` is exported.

### `question.ts`: `matchQuestion(label, profile, tables = defaultTables)`
The return type is
`{ kind: 'path', path } | { kind: 'answer', answerKey } | { kind: 'unknown' } | { kind: 'ambiguous', candidates }`.
1. `key = normalizeQuestionKey(label)`. An empty key returns `unknown`.
2. Look up the synonym index by **exact** normalized key. There is no substring or fuzzy matching:
   "Preferred first name" must not map to `person.firstName`. If one path matches and the profile
   has a value at that path (not `undefined` and not an empty string), return `{path}`. If several
   paths match, return `ambiguous`.
3. If no path matched, or the path's value is missing, fall back to `profile.answers`. First try an
   exact hit on `answers[key]`. Then compare each stored key normalized the same way, with camelCase
   split first ("howDidYouHear" → "how did you hear"), because the real dummy profile has camelCase
   keys (SRI-32 plan). One hit returns `{answerKey: <the stored key>}`. Several distinct stored keys
   that normalize to the same key return `ambiguous`.
4. Otherwise return `unknown`.

`getProfileValue(profile, path)` is a small exported helper for dotted paths, so callers can read
the value after a `path` match.

### `option.ts`: `matchOption(value, options, { domain?, tables? })`
- `value` is `string | boolean`. A boolean becomes "yes"/"no" before matching. `options` is a
  `readonly string[]`.
- The result is `{ kind: 'option', option, index } | { kind: 'ambiguous', candidates } |
  { kind: 'none' }`.
- **Tier 1** is exact normalized equality. One hit returns that option. More than one hit (for
  example duplicate labels) returns `ambiguous`.
- **Tier 2** uses the equivalence classes. It collects every class that contains the normalized
  value, from the kinds that are active (see below). An option is a candidate if its normalized text
  is a member of one of those classes. Exactly one candidate returns it, more than one returns
  `ambiguous`, and zero returns `none`.
- **Domain guard**: the `country` and `state` classes are used only when the caller passes
  `domain: 'country' | 'state'`. Two-letter codes collide with words: "NO" is Norway and also "no",
  and "IN", "OR" and "ME" are states. Without the guard, "Norway" against ["Yes","No"] would pick
  "No". By default the active kinds are `decline`, `boolean` and `gender`. SRI-44 passes the domain
  when the matched path is `address.country` or `address.state`.
- The function never scores or ranks matches.

### `index.ts`
A barrel that exports `matchQuestion`, `matchOption`, `getProfileValue`, the merge and build helpers,
`defaultTables` and the types.

## Tests (`test/unit/fill/match/*.test.ts`)
- A profile builder reuses `test/unit/profile/fixture.ts` and fills in every optional path that has
  a synonym, using PII-safe values (`example.com`, 555 numbers, no street type).
- **AC1, table-driven**:
  - Each `synonyms.json` entry × each label → `matchQuestion` returns `{path}`. A raw-casing and
    punctuated variant of the label (`Label *`, `LABEL?`) is checked too.
  - Each option class × each ordered pair of members (a, b) → `matchOption(a, [distractor, b])`
    returns b. Country and state pairs are checked with their domain.
  - A guard test asserts that every entry and every class in the JSON is iterated, by counting.
- **AC2**: `matchOption('Decline to self-identify', ['Male','Female',"I don't wish to answer"])`
  returns index 2.
- **AC3**: two class members as options (`['Prefer not to say', "I don't wish to answer"]`) give
  `ambiguous`. Duplicate exact options give `ambiguous`. An unrelated value gives `none`. "Norway"
  against ["Yes","No"] without a domain gives `none`. A synonym variant claimed by two paths (via
  `mergeSynonyms`) gives `ambiguous`.
- **AC4**:
  - An unknown label returns `{answerKey}` when `answers[normalizedKey]` is present.
  - The camelCase key fallback works.
  - Colliding stored keys give `ambiguous`.
  - A missing answer gives `unknown`, and an empty label gives `unknown`.
  - A synonym path whose profile value is absent (no `links.github`) falls back to answers, or
    gives `unknown`.
- Booleans: `true` → "Yes", `false` → "No"; and "Y" → "Yes".
- The merge helpers do not mutate the defaults. Invalid data passed to the validators throws.
- **AC5**: 100% per-file coverage. `npm run check` must pass (typecheck, lint and coverage), and the
  PII scan must stay green on the new JSON and tests.

## Risks
- **Over-matching.** Exact normalized matching only. The domain guard covers codes. Every tie returns
  `ambiguous`. The tests pin the cases that are dangerous.
- **Under-matching** (real ATS labels such as "First Name (Legal)"). This is the safe direction: the
  question goes to needs-input (R12). Drivers extend the tables, and live QA adds variants.
- **camelCase answer keys** from the existing dummy profile. They are handled by a lookup-only
  normalization, and the stored keys are never rewritten (that stays consistent with SRI-32).
- **Data-file PII scan**: country and state names are public data, not PII. If a scanner rule trips
  on them, use the existing `.pii-allowlist` mechanism, scoped to the data file.
- **Boolean profile values** for `workAuthorization.*` are returned by path. Turning them into the
  "Yes"/"No" option is `matchOption`'s boolean folding. SRI-44 wires the two together.
