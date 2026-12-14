# Contract pinning for post-review fixes

<purpose>
When fixing a `coding:review-code` finding, pin the identical task contract so the rerun produces comparable alignment verdicts.

1. Apply the fix skill's State gate to the resolved work item.
2. From the root `stream` document's task entities, read with `state_read` (`essential:references/state-tools.md`), determine `plan_source: state.mdcx` and the applicable full task IDs.
3. Treat an explicit `--plan`, review-returned plan identity, or mission-capsule identity as an assertion. Reject any mismatch; none may override state.
4. Use the review finding plus relevant linked authoritative spec/design as the behavior contract. Read an explicitly linked `plan` document through `state_read` only for procedure keyed by existing task IDs; reject any duplicate or conflicting ID, edge, requiredness, target, or acceptance mapping.

Never discover a root-level fallback or guess among `state/` children. Send the root-state path, work ID/root, full task ID, finding ID, and relevant spec/design paths to every fix subtask. Carry them unchanged into the attempt result and follow-up review invocation. If the plan definition changed (a fresh `state_read` of the `stream` document shows a different task definition, dependency, requiredness, target, or acceptance mapping), return `needs_revalidation` with the affected task IDs and downstream closure rather than applying a stale fix.
</purpose>
