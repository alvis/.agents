# Lantern index state

- State role: `root`
- Work ID: `lantern-index`
- Phase: `working`
- Updated: `2026-01-14T08:00:00Z`
- Plan revision: `1`
- Written under: `0a1b2c3d`
- Sync state: Not started.
- Review state: Not started.
- State revision: `3`
- Journal: [state/journal.md](state/journal.md)

## Status

- Topology: `linear`
- Graph: `IDX01 → IDX02`

## Tasks

| ID | Mark | Status | Task | Depends on | Required | Acceptance | Owner | Evidence / next action |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| IDX01 | ✓ | done | Tokenize note titles [targets: src/tokenize.ts] | — | yes | SC-1 | role: Engineer | unit run 41 green |
| IDX02 | ⧗ | working | Build the inverted index [targets: src/index.ts] | IDX01 | yes | SC-1, SC-2 | role: Engineer | benchmark next |
| idx-extra | - | planned | Try stemming [targets: none] | IDX02 | no | — | role: Engineer | later |
