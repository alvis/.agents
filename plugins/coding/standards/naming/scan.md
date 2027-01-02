# Naming: Violation Scan

Any single violation blocks submission by default. Protocol: `essential:directions/standards.md`.

> **During linting**: Only apply a rule's fix if it is a mechanical correction — formatting, naming, documentation, casing, import ordering, or field/function reordering. If the fix would add new logic, change control flow, introduce runtime validation, or alter program behavior, report the violation without fixing it.

> **Scanner-backed rules**: `NAM-CORE-03`, `NAM-CORE-04`, and `NAM-TYPE-02` have advisory mechanical scanner support (`plugins/coding/scripts/scanners/`). The scanner surfaces candidates only — always re-verify each hit against the rule guide before flagging.

## Quick Scan

- DO NOT use vague names without context, or other names for `idempotencyKey` and `cacheKey` [`NAM-CORE-01`]
- DO NOT use symbol casing that does not match symbol type [`NAM-CORE-02`]
- DO NOT use non-allowlisted abbreviations [`NAM-CORE-03`]
- DO NOT omit units from durations and measured values, spell a time unit other than `NS`, `US`, `MS`, `S`, `M`, `H`, `D` or `W` (lower case in snake_case), add `S` to `ttl` or `timeout`, which are settled as seconds, leave them bare in another unit, or name a point in time outside the allowed forms: `<pastParticiple>At` (recorded), `<verb>sAt` or `<adjective>At` (planned), `<actionOrState>Until` (end of a wait or state), and `next<Noun>At` with `last<PastParticiple>At` (recurring) [`NAM-CORE-04`]
- DO NOT repeat parent-directory context in a filename; apply `standard:file-structure` for domain-derived basenames and collision-safe nesting [`NAM-CORE-05`]
- DO NOT use singular names for collections [`NAM-DATA-01`]
- DO NOT use map names that hide key-value relationships [`NAM-DATA-02`]
- DO NOT use boolean names without canonical prefixes [`NAM-DATA-03`]
- DO NOT use cryptic iteration variable names [`NAM-DATA-04`]
- DO NOT use noun-only function names [`NAM-FUNC-01`]
- DO NOT hide async behavior in function names [`NAM-FUNC-02`]
- DO NOT use inconsistent factory naming [`NAM-FUNC-03`]
- DO NOT use legacy type prefixes [`NAM-TYPE-01`]
- DO NOT use non-standard parameter names [`NAM-TYPE-02`] (→ `FUNC-SIGN-03`)
- DO NOT use short or generic verbs on capability fields of a class companion contract; companion types must be `<Class>Params` / `<Class>Config` / `<Class>Dependencies` and `#private` fields must mirror capability names 1:1 [`NAM-TYPE-03`]. Bad: `interface SearchIndexDeps { tokenize: …; score: …; record: …; }` — should be `interface SearchIndexDependencies { tokenizeSearchQuery: …; scoreSearchDocument: …; recordSearchMetric: …; }`.

## Rule Matrix

| Rule ID | Violation | Bad Examples |
|---|---|---|
| `NAM-CORE-01` | Name is vague without context | `const data = value`; `data`; `requestKey` |
| `NAM-CORE-02` | Casing does not match symbol type | `const User_Name = "x"`; `user_service` |
| `NAM-CORE-03` | Non-allowlisted abbreviation used | `const usr = getUser()`; `gUsr()` |
| `NAM-CORE-04` | Unit missing from a duration or measured value; time unit not in its short form; `ttl` or `timeout` with an `S` suffix, or bare in another unit than seconds; point in time not in an allowed `*At` or `*Until` form | `const delay = 5000`; `delayMs`; `intervalSeconds`; `retentionDays`; `timeoutS`; `expireAt`; `trialEnd`; `renewalDate`; `startTime` |
| `NAM-CORE-05` | Path-redundant filename | `services/user-service.ts`; `store/token-store.ts` |
| `NAM-DATA-01` | Collections use singular names | `const user = []` |
| `NAM-DATA-02` | Map name hides relationship | `const userMap = new Map()` |
| `NAM-DATA-03` | Boolean missing canonical prefix | `const active = true`; `bIsActive` |
| `NAM-DATA-04` | Iteration variable is cryptic | `for (const x of items) {}` |
| `NAM-FUNC-01` | Function name is noun-only | `function user() {}`; `user()` |
| `NAM-FUNC-02` | Async behavior hidden by naming | `function user(){return fetch()}` |
| `NAM-FUNC-03` | Factory naming is inconsistent | `const createUserFactory = buildUserFactory()` |
| `NAM-TYPE-01` | Legacy type prefixes used | `interface IUser {}`; `IUser` |
| `NAM-TYPE-02` | Parameter names are non-standard | `fn(payload, cfg, extra)` |
| `NAM-TYPE-03` | Class companion type uses abbreviation suffix, capability field uses short/generic verb, or `#field` does not mirror capability name | `interface SearchIndexDeps { tokenize: …; score: …; }`; `class SearchIndex { #tokenize: …; #deps: SearchIndexDependencies; }` |
