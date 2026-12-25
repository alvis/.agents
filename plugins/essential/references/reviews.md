# Reviews

Read this when opening, writing, or reconciling review artifacts.

`review.mdcx` is the current roll-up. Details live under `reviews/` in the seven canonical **review** areas:

| File | Question |
| --- | --- |
| `alignment.mdcx` | Does the implementation match the approved contract and scope? |
| `correctness.mdcx` | Is behavior semantically correct, including unspecified cases? |
| `security.mdcx` | Are trust boundaries, data, permissions, and abuse cases safe? |
| `quality.mdcx` | Is it maintainable, reliable, and appropriately structured? |
| `testing.mdcx` | Is intended behavior verified sufficiently and reliably? |
| `docs.mdcx` | Are engineer and user explanations accurate and sufficient? |
| `style.mdcx` | Does the change follow mechanical and idiomatic conventions? |

The seven names are exhaustive for lifecycle reviews — do not create `audit.mdcx` or `deviations.mdcx`. A domain plugin may additionally record its own review truth in a **plugin-namespaced area**, `reviews/<plugin>-<area>.mdcx` (for example `reviews/creative-render.mdcx`), under the same finding and disposition lifecycle below; `review.mdcx`'s roll-up covers namespaced areas alongside the canonical seven.

A finding is `open`, `fixed`, `acknowledged`, `deferred`, or `skipped`. `fixed` is closed only by verified evidence. `acknowledged` and `skipped` are closed non-fixed risk dispositions only with non-placeholder rationale, an accountable owner, and an explicit recheck condition; P0/P1 additionally require explicit risk-acceptance authority and durable acceptance evidence. `open` and `deferred` are outstanding and block review closure. A malformed `acknowledged` or `skipped` entry remains outstanding. A finding reopened or fixed after a risk disposition keeps its rationale, owner, and recheck as history. `review.mdcx` records both the five disposition counts and derived `closed` and `outstanding` counts using exactly this mapping.

Contract/completeness audit findings belong to `alignment.mdcx`; semantic bugs belong to `correctness.mdcx`. Plan deviations belong in `state.mdcx` and also in `alignment.mdcx` only when they cause contract drift. No area records a finding, deviation, drift entry, risk item, or approval question for a transient mis-sync window or one-off rollout race that the transient-window rule (`coding:standards/code-review/write.md#transient-windows`, `CRV-FDBK-03`) excludes, or for raw text or a URL only presumed to hold a sensitive value (`coding:standards/code-review/write.md#presumed-sensitive-text`, `CRV-FDBK-04`). Work closes only when `review.mdcx` agrees with every detail. Reviewers return bounded area reports and roll-up deltas; the main agent alone writes `reviews/*.mdcx` and reconciles `review.mdcx`. Every approval recorded in a review carries the binding tuple from [approvals.md](approvals.md).
