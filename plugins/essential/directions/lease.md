# Main-agent lease and write mechanics

<purpose>
Read this before performing main-agent state writes — the core contract carries the rule (one writer, on-disk lease, never write under a foreign lease, takeover only via the explicit verb); this reference carries the choreography.
</purpose>

## Holding the lease

<holding>
The lease lives at `works/<work-id>/lease.json` and is operated by `"$ESSENTIAL_ROOT/scripts/state-lease"` (see `--help` for verbs and defaults). Before the first main-agent state write in a session, run the idempotent `ensure` verb: it acquires when the lease is free, heartbeats when this session already holds it, and revives an expired lease this session still owns. `contended` means a live foreign main agent owns the stream — stop and report, never write. `takeover_required` means the lease expired under another owner: claim it only with the explicit `takeover` verb and journal the returned payload as a `lease` event; never silently replace it. Keep the returned plaintext token in session context — the file stores only its digest, so reading `lease.json` never confers the lease.

After acquisition and any required bootstrap, register the exact runtime session through [checkpoint.md](checkpoint.md) before material work. Registration does not mark unchanged work pending.
</holding>

## First-use work-memory bootstrap

<bootstrap>
After the main agent completes [establish-work-stream.md](establish-work-stream.md) and the resolver returns `resolved`, it invokes the resolver once more with the selected ID and `--bootstrap`, before delegating or creating any other work artifact:

```bash
"$ESSENTIAL_ROOT/scripts/resolve-state-workspace" \
  --work-id=<selected-work-id> --bootstrap
```

Identity selection remains separate and contextual: `--bootstrap` never derives or mints an ID, and it cannot bypass `work_id_required` or `remote_required`. The resolver owns the mechanical bootstrap; the main agent alone may request it while holding the lease. It creates the work directory, `state/`, and whichever of the state root's `actors.mdcx` and the work's `state/working.mdcx`, `state/journal.mdcx`, and `state.mdcx` is missing, never `goal.mdcx`, which the main agent writes with the user afterwards; each file is created with no-clobber semantics, an existing regular file is preserved byte-for-byte, and symlinked or non-regular components are refused on every invocation — safe to rerun after an interrupted first use. The initial files carry identity, revision counters at `1`, explicit placeholders, and the journal's append-only header; downstream owners replace placeholders with observed truth. The resolver returns exact paths in `bootstrap_created` and preserved paths in `bootstrap_existing`; the main agent adds created paths to the combined `generated_files` manifest.
</bootstrap>

## Writing under the lease

<writing>
Perform every main-agent state write through `"$ESSENTIAL_ROOT/scripts/state-write"`: it verifies the presented token against the lease, refuses when the lease is free, expired, or foreign, heartbeats the lease, and applies the content by temp-file write and rename in one call (a copy where the filesystem refuses to rename over an existing file; see `scripts/replace-file.sh`) — so a working main agent cannot expire its own lease by working, and a main agent that lost the lease gets a hard error before the write instead of a doctor finding after it. Use `--state-target` instead of `--target` for the allowlisted project-level `overview.mdcx`, `journals.mdcx`, `backlogs.mdcx`, owned `journals/<domain>/<YYYY-MM-DD>-<work-id>.mdcx`, or `backlogs/backlog-<n>-<slug>.mdcx`; it derives the global root only from a canonical `<state-root>/works/<work-id>` location. The switches are mutually exclusive, and the same lease and path-safety checks apply. On each `state.mdcx` write, bump its `stateRevision` ([state-format.md](../references/state-format.md) owns its meaning).

Write documents that must change together — a stream root with the documents linking to it, or a retrospective with `journals.mdcx` and `overview.mdcx` — as one transaction through `"$ESSENTIAL_ROOT/scripts/state-transaction.ts"`, never as a sequence of `state-write` calls: stage them in a directory mirroring the state root and pass it with `--staged`. It checks the staged set overlaid on the whole stream, writes nothing on refusal, then applies each document through `state-write`, children first and the stream root last. When a write fails it restores every earlier write to its prior bytes, deleting a document the transaction created through `state-write --remove` under the same lease. `--check` in place of `--token` validates the set without writing; `--help` lists the outcomes and their exit codes.

Acknowledge the current checkpoint through [checkpoint.md](checkpoint.md) after journal and table reconciliation, plus the overview row when its phase or blocker changed, then release the lease at handover, retirement, and session end. TTL default is 30 minutes; long-running work that writes through the state-write helper stays fresh without explicit heartbeats.
</writing>
