# NAM-CORE-04: Units and Point-in-Time Names

## Intent

Durations and measured values MUST carry a unit suffix (`retryDelayMS`, `intervalS`, `sizeBytes`) unless the industry has settled on one unit for that name. A bare `delay` or `duration` hides its unit and invites conversion bugs. A bare `ttl` does not, because a TTL is in seconds everywhere.

Two names have a settled unit, seconds: `ttl` and `timeout`, alone or as the last word of a longer name (`cacheTtl`, `requestTimeout`). In seconds they MUST NOT carry a suffix. In any other unit they MUST carry one (`timeoutMS`). Every other duration is ambiguous and needs its suffix.

A time unit MUST use its short suffix: `NS`, `US`, `MS`, `S`, `M`, `H`, `D` or `W`, in lower case only where the name itself is snake_case. One spelling for each unit keeps the same value from being `delayMs` in one place and `delayMilliseconds` in another. `M` always means minutes. Months and years stay whole words, because their length varies and `M` is taken.

A point in time MUST end in `At` or `Until`. The form records what the value promises, so a reader knows whether it holds an observed event, a planned one, or only the end of a wait or state:

- **Past participle + `At`** for a time recorded when the event happens. It stays null until then (`createdAt`, `canceledAt`, `startedAt`, `sentAt`).
- **Third-person verb + `s` + `At`** for a time set ahead, either planned or computed (`trialEndsAt`, `expiresAt`, `startsAt`, `retriesAt`, `wakesAt`).
- **Action or state + `Until`** for a time set ahead that something waits for or lasts to (`deferUntil`, `holdUntil`, `validUntil`). It says nothing happens before that time, or that the state holds up to it, not that an event happens at it.

Between the two planned forms, use `<verb>sAt` when the event is scheduled for that time, even if it runs late. Use `Until` when the time is only the earliest the event can happen, or the end of a state: a queue holds a call `deferUntil` a time and delivers it at some point after, so `deliversAt` is wrong.

Choose the form by what the value promises, not by whether the time has passed. A planned time keeps its verb + `s` name after it passes: `expiresAt` still names the expiry once it is in the past.

## Fix

```typescript
// durations and measured values include unit suffixes
const retryDelayMS = 500;
const sessionDurationM = 30;
const maxFileSizeBytes = 10 * 1024 * 1024;

// settled unit: always seconds, so no suffix
const ttl = 3600;
const connectionTimeout = 5;

// recorded when the event happens; null until then
const createdAt = new Date();
let canceledAt: Date | null = null;

// set ahead as a planned or computed time
const expiresAt = new Date(Date.now() + ttl * 1000);
const retriesAt = new Date(failedAt.getTime() + retryDelayMS);

// set ahead as the end of a wait; delivery may come later
const deferUntil = new Date(Date.now() + deferralMS);
```

### Time Unit Suffixes

| Unit | camelCase, PascalCase | snake_case | Constant |
|---|---|---|---|
| Nanoseconds | `elapsedNS` | `elapsed_ns` | `CLOCK_STEP_NS` |
| Microseconds | `latencyUS` | `latency_us` | `MAX_JITTER_US` |
| Milliseconds | `retryDelayMS` | `retry_delay_ms` | `POLL_INTERVAL_MS` |
| Seconds | `gracePeriodS` | `grace_period_s` | `HEARTBEAT_INTERVAL_S` |
| Minutes | `sessionDurationM` | `session_duration_m` | `LOCKOUT_PERIOD_M` |
| Hours | `reviewWindowH` | `review_window_h` | `BACKUP_INTERVAL_H` |
| Days | `trialLengthD` | `trial_length_d` | `RETENTION_PERIOD_D` |
| Weeks | `noticePeriodW` | `notice_period_w` | `ROTATION_INTERVAL_W` |
| Seconds, settled name | `timeout`, `cacheTtl` | `timeout`, `cache_ttl` | `DEFAULT_TIMEOUT`, `CACHE_TTL` |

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
| `delay`, `interval`, `duration` | `retryDelayS`, `pollIntervalMS`, `durationMS` | No settled unit, so the name carries it |
| `ttlS`, `timeoutS`, `CACHE_TTL_SECONDS` | `ttl`, `timeout`, `CACHE_TTL` | Seconds is the settled unit; a suffix repeats it |
| `timeout` holding milliseconds | `timeout` in seconds, or `timeoutMS` | Without a suffix it promises seconds |
| `delayMs`, `elapsedNanoseconds`, `sessionMinutes`, `RETENTION_DAYS` | `delayMS`, `elapsedNS`, `sessionDurationM`, `RETENTION_PERIOD_D` | A time unit uses its short suffix |

## Edge Cases

- A planned/actual pair on one record is allowed when it tracks the same event (`startsAt` for the plan, `startedAt` for when it happened). Do not otherwise put look-alike pairs such as `updatesAt` and `updatedAt` on one record.
- A vendor's own field names (Stripe's `cancel_at`, `trial_end`) appear only where its payload is unpacked, and are converted to these names there. Nothing past that point carries the vendor spelling.
- A library's or platform's own duration name (Node's `mtimeMs`, the AWS provider's `visibilityTimeoutSeconds`) keeps its spelling where that API is called or read. So does a name whose form an outside convention fixes, such as a Prometheus metric (`queue_job_duration_seconds`).
- Many JavaScript APIs take a `timeout` option in milliseconds. The option keeps its name, and the value passed to it is converted there (`{ timeout: requestTimeout * 1000 }`) or comes from a name that says so (`{ timeout: requestTimeoutMS }`).
- A rate names what it counts and its period in words (`requestsPerMinute`, `bytesPerSecond`), because the period there is not the unit of a duration.
- A value that carries its own unit takes no suffix, whether by its type (Rust's `Duration`, Python's `timedelta`, `Temporal.Duration`) or in its text (`"30s"`, CSS `200ms`).
- Name one boundary once: do not put `validUntil` beside `expiresAt` for the same moment.
- `*At` and `*Until` never name a duration; a span between two times is a duration with a unit (`gracePeriodS`).
- When existing code matches prior violation patterns such as ❌ `const delay = 5000` or ❌ `expireAt`, refactor before adding new behavior.

## Related

NAM-CORE-01, NAM-CORE-02, NAM-CORE-03
