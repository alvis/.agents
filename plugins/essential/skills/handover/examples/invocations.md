# Handover examples

```bash
/essential:handover
# Indexes every <state-root>/works/<work-id>/ stream — the default
# source tree's, whichever checkout you run from — refreshes each continuable
# stream (planned/working, including separately blocked streams), leaves
# reviewing/completed streams as awaiting/index-only rows, and updates the global <state-root>/overview.mdcx beside
# them. No file is written outside the state root, and every document is
# written through the state codec.
```

```bash
/essential:handover auth-refresh
# Optional filter: index all streams but refresh only the matching continuable
# stream(s). Refreshes <state-root>/works/auth-refresh/state.mdcx and
# state/working.mdcx and reconciles its lazy indexes.
```

```bash
/essential:takeover
# Resume. Offers every incomplete stream in the centralized works/, read from
# on-disk state files, and reads overview.mdcx for each stream's location. Picking
# a stream worked in another checkout switches the working directory there
# first. It settles reviewing streams against their applicable landing evidence before
# offering the next task. One stream at a time.
```

A `reviewing` or `completed` stream is **not** an error: it stays an awaiting or index-only row and gets no refresh. An archived stream lives outside `works/` and is not indexed. Invalid work IDs and a missing Essential contract path are explicit errors. Every chartered stream records its specification provenance in `goal.mdcx`, including source kind `none` when no specification applies. A stream still holding legacy Markdown state reports `legacy_stream` and gets no MDCX refresh; its legacy files are handled by hand.

## Two streams

`web-auth` (`working`) and `legacy-import` (`completed`) get one `overview.mdcx` row each; only `web-auth` has its `state.mdcx` and `state/working.mdcx` rewritten. A later takeover offers `web-auth` for selection and excludes `legacy-import` by name. When two continuable streams sit on **different** source anchors, takeover resumes the one matching the current checkout and switches the working directory for the other — the state is shared, so only the checkout changes.

## Pause and resume

To pause, `/essential:handover` refreshes each stream's `state.mdcx` (including `currentTask`, `nextOwner`, `nextAction`, `continuationIntent`, and the source anchor in `repositoryRevision`) and `state/working.mdcx`, and upserts its row in the global `<state-root>/overview.mdcx`. That persistence always completes, so the session can then close. In a new session, `/essential:takeover` with no argument offers every incomplete stream read straight from on-disk state, and reads `overview.mdcx` for each one's `location` — switching the working directory to that checkout if the chosen stream is worked elsewhere.

Each stream's `continuationIntent` names the capability-level work type — for example specification-led implementation versus generic coding implementation — never a fixed skill name; takeover maps it to the relevant implementation skill and rejects an intent that contradicts the source.

## State systems and externally backed work

The global overview records system presence only, in `stateSystems`. An externally backed stream keeps its canonical URL and revision-bound anchors in the `specification` attribute of `goal.mdcx`; `essential:examples/state/charter.mdcx` shows a verified external source with a matching materialization receipt.

The external URL is never copied into the global overview; PRs and tracked documents cite that URL and never the work-local copy or receipt.

A stream whose relevant repository changes exist only in the working copy is still persisted and still resumable — the pause records exactly what is uncommitted, and never returns `handover: blocked`.

For an externally backed specification, `state.mdcx` records sync state without duplicating the charter's anchors. A resume reads the verified `spec/` copy while its receipt matches the accepted base; external freshness is probed only at the explicit lifecycle gates.
