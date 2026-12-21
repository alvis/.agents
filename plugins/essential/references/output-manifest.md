# Output manifest and the work-Markdown size rule

Read this when returning an artifact-writing skill's manifest, or when writing any Markdown into a work the state root.

Every artifact-writing skill returns explicit final paths it generated or materially rewrote:

Name generated artifacts under [naming.md](naming.md), including temporary user-facing review files.

<report>

```yaml
generated_files:
  - /absolute/path/to/file.md
```

</report>

Writers finish all files and links before returning the manifest. No verification pass runs over the result: the size rule is an obligation each writer observes as it writes, because the writer already knows the byte size of the file it just produced.

Every `.md` or `.mdcx` file a writer creates inside the resolved target workspace's state root stays at or under 16,384 bytes, the value in [`document-limit.json`](../scripts/document-limit.json). The limit is soft: no write is ever refused for size. A write that leaves a document past it succeeds with a `warning=` on its status line ([state-tools.md](state-tools.md)) naming the size and what shrinks that kind of document, because refusing a record of what happened stops state from being recorded at all. Below the limit, 12,288 bytes is authoring guidance only: crossing it is a prompt to consider whether the file has grown two subjects, never on its own a reason to split.

What shrinks each kind of document, the same text the warning carries; one call's warnings are joined by ` | `:

| Document | Past the limit |
| --- | --- |
| Global `<state-root>/overview.mdcx`, which never splits | Check stale streams for forgotten updates, such as merged pull requests, so they complete and archive; archive completed streams; park abandoned streams with state_stream park ([stale streams](../directions/stale-streams.md)) |
| Review area under `reviews/` | Close or condense fixed and skipped findings, or split the area |
| Discovery ledger | Condense resolved rows into one summary row pointing at the saved brief |
| Stream charter `goal.mdcx` or plan `plan.mdcx` | Condense its sections without changing what they commit to |
| Agent memory | Archive stale claims or move detail to `topics/`; one warning at most: the line one when it is over the line limit in [the memory template](../templates/memory.md), otherwise the byte one |
| Journal segment, after a call of only new events | Send fewer events per call |
| Journal segment, after a call that adds events and edits earlier ones | Send new events in a call of their own, which rolls them into a segment |
| Journal segment, after a call that only edits events | Shorten what the call writes to its events |
| Evidence segment | Shorten the evidence or move its detail to an artifact it cites |
| Any other document | Move content to a child document under `state/` |

Journal and evidence segments roll at the limit into a new numbered one ([state-format.md](state-format.md)). A call that only adds events and would leave its journal past the limit moves them together into the next segment, even when they overflow it, with the warning; a call that also edits earlier events never rolls. Evidence rolls per node: a node that does not fit opens the next segment, so only a node larger than the limit by itself leaves a segment past it.

Four documents are exempt and never warn at any size, because each must keep one entry per item: a stream's task registry `works/<id>/state.mdcx`, and `archive/<id>/state.mdcx` once retired, which keeps one entry for every task, with new evidence going to numbered `state/<NNN>-evidence.mdcx` segments; `state/working.mdcx`, which is scratch working memory rather than a delivered artifact; and the root `<state-root>/journals.mdcx` and `<state-root>/backlogs.mdcx`, each of which retains one line for every completed workstream or backlog item. Detailed retrospectives and backlog item files stay subject to the limit, and so does the overview, which warns once it passes the limit and has no ceiling.

Two limits bound one call, not a file, and stay hard: at most 100 ops and 262,144 bytes of ops per `state_update` call. A real handover writes a few dozen ops and the largest stream's whole registry is about 73 KB, so a legitimate call never nears them; they keep one call from making the server parse an unbounded input. A call over either is refused, because the caller can always resend it in parts.

The rule does not apply outside the state root; the only separate limit is the 2,000-byte injection limit for Essential's `hooks/ALLAGENT.md`, `hooks/MAINAGENT.md`, and `hooks/SUBAGENT.md`.

[`scripts/check-markdown-size`](../scripts/check-markdown-size) reports an eligible file over the limit as status `warn` with exit 0, and skips the four exempt documents.

The plan presented to the user has no size limit and undergoes no length check. Its immutable approval evidence is stored as non-Markdown text. [Approved-plan persistence](../directions/approve-plan.md) projects the confirmed content into bounded canonical Markdown and records the approval before judging the projections; a `goal.mdcx` or `plan.mdcx` projection over the limit is reported as a warning, never a refusal, and the agent may condense its wording under the same approval. Never truncate or automatically split it.

Other files that would exceed 16,384 bytes are best split as they are written: the original path remains a concise overview linking its lowercase children, each child carrying one coherent subject. Split at the seam, not at the byte count.

No mechanical limit is not a licence to pad. This is the general length rule for every written artifact, and the one place it is defined: everywhere that rule does not reach — `docs/**`, READMEs, and any report or review artifact written outside the state root — match length to what the task needs, covering the substance and adding no filler sections, redundant summaries, or boilerplate. A document is the right length when removing a section would change what a reader does. Authoring standards may add their own limits on top; none of them restates this rule.

