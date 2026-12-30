# Universal: Violation Scan

Any single violation blocks submission by default. Protocol: `essential:directions/standards.md`. During linting, fix only mechanical corrections — formatting, naming, documentation, casing, import ordering, field/function reordering; report without fixing anything that would add logic, change control flow, introduce runtime validation, or alter program behavior.

## Quick Scan

- DO NOT introduce one-off architecture styles that conflict with nearby established patterns [`GEN-CONS-01`]
- DO NOT use British spelling in code [`GEN-CONS-02`] (→ TYP-CORE-06)
- DO NOT retain unnecessary complexity or prioritize terseness over clarity when a concrete clearer alternative preserves supported behavior; confirm against the [rule guide](rules/gen-cons-03.md), not syntax or branch counts [`GEN-CONS-03`]
- DO NOT replace declarative defaults with conditional imperative logic [`GEN-CONS-04`]
- DO NOT mix unrelated concerns in one function or module [`GEN-DESN-01`] (→ FUNC-ARCH-01)
- DO NOT duplicate logic that should be extracted [`GEN-DESN-02`]
- DO NOT add wrappers that provide no behavioral value [`GEN-DESN-03`] (→ FUNC-ARCH-03)
- DO NOT keep symbols with no consumer — pre-scan with `fallow dead-code --production`, then deep-dive each candidate case by case [`GEN-DESN-04`]
- DO NOT add a helper or package before checking, in [reuse order](rules/gen-desn-05.md), native APIs every declared engine and target supports, existing helpers, and the dependency tree; never import an undeclared transitive dependency or add a second library for one job [`GEN-DESN-05`]
- DO NOT put a provider's product plan, tier, price, or plan limit anywhere in the codebase, restrict an integration by a guessed plan, or control its behavior, such as its capabilities or request rate, through environment variables instead of configuration; confirm against the [rule guide](rules/gen-desn-06.md) [`GEN-DESN-06`]
- DO NOT add suppression comments without approval, such as `// @ts-ignore` or `/* eslint-disable */` [`GEN-SAFE-01`] (→ TYP-CORE-04)
- DO NOT patch symptoms instead of fixing root cause, such as `catch { return }` that hides failures [`GEN-SAFE-02`]
- DO NOT omit validation at a real trust boundary or revalidate a closed first-party producer postcondition whose exact producer test exists and supported execution cannot realistically invalidate independently [`GEN-SAFE-03`]
- DO NOT add, test, or request handling for a failure that is merely possible; handle external availability, attacker-timed races, irreversible loss, and races that meet the [occurrence bar](rules/gen-safe-04.md) [`GEN-SAFE-04`]
- DO NOT optimize without profiling and matched before/after measurements, retain added complexity below the [minimum gain](rules/gen-scal-01.md), or continue past the stopping point without user direction [`GEN-SCAL-01`]
- DO NOT use linear array scans in hot paths when collection size can grow large, such as `users.find((u)=>u.id===id)` on hundreds+ entries [`GEN-SCAL-02`]
- DO NOT skip explicit risk and uncertainty checks for complex changes, or turn a risk they surface into work before it passes `GEN-SAFE-04` [`GEN-SCAL-03`]

## Rule Matrix

| Rule ID | Violation | Bad Examples |
|---|---|---|
| `GEN-CONS-01` | Local architecture pattern is ignored | `class ProductManager {}` in an area using service/DI patterns |
| `GEN-CONS-02` | British spelling appears in code | `const colour = "red"`; `interface ColourConfig {` |
| `GEN-CONS-03` | Unnecessary complexity or terseness obscures clearer equivalent code | Redundant guarded assignments; repetitive branches; opaque nested expressions |
| `GEN-CONS-04` | Declarative default replaced with conditional logic | `if (x !== undefined) { headers['Key'] ??= 'value'; }` replacing spread default; `let t; if (...) {...} else { t = 3000; }` replacing `?? 3000` |
| `GEN-DESN-01` | Function/module has mixed concerns | `function saveAndNotify(){ saveUser(); sendEmail(); }` |
| `GEN-DESN-02` | Duplicate logic not extracted | `const y=a+b; const z=a+b`; `function calculateUserDiscount(user: User): number {` |
| `GEN-DESN-03` | Wrapper adds no behavioral value | `return repo.findById(id)`; `function getUser(id: string): Promise<User> {` |
| `GEN-DESN-04` | Symbol has no consumer (dead code) | `export const INLINE_PATTERNS = /.../` with no caller; `const logo = '...'` read by no code |
| `GEN-DESN-05` | Helper or package added before reuse | `import dayjs from 'dayjs'` when every declared target ships `Temporal`; `import debug from 'debug'` undeclared in the package's manifest; `picomatch` added beside `globby` |
| `GEN-DESN-06` | Provider plan encoded, integration limited by plan, or its behavior controlled by an environment variable | `const FREE_TIER_REQUESTS_PER_MINUTE = 60`; `if (plan === 'pro') enableBatch()`; `// batch needs the Pro plan`; `process.env.GEOCODER_REQUESTS_PER_MINUTE` |
| `GEN-SAFE-01` | Suppression comment used without approval | `// @ts-ignore`; `// @ts-ignore - types are broken here` |
| `GEN-SAFE-02` | Symptom patched, root cause unresolved | `catch { return }` |
| `GEN-SAFE-03` | Trust-boundary validation is missing or redundant | `const id = input.id` when `input: unknown`; `validateResult(await closedInternal.run())` despite an exact producer test |
| `GEN-SAFE-04` | Merely possible failure handled | Re-fetching a key in case it is retired during a millisecond decrypt; queueing a webhook in case it arrives before our own save of the API response's resource ID |
| `GEN-SCAL-01` | Missing measurements, unjustified complexity, or ignored stop | Keeping a cache after measuring only the baseline |
| `GEN-SCAL-02` | Non-scalable lookup in hot path | `users.find((u)=>u.id===id)` |
| `GEN-SCAL-03` | No explicit risk/uncertainty check | `deployChange(); // no risk checklist, no rollback plan` |
