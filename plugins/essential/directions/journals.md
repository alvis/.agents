# Preserve completed work

<purpose>
Use this after [completion evidence](stream-completion.md) is recorded, and when [parking](retirement.md#parking-idle-streams) a stream. Every stream that reaches `archive/` gets a retrospective, so `journals.mdcx` indexes all of them. Retrospectives describe finished or parked work; [the singular event journal](../references/state-format.md#reading-state-and-definition-changes) records execution transitions. Neither replaces the other.
</purpose>

## Author the retrospective

<retrospective>
Stage a regular UTF-8 file from [the retrospective template](../templates/state/journals/retrospective.mdcx), replacing every `{{…}}` placeholder. Record the delivered outcome, starting context, material changes and decisions, deviations, revision-bound validation, landing evidence, and owned follow-ups. Omit optional sections with no substantive content. Link authoritative decisions and durable artifacts instead of copying their contracts; use stable PR, commit, and document references that survive work-directory archival.

The front matter's `workId`, `domain`, `started`, `completed`, and `summary` identify the workstream, its primary codebase domain, start date, completion timestamp, and one-line outcome summary. Reuse an established domain where it fits; name it using [the slug convention](../references/naming.md#slugs). Use the completion timestamp recorded in the receipt, never the publication time. `outcome` is `completed`, the default when omitted, or `parked`; a parked stream's `completed` is the time it was parked, and its retrospective records why it stopped where landing evidence would go. A parked entry stays out of the overview's `Recently landed`, since nothing landed. `summary` is a single-line scalar; double-quoted strings use JSON-compatible escaping. A retrospective is historical context, never current validity or a substitute for the completion receipt.
</retrospective>

## Publish under the held lease

<publish>
Call `state_stream` `publish` with the staged file's text or absolute path as `retrospective` ([state-tools.md](../references/state-tools.md#state_stream) owns the action's inputs, statuses, and reply). The server publishes under this session's lease, so no token appears in the call.

The action publishes the owned retrospective and rebuilds [the complete domain index and recent-history view](../references/overviews.md#completed-work-history); its reply names each file it wrote, as [state-tools.md](../references/state-tools.md#state_stream) describes. It reads existing retrospectives, not archived workstream directories. It leaves the overview's authored preamble, active stream rows, and pending questions intact. Completion and takeover use this same path; handover preserves its output.

An invalid lease, unsafe path, ambiguous overview section, malformed existing retrospective, or conflicting date/domain for an existing Work ID stops publication without discarding history. Resend the same input after an interrupted publication, from the session that holds the lease: the detailed record is written first, so the index and recent view recover without creating another record. Preserve a conflicting record and report it rather than selecting a new filename.

Append the completion/publication event to the stream's singular journal, reconcile the affected tables and owned overview row, then [acknowledge the checkpoint](checkpoint.md). Publication is complete only when all three destinations agree. Preserve the retrospective and index when [retiring the stream](retirement.md); neither depends on retaining a live overview row.

<IMPORTANT>
This layout applies to new completions. Do not backfill existing completed or archived streams without an explicit migration request. A plural work-local `state/journals.md` is not a supported retrospective destination; preserve an existing file until an explicitly authorized migration has carried its content to the project history.
</IMPORTANT>
</publish>
