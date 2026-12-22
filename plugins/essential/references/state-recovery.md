# Recovering a state call

<purpose>
Read this when a state tool call got no answer, was blocked, or replied that only part of it landed. [state-tools.md](state-tools.md) owns the contract of a call that went through.
</purpose>

## A keyed write without an answer

<resend>
Resend identical arguments with the same key from the same workspace and session, even after a server restart. Changed arguments or scope are refused. A fresh successful write returns `ok`. Both an identical resend and a lookup by replay ID return `already_committed · committed` with `original=` (`ok` or `read_failed`), `replayed` and `historical` for a verified commit, even after later writes. It verifies the original outcome only. Read current state separately.

With a returned `request=<id>`, send only `{"stream":"atlas-billing","replay":"<id>"}` to inspect a keyed outcome. For unkeyed calls only, the same process can retry one blocked lease against unchanged inputs. An absent receipt (`invalid_replay`) proves only that the replay wrote nothing. For absent, evicted, interrupted or unreadable evidence, reconcile the original intent against state and journal before another write.

In advisory mode the keyed writes of a workspace share one owner, so an identical resend recovers a lost reply even after a restart.
</resend>

## A blocked or lost lease

<lease>
After a blocked lease, wait for release and resend the identical keyed request. The server retries only if the staged inputs still match. Never take over another session's lease automatically. For other refusals or changed inputs, reconcile the journal and affected files before issuing a corrected write with a fresh key.

After `lease_lost` on a write that landed in part, run `state_stream` `check` and reconcile the landed changes before any further write. [lease.md](../directions/lease.md) owns whose lease may be taken, and when.
</lease>

## A write or read that finished in part

<partial>
A committed `read_failed` needs only the read repeated. These actions finish what is left when they are resent:

- **`approve-plan`**: the plan is saved and only its journal event is missing. The same plan and source, with any `repaired`, resent, add the event; one written by hand is not recognized and leaves two.
- **`handover`**: resend with `skip` naming the steps the reply says landed.
- **`park`**: after `lease_lost` the `wrote` lines name the files left behind, and a resend journals the park only once. A resend after the commit finishes the move or the release without rewriting, once the root's parking node links the user's approval of that root and `journals.mdcx` lists the parked retrospective.
- **`unpark`**: a resend after a crash between the move and the transaction finds the parked root already in `works/<id>/` and finishes the transaction. After `lease_lost` it journals the unpark only once, and the `wrote` lines name the files left behind.

For any other `partial`, and for `unknown`, reconcile the journal and the affected documents before sending anything.
</partial>

## An interrupted plan save

<plan>
Immutable `artifacts/plan-approvals/<sha256>.txt` and `.json` retain the full approval bytes and first-approval provenance; `projections/<sha256>.txt` retains projected and prior canonical bytes. Authoritative `events/<source-sha256>.json` intents bind each approval event to the original hash, each projection's target and previous hashes, and publication revision; matching `.published.json` records verified three-file publication.

An unfinished event blocks newer events: retry its exact source and inputs, including any `repaired`, only when every canonical file matches its captured previous or target hash. Third-party drift requires reconciliation; never delete receipts to bypass it. A completed older event is stale even when its bytes match the latest approval. A completed latest-event retry never restores live charter or execution state. Fresh reapproval uses the new submission identity and preserves every prior event. Redelivery creates neither another plan revision nor another journal approval, and adds the journal event when it is missing. Historical evidence remains unchanged; a save does not migrate older streams.
</plan>

## An unidentified Codex call

<codex>
If Codex cannot identify the project, enable and trust Essential's hooks, then retry. A `functions.exec` bridge must deliver the nested tool's `PreToolUse` event (for example, `mcp__state__state_read`) with the workspace's absolute `cwd`, `session_id`, and matching `tool_input`. The wrapper event alone cannot identify the call. If the bridge lacks nested events, use a host that delivers them. When identical calls from different directories are pending and the host supplies no tool-use ID, the server discards the conflicting records. Retry those calls one at a time.
</codex>

## Receipts

<receipts>
Keep private `~/.agents/state-requests/` receipts indefinitely. They contain hashes, affected paths and outcomes. Age cannot rule out a delayed retry. Stop writers and back up and restore the complete directory together with the matching state, preserving owner-only permissions. Missing or mismatched backups lose duplicate protection. Reconcile outstanding intents against the restored journal and files before any new write. Never delete incomplete receipts or stranded locks to force a retry.
</receipts>
