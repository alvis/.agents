# Checking stale streams for forgotten updates

<purpose>
Read this when an overview write's status line carries `stale=`, or when `essential:doctor`'s `last-progress` repair sends a row whose `lastProgress` is older than `STALE_DAYS` in [ages.ts](../scripts/state-tools/ages.ts). A stale row often means a pull request merged, or an issue closed, without the stream being told. The state tools only name stale rows; they change nothing and move no row, because a tool cannot look at the forge. This check is how a stale stream catches up, and it is what shrinks an overview over its soft limit ([output-manifest.md](../references/output-manifest.md)).
</purpose>

## Gather evidence

<gather>
The main agent dispatches a read-only subagent under [delegate.md](delegate.md): one per stale stream, or one batched subagent for all of them. Its brief names each stream's recorded pull requests, branches, bookmarks, and issues, read from `state.mdcx` and `goal.mdcx` with `state_read`. The subagent checks the forge and returns, with a source for every item:

- each merged pull request, with its merge timestamp and merge revision;
- each closed issue, with how it closed;
- each deleted branch or bookmark.

It writes nothing and infers nothing. A fact it cannot source is returned as unknown, never guessed: an inferred merge would complete a stream on evidence nobody observed.
</gather>

## Record and complete

<record>
Only the main agent writes, under the stream's lease, and every write's `summary` says the stale check found the evidence, so the journal tells a forgotten update from a reported one.

1. For each merged pull request found, plan its merge as an evidence node. When the stream can complete, pass those nodes as the `ops` of the `complete` in step 2, with the pull requests as `pullRequests` when it is `reviewing`, or as `submission` when it was never submitted; otherwise record them with `state_update`, or as the `ops` of the `submit` a finished `planned` or `working` stream takes ([state-tools.md](../references/state-tools.md)).
2. When every [completion gate](stream-completion.md#completed-requires-landing-evidence) then passes, complete the stream without asking: landing evidence, the promotion receipt, and every accepted decision's disposition under [the completion gate](decisions.md#completion-gate). Completing [publishes the retrospective](journals.md) as it does for any completion, and the stream archives on the normal schedule in [retirement.md](retirement.md).
3. When a gate fails, the evidence is ambiguous, or the stream looks abandoned with nothing landed, leave the stream as it is and put the finding in front of the user. An abandoned stream is a [park](retirement.md#parking-idle-streams) candidate, and parking always asks the user.

Phase, `blockedOn`, and history change only through these recorded, evidence-backed steps. Never write a `status` event or redate `lastProgress` to make a stale stream look fresh.
</record>
