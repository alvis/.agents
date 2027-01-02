# Naming: Compliant Code Patterns

## Key Principles

- Names must communicate domain intent at point-of-use; avoid vague placeholders like `data`, `temp`, `value`
- Enforce canonical casing: `camelCase` for functions/variables, `PascalCase` for types/classes, `UPPER_SNAKE_CASE` for exported constants
- Use only abbreviations allowlisted by [NAM-CORE-03](rules/nam-core-03.md).
- Functions start with verbs that communicate their actual action and effects
- Booleans use `is*`, `has*`, `can*`, `should*` prefixes
- Collections use plural names; maps use `*By*` or `*To*` naming
- No legacy type prefixes (`I`, `T`, `E`)
- Filenames must not repeat words from parent directories; domain-derived basenames and collision-safe nesting follow `standard:file-structure`
- Class companion types use `<Class>Params` / `<Class>Config` / `<Class>Dependencies`; capability fields use explicit action phrases; `#private` fields on the class mirror the capability name 1:1

## Core Rules Summary

### Core Naming (NAM-CORE)

- **NAM-CORE-01**: Names communicate domain intent at point-of-use; prefer explicit subject + role/action over placeholders. An idempotency key is `idempotencyKey`; a key made only for cache lookup is `cacheKey`.
- **NAM-CORE-02**: Canonical casing by symbol type: `camelCase` for functions/variables, `PascalCase` for types/classes, `UPPER_SNAKE_CASE` for exported global constants.
- **NAM-CORE-03**: Use the [canonical abbreviation allowlist](rules/nam-core-03.md); names must remain meaningful in context.
- **NAM-CORE-04**: Durations and measured values include unit suffixes (`retryDelayMS`, `intervalS`, `sizeBytes`); a time unit is written `NS`, `US`, `MS`, `S`, `M` (minutes), `H`, `D` or `W`, in lower case in snake_case, never `Seconds` or `Ms`. `ttl` and `timeout` are settled as seconds and take a suffix only in another unit (`timeoutMS`). Every point in time, including a calendar date, takes one of these forms: past participle + `At` for a time recorded when the event happens (`createdAt`, `canceledAt`), verb + `s` + `At` for an event set ahead (`expiresAt`, `trialEndsAt`), or action or state + `Until` for the end of a wait or state, after which the next event may come later (`deferUntil`, `validUntil`). An adjective state counts as planned (`dueAt`), and a recurring schedule pairs `next<Noun>At` with `last<PastParticiple>At` (`nextSyncAt`, `lastSyncedAt`). Bare-verb (`expireAt`) and noun (`trialEnd`) forms are not allowed.
- **NAM-CORE-05**: Filenames must not repeat a word already expressed by the parent directory. When inside a typed directory, omit the type suffix (`services/user.ts`, not `services/user-service.ts`); use `standard:file-structure` for domain-vs-export naming and collision-safe nesting.

### Function Naming (NAM-FUNC)

- **NAM-FUNC-01**: Functions start with verbs and clearly encode action.
- **NAM-FUNC-02**: Async/promise-returning functions use explicit operation verbs (`fetch`, `load`, `save`, `set`) and do not masquerade as pure local computation.
- **NAM-FUNC-03**: `createX` for one-off creation; `xFactory` only for reusable/stateful factories.

### Type Naming (NAM-TYPE)

- **NAM-TYPE-01**: No `I`, `T`, `E` legacy type prefixes.
- **NAM-TYPE-02**: Use canonical parameter vocabulary: `params`, `query`, `input`, `options`, `data`, `config`, `context`, `details`, `logger`, `id`. For class constructors, `params` (capability injection) and `config` (durable structural settings) are both canonical. (→ `FUNC-SIGN-03`)
- **NAM-TYPE-03**: Class companion types use `<Class>Params` / `<Class>Config` / `<Class>Dependencies`; capability fields are explicit action phrases; `#private` fields mirror capability names 1:1.

```typescript
// ✅ GOOD
interface SearchIndexDependencies {
  tokenizeSearchQuery(query: string): readonly string[];
}
class SearchIndex {
  readonly #tokenizeSearchQuery: SearchIndexDependencies['tokenizeSearchQuery'];
}

// ❌ BAD
interface SearchIndexDeps { tokenize(query: string): readonly string[]; }
class SearchIndex { readonly #tokenize: SearchIndexDeps['tokenize']; }
```

### Data Naming (NAM-DATA)

- **NAM-DATA-01**: Singular for single entities (`user`, `config`); plural for collections (`users`, `settings`).
- **NAM-DATA-02**: Maps use `*By*` or `*To*` naming to express lookup relationship.
- **NAM-DATA-03**: Booleans use `is*`, `has*`, `can*`, or `should*` prefixes.
- **NAM-DATA-04**: Descriptive iteration identifiers (`user`, `product`, `item`); single-letter only for tiny index loops.

## Patterns

### Casing by Symbol Type

| Symbol Type | Casing | Example |
|---|---|---|
| Functions, methods, variables, local constants | `camelCase` | `getUserById`, `isActive` |
| Types, interfaces, classes, enums | `PascalCase` | `UserService`, `AuthConfig` |
| Exported global constants | `UPPER_SNAKE_CASE` | `MAX_RETRY_COUNT` |

### Boolean Prefix Guide

| Prefix | Usage |
|---|---|
| `is*` | State or identity check (`isActive`, `isValid`) |
| `has*` | Presence or ownership check (`hasPermission`, `hasChildren`) |
| `can*` | Capability or permission check (`canEdit`, `canDelete`) |
| `should*` | Conditional logic flag (`shouldRetry`, `shouldCache`) |

## Anti-Patterns

- Generic placeholders with no context (`data`, `temp`, `obj`, `val`) at module/service boundaries.
- Numbered variable names as structure (`user1`, `user2`) instead of arrays/maps.
- Mixed naming models for the same concept in one module.

## Quick Decision Tree

1. Naming a function? Choose an action verb first (`NAM-FUNC-01`).
2. Naming collections/maps/booleans? Apply structural conventions (`NAM-DATA-01`, `NAM-DATA-02`, `NAM-DATA-03`).
3. Naming a point in time? Recorded when it happens → `<pastParticiple>At`; event set ahead → `<verb>sAt`, or `<adjective>At` for a state it enters (`dueAt`); end of a wait or state, with what follows free to come later → `<actionOrState>Until` (`deferUntil`); next run of a recurring schedule → `next<Noun>At` beside `last<PastParticiple>At` (`NAM-CORE-04`).
4. Uncertain? Optimize for explicit domain meaning over brevity (`NAM-CORE-01`).
