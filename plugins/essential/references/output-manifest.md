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

Every `.md` or `.mdcx` file a writer creates inside the resolved target workspace's state root stays at or under 16,384 bytes. `state/working.mdcx` is excluded — it is scratch working memory, not a delivered artifact. The root `<state-root>/journals.mdcx` and `<state-root>/backlogs.mdcx` are also excluded because each complete index must retain one line for every completed workstream or backlog item, and so is each stream's task registry `works/<id>/state.mdcx`, because it must keep one entry for every task (new evidence goes to numbered `state/<NNN>-evidence.mdcx` segments that stay under the limit, see [state-format.md](state-format.md)); detailed retrospectives and backlog item files remain subject to the limit. For the global `<state-root>/overview.mdcx` the limit is soft, because it never splits: a write past it succeeds with a `warning=` on its status line, and [checking stale streams](../directions/stale-streams.md), archiving completed streams, and parking abandoned ones bring it back under; only four times the limit, the bound on what one write makes the server parse, refuses. Below the 16,384-byte limit, 12,288 bytes is authoring guidance only: crossing it is a prompt to consider whether the file has grown two subjects, never on its own a reason to split. The rule does not apply outside the state root; the only separate limit is the 2,000-byte injection limit for Essential's `hooks/ALLAGENT.md`, `hooks/MAINAGENT.md`, and `hooks/SUBAGENT.md`.

The plan presented to the user has no size limit and undergoes no length check. Its immutable approval evidence is stored as non-Markdown text. [Approved-plan persistence](../directions/approve-plan.md) projects the confirmed content into bounded canonical Markdown and records the approval before judging the projections; a `goal.mdcx` or `plan.mdcx` projection over the limit is a finding the agent repairs by condensing its wording under the same approval, and cutting anything the plan commits to needs a revised approved plan. Never truncate or automatically split it.

Other files that would exceed 16,384 bytes are split as they are written: the original path remains a concise overview linking its lowercase children, each child carrying one coherent subject. Split at the seam, not at the byte count.

No mechanical limit is not a licence to pad. This is the general length rule for every written artifact, and the one place it is defined: everywhere that rule does not reach — `docs/**`, READMEs, and any report or review artifact written outside the state root — match length to what the task needs, covering the substance and adding no filler sections, redundant summaries, or boilerplate. A document is the right length when removing a section would change what a reader does. Authoring standards may add their own limits on top; none of them restates this rule.

