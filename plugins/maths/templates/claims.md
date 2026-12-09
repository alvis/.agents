# Claim ledger

A claim ledger is a YAML file that records each mathematical claim in a piece of work, what the claim rests on, the verdict on it, and the evidence behind that verdict. This file is the authority for the format. [`scripts/claims-check.ts`](../scripts/claims-check.ts) enforces it, [`claims.yaml`](claims.yaml) is the skeleton to copy, and [worked examples](../examples/claims.md) show a complete valid ledger and the validator's output on broken ones.

The ledger belongs to the user's work, by default at `maths/claims.yaml`. The validator checks structure and consistency, never the mathematics: it can confirm that an audit report exists and is a separate file from the proof, but not that the report is sound.

## File format

- **One document, one mapping.** The file is a single YAML document whose top level is a mapping. A file with several documents parses as a list and fails R1.
- **No tags, merge keys or repeated keys.** Bun's parser applies all three without warning, so the data it returns would differ from what a reader sees: `a: !custom 2` becomes the string `"2"`, `<<: *base` copies keys in, and a second `label:` in the same mapping, block or flow, silently replaces the first. Explicit `? key` entries, keys written as an alias or left empty, and double-quoted keys with escapes such as `"lab\x65l"` are banned too, because they can hide a repeated key. The validator scans the text for all of these before parsing (R1). Anchors and aliases are otherwise allowed, because every YAML 1.2 parser expands them the same way.
- **Quote every piece of free text.** Write `statement`, `open`, `method`, `tolerance`, `observed` text, notes and every other prose value in double quotes. Unquoted prose that contains `: ` or ` #`, or starts with a character such as `!`, `&`, `*`, `[`, `{`, `|`, `>`, `?` or `-`, is read as YAML structure, not text, and may then break R1 or R2 or silently lose words.
- **Quote what YAML would reinterpret.** Quote dates (`"2026-12-09"`), because older parsers turn them into timestamps, and quote numbers that must keep leading zeros, because `017` parses as 17. Unquoted `true` and `false` are fine for `label`.
- **Unknown keys fail.** Every level rejects keys it does not define (R2), so a misspelt field fails instead of being ignored.
- **Comments are free.** Describe the ledger's subject in a YAML comment; no rule reads comments.

## Top level

| Key | Type | Required | Meaning |
| --- | --- | --- | --- |
| `ledger` | the integer `1` | yes | Format version, so a later format can be told apart |
| `claims` | non-empty list of claims | yes | The claims, in any order |

## Claim fields

| Field | Type | Required |
| --- | --- | --- |
| `id` | `C-` followed by at least four digits | yes |
| `revision` | integer, at least 1 | yes |
| `kind` | one of the kinds below | yes |
| `statement` | non-empty string | yes |
| `domain` | map from variable name to a non-empty constraint string | no |
| `assumes` | list of refs to `assumption` claims | no |
| `depends_on` | list of refs to claims the proof uses | no |
| `conditions` | non-empty list of refs | exactly when `label` is `conditional` |
| `refutes` | ref | exactly when `kind` is `counterexample` |
| `repairs` | ref | no |
| `label` | `true`, `false`, `conditional` or `undetermined` | forbidden on `definition` and `assumption`; required on every other kind |
| `verification` | map from dimension to record | no |
| `evidence` | list of `{key, path, sha256}`; `sha256` is optional except where R18 requires it | no |
| `disagreements` | list of `{with, note}`, both non-empty strings | when an independent check disagrees |
| `open` | list of non-empty strings | non-empty when `label` is `undetermined` |

- **`id`** has at least four digits so ids line up and sort as text up to `C-9999`; a fifth digit is allowed when a ledger grows past that.
- **`revision`** starts at 1 and rises whenever `statement`, `domain`, `assumes`, `depends_on` or `conditions` changes, because each of those changes what was proved. A label change does not raise it, and neither does moving a ref, pin unchanged, between `depends_on` and `conditions`: the proof's inputs are the same.
- **`domain`** is the region where the statement is claimed. Whether a proof or search covers it is for the reader to judge, like the statement itself.
- **`depends_on`** may list unsettled claims while the claim is `undetermined`, as a lemma ladder's parent lists its open rungs; once the claim is `true` or `conditional`, each target takes no label or is labelled `true` (R25). A new revision upstream makes this claim stale (S1, S2), and a label change upstream that breaks R25 is an error.
- **`conditions`** are premises the proof uses that are not settled yet.
- **`refutes`** names the claim a counterexample refutes, and **`repairs`** names the refuted claim whose statement this claim corrects.
- **`evidence`** entries give each file a key that records cite. `path` is relative to the ledger file, and an absolute path is rejected, so the ledger and the work it cites can move together. With the default ledger at `maths/claims.yaml`, a file elsewhere in the work is written `../notes/proof.md`. `sha256`, when given, is the file's SHA-256 digest as 64 lowercase hexadecimal digits, which is how a 32-byte digest is written. A hashed file that changes or disappears makes the claim stale (S4); when a vouching record cites it, the record stops counting instead (R28), so R18 requires the hash on every file such a record cites.
- **`disagreements`** record who disagrees (`with`: a ref or a description) and over which step (`note`).

**Refs.** A ref such as `C-0007@2` names claim `C-0007` at revision 2. Pinning the revision lets the validator notice when a claim you rely on has changed since you relied on it.

## Kinds and labels

| Kind | Labelled | Meaning |
| --- | --- | --- |
| `definition` | no | Introduces a name; true by stipulation |
| `assumption` | no | A hypothesis adopted for this work |
| `conjecture` | yes | A statement put forward without proof |
| `theorem` | yes | A statement claimed to follow from definitions and assumptions |
| `identity` | yes | An equality of expressions on a stated domain |
| `approximation` | yes | An expansion or approximate formula; its validity region goes in `domain` and its error order in `statement` |
| `algorithm` | yes | A procedure with its claimed property, such as correctness, order or cost |
| `estimator` | yes | A statistical procedure with its claimed property, such as consistency, bias or coverage |
| `numerical_result` | yes | A specific computed value or bound |
| `empirical_finding` | yes | A statement about observed data |
| `counterexample` | yes | A witness that refutes the claim named in `refutes` |

The kind says what sort of statement a claim is; the label is the verdict on it. A conjecture that gets proved keeps its kind and gains the label `true`, so its history stays readable.

| Label | Meaning |
| --- | --- |
| `true` | The statement exactly as written is established from its assumptions and settled dependencies. |
| `false` | The statement exactly as written is refuted. A corrected statement is a new claim that names this one in `repairs` and earns its own label. |
| `conditional` | The statement has a complete proof from the premises in `conditions`, which are not settled yet. It is never the label for a refuted statement. |
| `undetermined` | Not decided yet; `open` says what would decide it. |

## Verification records

`verification` maps each dimension to one record. Dimensions are kept apart and never combine into a score. Every record has:

- `state`, from the dimension's list below;
- `at_revision`, the claim revision the record was made at, from 1 to the claim's `revision`;
- `evidence`, a list of evidence keys, possibly empty.

A record is **current** when its `at_revision` equals the claim's `revision`. Only current records count towards a label.

| Dimension | States | Extra fields, all required unless marked |
| --- | --- | --- |
| `analytic` | `sketched`, `derived`, `audited` | `method_family`; `of`; when `audited`, also `blind` (boolean) and `report` (an evidence key) |
| `independent` | `agrees`, `disagrees` | `check_family` |
| `symbolic` | `passed`, `failed`, `inconclusive` | `tool`; `assumptions` (list of strings, possibly empty) |
| `special_cases` | `passed`, `failed` | `cases` (non-empty list of strings) |
| `numerical` | `supported`, `contradicted`, `inconclusive` | the computation record; `certified` (boolean); when `certified` is `true`, also `control` (an evidence key, optional), `alignment_reviewed` (boolean, optional) and `alignment` (an evidence key, exactly when `alignment_reviewed` is `true`) |
| `statistical` | `supported`, `contradicted`, `inconclusive` | the computation record; `uncertainty` (a map of `sampling`, the interval or standard error and how it was computed, and `bias`, the discretisation and truncation bound or `not bounded`, both non-empty strings); `sealed` (boolean, optional); `segment` (an evidence key, exactly when `sealed` is `true`) |
| `counterexample_search` | `none_found`, `found`, `exhausted` | `space`; `witness` (a ref, exactly when the state is `found`); when `exhausted`, also `control` (an evidence key, optional), `alignment_reviewed` (boolean, optional) and `alignment` (an evidence key, exactly when `alignment_reviewed` is `true`) |
| `formal` | `statement_only`, `proved` | `system`; `versions` (non-empty map of non-empty strings, from tool to quoted version); `axioms` (list, possibly empty); `alignment_reviewed` (boolean); `alignment` (an evidence key, exactly when `alignment_reviewed` is `true`); `of` |
| `literature` | `cited` | `refs` (non-empty list of `{ref, locator}`, both non-empty); `of` |

- **`of`** is `statement` when the record establishes the claim as written, from its `assumes`, `depends_on` and `conditions`, or `negation` when it establishes the opposite.
- **`blind: true`** means the auditor worked from the write-up and the statement alone, without the author's reasoning.
- **`report`** names the evidence entry for the audit report: a file separate from the proof that names the first invalid step or states that none was found.
- **`independent`** is a re-derivation or recomputation from the statement alone, without the original reasoning or answer. Blindness is part of what the dimension means, so it has no `blind` field.
- **`sealed: true`** means one run of a frozen pipeline on a data segment that was split off and hashed before the search began and never used during it. `config.trials` counts the specifications, models or tests tried before freezing, and `segment` names the evidence entry, with its `sha256`, for the segment file. A record without `sealed` is development evidence, however good its fit.
- **`exhausted`** means the search enumerated a finite space completely and that space equals the claim's whole `domain`. A search of n = 0 to 39 says nothing about every n ≥ 0.
- **`certified: true`** means exact or validated-enclosure arithmetic produced the result, with outward rounding where it applies, so its `method_family` is `interval`, `enumeration` or `symbolic`.
- **`uncertainty`** keeps the two error sources apart: `sampling` shrinks with more paths or data, while `bias` from the step size, a truncated series or a finite horizon does not, so a tight interval around a biased estimate can still miss.
- **`control`** names the evidence entry for a control run of the same program: a planted counterexample it found, or a known value it reproduced. It is a hashed file of its own, separate from the program. A search that finds nothing proves nothing until it has been shown to find something.
- **`alignment_reviewed: true`** means someone other than the author checked that the formal statement, or the program, computes what `statement` says, and `alignment` names that reviewer's note: a hashed file of its own, separate from the source, program and control. For a search, the note states that the search space equals the claim's `domain`.
- **A vouching record** is an `audited` analytic record, a `proved` formal record, an `exhausted` search, or a `numerical` record with `certified: true`. R18 and R28 bind it to the bytes it checked.

### Method families

`method_family` and `check_family` take one of these 15 values. A fixed list lets the validator compare families mechanically, where free text would let the same method in new notation pass as independent.

| Family | Covers |
| --- | --- |
| `pathwise` | Explicit solutions, couplings, pathwise and ergodic arguments |
| `generator-equation` | Generator, Fokker–Planck, Kolmogorov and boundary-value equations |
| `transform` | Characteristic and moment-generating functions, Laplace and Fourier arguments |
| `measure-change` | Girsanov, Esscher and h-transforms |
| `combinatorial` | Counting, bijections, double counting |
| `algebraic` | Hand algebra and structural identities |
| `series-asymptotic` | Expansions, asymptotic matching, Laplace's method |
| `symbolic` | Computer algebra |
| `deterministic-numerics` | Quadrature, ODE and PDE solvers, root finding, floating-point linear algebra |
| `transform-inversion` | Numerical Fourier or Laplace inversion |
| `monte-carlo` | All simulation, including quasi-Monte Carlo and MCMC |
| `enumeration` | Exhaustive or exact search over a finite space |
| `interval` | Validated-enclosure arithmetic |
| `formal-proof` | A proof assistant |
| `empirical` | Estimation, testing and forecast evaluation on observed data |

### Computation record

`numerical` and `statistical` records carry the minimum someone else needs to rerun the computation and judge it.

| Field | Type | Required | Why |
| --- | --- | --- | --- |
| `method` | the scheme and its settings in words | yes | Names what ran |
| `method_family` | one of the 15 families | yes | Independence and placement are judged from it |
| `config` | map of every setting that changes the result, including sample, path and replication counts | yes | A tolerance means nothing without the settings it was met at |
| `seeds` | non-empty list of integers | when `method_family` is `monte-carlo` | Simulation is rerunnable only from its seeds; deterministic numerics have none |
| `versions` | non-empty map of non-empty strings, from tool to quoted version | yes | Results drift across versions, and an unquoted `3.10` would parse as 3.1 |
| `tolerance` | the acceptance criterion | yes | Shows what the state was judged against |
| `observed` | string or number | yes | Lets a reader recheck the judgement |

A `monte-carlo` or `empirical` result belongs under `statistical`: its error is a sampling error, not a certificate.

## Rules

The validator reports each broken rule as an error. Each rule's reason follows it.

- **R1 Shape.** The file exists and parses as one mapping with `ledger: 1` and a non-empty `claims` list of mappings, and the text holds no tag, merge key, explicit `?` key, alias or empty key, escaped key, or key repeated within one mapping. The parser applies tags, merges and repeats silently, and the other three can hide a repeat, so the data would differ from what a reader sees. The validator stops at an R1 error, because nothing after it can be trusted.
- **R2 Fields and types.** Claims, records and list items hold only the keys defined above, with the types stated. A typo must fail rather than vanish.
- **R3 Identity.** `id` has the `C-` form and is unique in the file, so every ref resolves to one claim.
- **R4 Revision.** `revision` is an integer of at least 1, because staleness is computed from revisions.
- **R5 Kind.** `kind` is one of the 11 kinds.
- **R6 Statement.** `statement` is non-empty after trimming.
- **R7 Refs resolve.** Every ref in `assumes`, `depends_on`, `conditions`, `refutes`, `repairs` and `witness` has the ref form and names another claim at a revision it has reached, and every ref in `assumes` names an `assumption`. A pin to a revision that does not exist is a typo, not staleness.
- **R8 No cycles.** `assumes`, `depends_on` and `conditions` form no cycle, because circular support proves nothing. `refutes`, `witness` and `repairs` are left out: a counterexample and its target point at each other, and a repair points at what it corrects.
- **R9 Label presence.** `definition` and `assumption` claims carry no label and every other kind carries one, because a stipulation is not a truth claim.
- **R10 Counterexample link.** `refutes` appears exactly on counterexamples and names a labelled claim, because only a truth claim can be refuted.
- **R11 Conditions.** `conditions` appears, non-empty, exactly when the label is `conditional`, and each condition is labelled `undetermined` or `conditional`. A settled premise belongs in `depends_on`, and moving it there needs no new revision; once no condition remains, relabel the claim `true`. A `false` premise makes the claim vacuous, and an assumption belongs in `assumes`.
- **R12 Repair link.** A claim with `repairs` takes a label, its target is labelled `false`, and the two statements differ after trimming and collapsing whitespace. A repair corrects a refuted statement, and an unchanged statement is the same claim again. Whether the correction really excludes the counterexample is for review.
- **R13 Records.** Every `verification` key is a dimension, its `state` is one of that dimension's states, `at_revision` lies between 1 and the claim's `revision`, and `evidence` is a list of keys.
- **R14 Dimension fields.** Each record has the extra fields its dimension requires and no others: families come from the list, `of` is `statement` or `negation`, every literature citation has a locator (theorem, equation or page) so it can be checked, `blind` and `report` appear exactly on an audited analytic record, `segment` exactly on a sealed statistical record, `witness` exactly on a found search, `control` and `alignment_reviewed` only on an exhausted search or certified numerics, `alignment` exactly when `alignment_reviewed` is `true`, and `uncertainty` has exactly `sampling` and `bias`.
- **R15 Computation record.** `numerical` and `statistical` records carry the full computation record, `numerical` also carries `certified`, `certified: true` appears only with `interval`, `enumeration` or `symbolic`, and `monte-carlo` and `empirical` appear only under `statistical`. Without seeds, versions and settings nobody can rerun the computation, a sampling error is not a numerical certificate, and neither is floating point without enclosures.
- **R16 Independence.** Each `independent` record sits beside at least one current `analytic`, `numerical` or `statistical` record, and its `check_family` differs from every such record's `method_family`. A check from the same family shares the primary's failure modes: the same discretisation bias, sampling assumption or simplifier defect.
- **R17 No placeholder proofs.** A proved `formal` record does not list `sorryAx`, the placeholder for a missing proof. An empty `axioms` list is allowed, because a proof can use no axioms.
- **R18 Evidence.** Evidence keys are unique within the claim, every key a record cites (including `report`, `segment`, `control` and `alignment`) resolves to one of them, and every `sha256` has the digest form. A vouching record cites what it checked in `evidence`: the proof, the formal source, or the program. Every file it cites, including its report, control and alignment note, carries a `sha256`, so R28 can tell when the checked bytes change. The report, control and alignment note are each cited only through their field, never also in `evidence`, and each is a different file from what the record checked and from one another. Without separate files, an audit, control or review cannot be told apart from a relabel.
- **R19 `true` needs proof-grade evidence.** A claim labelled `true` has at least one current record from this list, with `of: statement` wherever the record has `of`:
  - a. `analytic` `audited` with `blind: true`. A proof that applies a cited theorem takes this route too: the `literature` record locates the theorem, and the audit checks that its hypotheses hold, because a citation alone says nothing about this claim's hypotheses;
  - b. `formal` `proved` with `alignment_reviewed: true` and its `alignment` note, in a system whose standard axioms are listed here, using only those. For `system: lean4` they are `propext`, `Classical.choice` and `Quot.sound`. No other system is listed yet, because no axiom report from it can be checked, so a proof in another system supports a label only through route a;
  - c. `counterexample_search` `exhausted`, with a `control`, `alignment_reviewed: true` and its `alignment` note. The search space must equal the claim's `domain`, and the note must say that it does; the validator cannot compare them;
  - d. for `counterexample` and `numerical_result` claims only, `numerical` `supported` with `certified: true`, a `control`, `alignment_reviewed: true` and its `alignment` note.

  Simulation, uncertified floating point and agreement between checks are evidence, not proof, and a check by the author of the proof or program is not independent. The validator checks structure, not who wrote a file: it cannot tell an author's note from a reviewer's. Independence rests on the process the skills describe, in which `maths:verification`, never the author, writes audits, alignment notes and `alignment_reviewed`.
- **R20 `conditional` meets the same bar.** A `conditional` claim meets R19 and has at least one condition ref. `conditional` asserts a complete proof from unsettled premises; it is neither a softer `true` nor a verdict on a refuted statement.
- **R21 `false` needs a refutation.** A `false` claim is refuted at its current revision by a `counterexample` labelled `true`, or has a record from route a or b of R19 with `of: negation`. Routes c and d carry no `of`, so they can only establish a statement.
- **R22 Witness.** The `witness` of a `found` search names a counterexample whose `refutes` names this claim.
- **R23 A current refutation forces `false`.** When a `counterexample` labelled `true` refutes a claim at the claim's current revision, that claim is labelled `false`. The label judges the statement as written; a correction is a new claim with `repairs`, so adding it later never changes the refuted claim or the pins on it.
- **R24 No live contradiction.** A `true` or `conditional` claim has no current record in the state `failed`, `contradicted` or `disagrees`, and no current search that `found` a counterexample. A labelled claim with a current `independent` record that `disagrees` is labelled `undetermined`, and any claim with one lists the disagreement in `disagreements`; a definition or assumption takes no label, so it only records the disagreement. A found counterexample calls for relabelling `false`, as R23 describes. A disagreement is settled by finding the first step where the two derivations diverge, never by which came last.
- **R25 Support is no stronger than what it rests on.** A `true` or `conditional` claim lists in `assumes` and `depends_on` only claims that take no label or are labelled `true`. An unsettled premise must show as a condition, which makes the claim `conditional`; R11 governs `conditions`.
- **R26 `undetermined` names its gap.** An `undetermined` claim has a non-empty `open` list, because abstaining helps only when it says what would decide the claim.
- **R27 Sealed confirmation.** A sealed `statistical` record has `config.trials` of at least 1, its `segment` entry has a `sha256`, and the segment file exists and matches it. A sealed result outweighs a development result only when the reader knows how many tries came before it and can confirm the segment did not change after the split. A mismatch is an error here, not a staleness warning, because a changed segment is no longer sealed. At least one trial is required because the sealed run itself follows a frozen pipeline, and freezing one means at least one specification was tried.
- **R28 Checked bytes unchanged.** Every hashed file a vouching record cites, including its report, control and alignment note, exists and matches its `sha256`. Otherwise the record stops counting towards any label: restore the file or request a new audit, and never record a new hash without one, because a new hash written without a new check would vouch for bytes nobody checked.

## Staleness

The validator computes staleness; nobody writes it down. A stale claim keeps its label, but its error lines are marked `(stale)` until its pins and records are refreshed.

| ID | Condition |
| --- | --- |
| S1 | A ref in `assumes`, `depends_on`, `conditions`, `refutes`, `repairs` or `witness` pins a revision older than the target's current one |
| S2 | A claim in `assumes`, `depends_on` or `conditions` is stale, followed through every level |
| S3 | A record's `at_revision` is older than the claim's `revision`; the record also stops counting towards a label, which can turn it into an error |
| S4 | An evidence file with a `sha256` is missing or no longer matches. A sealed segment is checked by R27 instead, and a file a vouching record cites by R28 |

Errors and warnings divide on purpose. Editing a claim's own statement invalidates its own evidence, so R19 reports an error at once, and so does editing a file a vouching record checked (R28). A revision upstream is a warning to review, because the dependent claim may still hold. A label change upstream is an error, because R11 and R25 compare labels. Proving a condition is an error too: R11 reports each claim that still lists it, until the ref moves to `depends_on` and the claim is relabelled `true`, which may in turn report the claims that depended on that one.

## Command line

```text
bun "<plugin-root>/scripts/claims-check.ts" [ledger]
```

`<plugin-root>` is the maths plugin's root: the parent of the `directions/` directory when called from a direction, or two levels above a skill's directory when called from a skill. `ledger` defaults to `maths/claims.yaml` relative to the current directory, and evidence paths resolve relative to the ledger file. `--help` prints the usage.

The validator prints one line per finding, ordered by claim and then by rule:

```text
<ledger>: <claim-id or -> <rule-id> <message>
```

`-` stands for the file as a whole or a claim without a valid id. Each message says what is wrong and then, after a semicolon, how to fix it.

| Exit | Meaning |
| --- | --- |
| 0 | No findings |
| 1 | At least one error, with or without warnings; a missing or unparsable ledger is an R1 error. A bad command line also exits 1, after printing the usage |
| 2 | Warnings only |
