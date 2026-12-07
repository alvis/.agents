# Backlog

<purpose>
Read this when work surfaces an issue outside its goal, and when that work lands. [Working attitude](../references/working-attitude.md#stay-on-the-goal) owns the focus test; this direction owns where a deferred finding goes and how it leaves.
</purpose>

## Capture

<capture>
When the focus test defers an issue, record it as a backlog item and continue the goal without fixing it. First search for an item that already records it: query the `memory` collection under [local retrieval](../references/local-retrieval.md), which covers `backlogs.mdcx` and `backlogs/`, and when an open item matches, add the new source to that item instead of filing a duplicate. Work the current stream will carry out is a task in its [registry](../references/state-format.md#task-identity-and-tables), never a backlog item; the backlog holds only what no stream is carrying out.

The main agent alone writes the backlog, through `state-write --state-target` under an owned stream's [lease](lease.md); a subagent returns the finding, its location, and evidence instead. Work without a stream that must record a finding first [establishes a stream for that work](establish-work-stream.md), never one for the finding alone, so the finding is triaged when the work lands.
</capture>

## Items and index

<items>
Write each item to `<state-root>/backlogs/backlog-<n>-<slug>.mdcx`, named under [naming](../references/naming.md#documents), from [the template](../templates/state/backlogs/backlog.mdcx), replacing every `{{…}}` placeholder; keep `summary` to one clause of at most 19 words so the dashboard row stays scannable, give `owner` as `unowned` when nobody holds it, and delete the Suggested resolution section when no fix is evident. Take `<n>` as one above the highest number in the index or under `backlogs/`; the writer refuses a number another item already holds. Other streams write the index too, so reread `<state-root>/backlogs.mdcx` immediately before upserting the item's row, shaped as in [the backlogs example](../examples/state/backlogs.mdcx):

```markdown
:: state:backlog-row {path: backlogs/backlog-<n>-<slug>.mdcx} #backlog-<n>
```

A row carries only the link; status, summary, source, owner, and tracker derive from the item file. Sort rows by number, newest first.

| Status | Meaning |
| --- | --- |
| `open` | Deferred; nobody is carrying it out. |
| `filed` | Posted to the issue tracking system; `tracker` holds the link. |
| `adopted` | A stream carries it out as the tasks named in `adoptedBy`. |
| `dropped` | Resolved or obsolete; its `state:backlog-event` entries say why. |

Every status change appends a `state:backlog-event` entry with the next `#history-<n>` ref to the item in the same reconciliation.
</items>

## Adoption

<adoption>
A stream takes on an item through [change control](change-control.md): once the approved revision adds its tasks, set the item `adopted` and name the stream and task refs in `adoptedBy: {workId, tasks}`. The tasks own the work from then on. When those tasks are cancelled without replacement, return the item to `open`.
</adoption>

## After landing

<landing>
Once a stream records [landing evidence](stream-completion.md#completed-requires-landing-evidence), triage the `open` items whose `source` is that stream:

1. Re-examine each item against the current default branch. Set a resolved or obsolete item `dropped`, citing the revision that shows it.
2. Ask the user which remaining items to post, in one multi-select question that follows [questions.md](questions.md). Describe each item in plain language, never by its backlog ID. Skip the question when no item remains. Declined items stay `open` for later adoption. Until the user answers, the stream carries `Blocked on: user — backlog triage`, which holds it from [archival](retirement.md#completion-and-the-debt-rule).
3. File each chosen item in the issue tracking system the work's domain plugin declares in its `<plugin>:directions/WORKFLOW.md`, through that plugin's owning capability. When no domain declares one, ask the user which system to use.
4. Record each returned link in the item's `tracker` and set it `filed`.

A partial filing failure leaves the unfiled items `open` and is reported with the tracker's error; never record a link that was not read back.

<IMPORTANT>
Issue text stands alone. It never names a backlog ID, Work ID, task ID, state-root path, local plan, or other local work state. Restate the item's Finding and Why deferred with repository paths, revisions, and reproduction; never paste its Evidence or history, which may cite local state.
</IMPORTANT>
</landing>
