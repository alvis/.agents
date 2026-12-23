# NAM-CORE-04: Units and Point-in-Time Names

## Intent

Durations and measured values MUST carry a unit suffix (`timeoutMs`, `intervalSeconds`, `sizeBytes`). Bare numeric names like `timeout` or `delay` hide the unit and invite conversion bugs.

A point in time MUST end in `At` or `Until`. The form records what the value promises, so a reader knows whether it holds an observed event, a planned one, or only the end of a wait or state:

- **Past participle + `At`** for a time recorded when the event happens. It stays null until then (`createdAt`, `canceledAt`, `startedAt`, `sentAt`).
- **Third-person verb + `s` + `At`** for a time set ahead, either planned or computed (`trialEndsAt`, `expiresAt`, `startsAt`, `retriesAt`, `wakesAt`).
- **Action or state + `Until`** for a time set ahead that something waits for or lasts to (`deferUntil`, `holdUntil`, `validUntil`). It says nothing happens before that time, or that the state holds up to it, not that an event happens at it.

Between the two planned forms, use `<verb>sAt` when the event is scheduled for that time, even if it runs late. Use `Until` when the time is only the earliest the event can happen, or the end of a state: a queue holds a call `deferUntil` a time and delivers it at some point after, so `deliversAt` is wrong.

Choose the form by what the value promises, not by whether the time has passed. A planned time keeps its verb + `s` name after it passes: `expiresAt` still names the expiry once it is in the past.

## Fix

```typescript
// durations and measured values include unit suffixes
const connectionTimeoutMs = 5000;
const sessionDurationMinutes = 30;
const maxFileSizeBytes = 10 * 1024 * 1024;

// recorded when the event happens; null until then
const createdAt = new Date();
let canceledAt: Date | null = null;

// set ahead as a planned or computed time
const expiresAt = new Date(Date.now() + ttlMs);
const retriesAt = new Date(failedAt.getTime() + retryDelayMs);

// set ahead as the end of a wait; delivery may come later
const deferUntil = new Date(Date.now() + deferralMs);
```

### Allowed Forms

| Form | Meaning | Examples |
|---|---|---|
| `<pastParticiple>At` | Recorded when the event happens | `createdAt`, `canceledAt`, `startedAt`, `sentAt` |
| `<verb>sAt` | Set ahead as a planned or computed time | `trialEndsAt`, `expiresAt`, `startsAt`, `retriesAt`, `wakesAt` |
| `<adjective>At` | Becomes that state at a planned time; counts as the planned form | `dueAt`, `staleAt` |
| `<actionOrState>Until` | Set ahead as the end of a wait or a state; what follows may come later | `deferUntil`, `holdUntil`, `validUntil` |
| `next<Noun>At` with `last<PastParticiple>At` | Next run of a recurring schedule, paired with the last run that happened | `nextSyncAt` with `lastSyncedAt` |

### Compliant and Non-Compliant Names

| ❌ Non-compliant | ✅ Compliant | Why |
|---|---|---|
| `expireAt`, `retryAt`, `wakeAt`, `cancelAt`, `publishAt` | `expiresAt`, `retriesAt`, `wakesAt`, `cancelsAt`, `publishesAt` | Bare-verb form is not allowed; a planned time uses verb + `s` |
| `deliversAt` for the time a queue holds a call to | `deferUntil` | The call is not delivered before it, and may be delivered later |
| `trialEnd`, `expiry` | `trialEndsAt`, `expiresAt` | A noun form does not say it names a point in time |
| `trialEndsOn`, `renewalDate`, `dueDate` | `trialEndsAt`, `renewsAt`, `dueAt` | A value that is only a calendar date is still a point in time and takes the same forms; there is no `On` suffix |
| `time`, `timestamp`, `startTime`, `lastModified` | `createdAt`, `startedAt`, `startsAt`, `updatedAt` | Name the event, then end in `At` |
| `cancelledAt` | `canceledAt` | Use US spelling |
| `updatesAt` beside `updatedAt` | `updatedAt` alone | Look-alike pairs on one record are misread |
| `timeout`, `delay`, `duration` | `timeoutMs`, `retryDelaySeconds`, `durationMs` | A duration carries its unit |

## Edge Cases

- A planned/actual pair on one record is allowed when it tracks the same event (`startsAt` for the plan, `startedAt` for when it happened). Do not otherwise put look-alike pairs such as `updatesAt` and `updatedAt` on one record.
- A vendor's own field names (Stripe's `cancel_at`, `trial_end`) appear only where its payload is unpacked, and are converted to these names there. Nothing past that point carries the vendor spelling.
- Name one boundary once: do not put `validUntil` beside `expiresAt` for the same moment.
- `*At` and `*Until` never name a duration; a span between two times is a duration with a unit (`gracePeriodSeconds`).
- When existing code matches prior violation patterns such as ❌ `const timeout = 5000` or ❌ `expireAt`, refactor before adding new behavior.

## Related

NAM-CORE-01, NAM-CORE-02, NAM-CORE-03
