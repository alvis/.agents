# Checkpoint owned work

<purpose>
The main agent registers a runtime session after acquiring its work lease, before material work. Use the exact session ID supplied by the runtime (the SessionStart context renders it as JSON); a lease label or process ID is not a substitute. This is an internal lifecycle protocol, not a user confirmation gate.

Use the documented invocations below or the scripts' `--help` output as the interface. Read their source only when that interface is unavailable or implementation debugging requires it.

```bash
"$ESSENTIAL_ROOT/scripts/state-checkpoint.ts" track \
  --work-dir "$WORK_DIR" --token "$LEASE_TOKEN" --session "$SESSION_ID"
```

Registration alone creates no pending obligation. It preserves a resumed session's unfinished checkpoint. The record lives in `state/checkpoints/<session-sha256>.json` under the resolved work directory and is written only through the lease-verified state writer. No owned stream means no registration and no state-root write.
</purpose>

## Record material changes

<changes>
After an event that [the state lifecycle](../references/state.md#persistence-and-the-main-agent-lease) defines, mark its persistence obligation before continuing; steps inside a task are not events:

```bash
"$ESSENTIAL_ROOT/scripts/state-checkpoint.ts" dirty \
  --work-dir "$WORK_DIR" --token "$LEASE_TOKEN" --session "$SESSION_ID" \
  --reason "$MATERIAL_CHANGE" --event-id "$EVENT_ID"
```

Use the event identity for `EVENT_ID`; an immediate duplicate handback does not advance the generation. Read-only operations, failed actions, no-op edits, and unchanged observations create no obligation. A state write automatically advances registered ownership when canonical work bytes change, including journal or table writes and allowlisted global publication; a transaction advances it once for all its documents. Global writes mark the generation pending without treating project-relative paths as work-relative checkpoint files. It excludes artifact receipts, lease heartbeats, and checkpoint bookkeeping. Domain owners must explicitly record decision-only changes: filesystem hooks cannot discover an unreported semantic decision.

Append the event to `state/journal.mdcx` and reconcile affected tables through `state_update` ([state-tools.md](../references/state-tools.md)), and refresh the owned stream's overview row only when its phase or blocker changed, or at handover. Preserve other streams' overview rows. Subagents return material results to the main agent; they never receive the lease or write a checkpoint.
</changes>

## Acknowledge the checkpoint

<acknowledge>
Read the record's current `generation`. Once the journal, affected tables, the overview row when its phase or blocker changed, and any [completed-work publication](journals.md) cover that generation, acknowledge it, with any additional reconciled tables, through the `state_stream` action `checkpoint` ([state-tools.md](../references/state-tools.md)).

The action rejects a moved generation, missing required files, an unchanged journal event file, a state document the codec refuses (a legacy `.md` sibling reports `legacy_stream`, exit 6), or a missing/ambiguous owned `state:stream-row` in `overview.mdcx`: the owned row is the one whose `state` link names this stream's `state.mdcx`. For a segmented journal, the newest numbered segment (`state/<NNN>-journal.mdcx`) carries events; the index need not change. The receipt binds the journal index and event file, root state, every recorded affected file still present (a rolled-back write leaves none), and owned overview row. The main agent remains responsible for their semantic agreement; file hashes cannot judge prose. Other streams' overview edits do not reopen this checkpoint. Automatic recording preserves the originating write's lease duration. Complete before releasing the lease; release never discards pending recovery evidence.
</acknowledge>

## Stop recovery

<recovery>
`stop-first` allows Stop when this session has no registered owned work, no pending material generation, or an acknowledgement already covers it. A pending checkpoint requests one repair per applicable turn. The retry key uses the exact runtime session plus turn ID, or the UserPromptSubmit nonce when Stop omits a turn ID. Without either turn signal, suppression covers that pending episode. Further repair writes cannot create a retry loop, and `stop_hook_active` continuations never block again.

The hook reads work records but writes only disposable temporary suppression markers, after successful feedback emission. Malformed input and unidentifiable ownership never invent a work stream. Invalid stored evidence emits a diagnostic without a repair claim. Grok Build 2.0 continues the turn on a Stop block, observed live on 2.0.21; OpenCode V2 runs it from its experimental idle hook, admitting at most one corrective message per idle episode. [The compatibility matrix](../../../COMPATIBILITY.md) owns harness support claims.
</recovery>
