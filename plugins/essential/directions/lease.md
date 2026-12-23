# Main-agent lease and write mechanics

<purpose>
Read this when a call replies `lease_lost`, when bootstrapping a stream, or before writing a file the state tools do not own — the core contract carries the rule (one writer, on-disk lease, never write under a foreign lease, takeover only on explicit request); this reference carries the choreography.
</purpose>

## Holding the lease

<holding>
Send the intended [state update](../references/state-tools.md#state_update) directly. The server validates it before acquiring a free lease and reuses the authenticated session’s in-process token. A preview takes no lease. Never request, copy or persist the token.

On `lease_lost`, inspect the status line's `lease=`. A foreign holder means contention. An orphaned lease names this session, but the server lacks its token, often because it restarted: resend the same call, which gets the lease back once the old process is gone and its heartbeat is over a minute old, by which time no write it started can still be running. While another process of this session still runs, leave the write to it. Take over any other holder’s lease only once it has expired and only when authorized, through `state_stream` with `action: "lease", op: "ensure", takeover: true`. The server journals both. Never write under another holder’s lease.

After acquisition and any required bootstrap, register the exact runtime session through [checkpoint.md](checkpoint.md) before material work. Registration does not mark unchanged work pending.
</holding>

## First-use work-memory bootstrap

<bootstrap>
After the main agent completes [establish-work-stream.md](establish-work-stream.md) and the resolver returns `resolved`, it calls `state_stream` `open` with the selected ID before delegating or creating any other work artifact. One call takes the lease and creates whichever of `state/working.mdcx`, `state/journal.mdcx`, and `state.mdcx` a new stream lacks, never `goal.mdcx`, which an approved plan writes. An existing file is preserved byte-for-byte, so an interrupted first use is safe to repeat. The initial files carry identity, revision counters at `1`, explicit placeholders, and the journal's append-only header; downstream owners replace placeholders with observed truth. The main agent adds the paths of the reply's `wrote` lines to the combined `generated_files` manifest.

Identity selection remains separate and contextual: opening never derives or mints an ID, and it cannot bypass `work_id_required` or `remote_required`.

The first stream of a repository also needs the state root's `actors.mdcx`, which only the resolver creates. When `open` fails naming that file, run the resolver with the same ID and `--bootstrap`, which creates it with the stream's three files, then send `open` again. The same command bootstraps a stream from a shell that has no state tools:

```bash
"$ESSENTIAL_ROOT/scripts/resolve-state-workspace" --work-id=<selected-work-id> --bootstrap
```
</bootstrap>

## Writing under the lease

<writing>
Perform every main-agent write to a state `.mdcx` document through `state_update`, or the `state_stream` action that owns the lifecycle step ([state-tools.md](../references/state-tools.md)): the server holds this session's lease, verifies it on every write, renews it whenever its heartbeat is over half a minute old, and refuses when it is lost — so a working main agent cannot expire its own lease by working, and a main agent that lost the lease gets a refusal before the write instead of a doctor finding after it. Files that are not MDCX, in `artifacts/` and `spec/`, and the `.md` documents of a legacy stream are written directly while this session holds the lease. No state call takes it for them, so take it first with `state_stream` `action: "lease", op: "ensure"`. The tools bump `stateRevision` themselves ([state-format.md](../references/state-format.md) owns its meaning).

Write documents that must change together — a stream root with the documents linking to it — as one batched `state_update` call, never as a sequence of single writes; [state-tools.md](../references/state-tools.md) owns the batch's all-or-nothing behaviour. A retrospective with `journals.mdcx` and `overview.mdcx` is one such set, which only `state_stream` `publish` writes ([journals.md](journals.md)).

Acknowledge the current checkpoint through [checkpoint.md](checkpoint.md) after journal and table reconciliation, plus the overview row when its phase or blocker changed, then release the lease at retirement and session end; a `state_stream` `handover` does both. TTL default is 30 minutes; long-running work that writes through the state tools stays fresh without explicit heartbeats.
</writing>
