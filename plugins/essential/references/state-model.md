# State model

`essential.state/v1` describes each Markdown state document as MDCX that contextual-markdown 1.0.0 parses. [`scripts/state-model.ts`](../scripts/state-model.ts) is the sole authority: its Zod schemas define each document's attributes, entity blocks, ref patterns, and TypeScript types, each definition's `paths` names the state-root locations its kind occupies, and `stateMdcxSchema(kind)` hands the schemas to `Mdcx.validate()`. This page names the vocabulary and never restates a field. [`examples/state/`](../examples/state/) holds one valid document per kind.

Every state reader and writer uses the model through [`scripts/state-codec.ts`](../scripts/state-codec.ts); [state-format.md](state-format.md) owns the lifecycle meaning the schema cannot express, and [work-memory-topology.md](work-memory-topology.md) maps the state-root tree.

## Vocabulary

- **Document kind**: the MDCX root `state:<kind>`, written in front matter as `kind: state` and `type: <kind>`; `STATE_DOCUMENTS` lists every kind.
- **Attributes**: the front-matter keys after `kind` and `type`, validated by the kind's schema. MDCX reserves the top-level keys `kind`, `type`, and `ref`.
- **Entity block**: an annotated `:: state:<entity> {attributes} #ref` block directly under the root. Its body is prose.
- **Preamble**: an authored prose section whose ref is `preamble-<slug>`, apart from every other ref family.
- **Prose**: plain Markdown without refs, annotations, or HTML; anything else is an unknown node and fails validation.
- **Ref**: a document-local identity of `[A-Za-z0-9_-]`, such as `task-LFE`, `sc-1`, or `event-41-1`. A root carries no ref; its path is its identity.
- **Link**: a relative `path.mdcx#ref` from one document to an entity in another, or a bare `path.mdcx` to a whole document.
- **Locator**: a schemeless path or http(s) URL bound to an immutable revision (commit hash, jj change id, or numeric revision), a content hash, or both. Native JSON artifacts (`lease.json`, `checkpoints/*.json`, plan-approval and spec-sync receipts) stay JSON and appear only as locators.
- **Input and output types**: `z.input` is what a writer supplies and what a validated document holds; `z.infer` adds brands such as `TaskRef` and `Timestamp` that only a schema parse grants.
- **Typed link**: a link scalar that names one node type: an approval link (`approvals.mdcx#approval-…`), an actor link (`actors.mdcx#…`), an evidence link (`#ev-…` in the same document or `path#ev-…`), and a direction link. The state codec resolves each and refuses a target of another node type.
- **Actor**: a node in the state root's `actors.mdcx` for someone who can approve, own an open question, or give a direction: a human, an agent capability, or an unknown stand-in for a legacy record that named no one. Task owners and journal actors still name the agent directly.
- **Approval node**: one request for approval of one file at one checksum, in the state its decision reached, kept in the stream's `approvals.mdcx`. No document records its own approval; [approvals.md](approvals.md) owns how approval status derives from these nodes.
- **Lanes**: the Work IDs of the lane streams a coordinator charter splits its work across. A charter that names lanes may omit workspace anchors, because each lane's own charter declares its workspace; every other charter declares at least one anchor. Lanes are Work IDs, not links, because a link never crosses from one stream into another.
- **Evidence node**: one proof in a stream document, linked by the tasks, journal events, and completion that rely on it.
- **Origin**: where a migrated node or document came from. A root origin names the legacy source and the migration time; a node origin names its legacy line, identity, position, and any legacy value the mapping changed, and names its own source only when its root names none.
- **History document**: a `state:history` document under `legacy/` that keeps legacy content with no live home, written once by a migration and never edited. Its root names the hash-bound legacy source; every node carries its legacy line. It holds any live or history-only node type (pull-request checks, sync runs, directions) in its normal form, or, where a property fails, in the unverified form; a preamble takes only its normal form. Raw nodes (verbatim legacy text and why it stayed raw) hold only content no node type fits. A legacy row whose ID repeats an earlier row's also stays raw, because only its reference clashes and `unmet` names only properties the row fails. A normal-form node keeps its type's properties and refinements, carries its legacy line in place of a live origin, and drops the schema stamp its root carries.
- **Unverified form**: a live or history-only node type marked `verification: unverified` with the `unmet` properties it lacks proof for; those may be absent or plain text while every other property keeps its schema. Only a history document accepts it.
- **Legacy states**: a `legacy` approval or completion quotes a legacy file's words. These states, the unverified form, and a link to an unknown actor are origin-gated: a node carrying one must reach a source, its own origin's or its root's, so new work cannot use them. A node whose root names a source must not name its own.
- **Cross-entity invariants**: rules spanning entities or documents, such as dependency targets existing, a completed stream carrying a completion block, or an origin-gated node reaching a source, are outside the schema; the state codec checks them.

## Runtime

The state scripts import `contextual-markdown@1.0.0` and `zod@4.6.7` as Bun versioned imports because the repository has no package manifest; Bun installs each on first use, so the first run on a machine needs network access.
