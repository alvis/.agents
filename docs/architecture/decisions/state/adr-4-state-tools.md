# ADR-4: Reach MDCX work state only through four MCP tools

📌

Agents read and change a repository's MDCX work state through four tools served by Essential, `state_find`, `state_read`, `state_update`, and `state_stream`, and a PreToolUse guard refuses every other route to `.mdcx` state. The tools return prose without hashes, edit one node at a time, and report every node that cites a changed one, so a state session costs fewer tokens and a write can no longer leave a document malformed.

- Status: `Accepted`
- Date: `2026-12-12`

## 🎯 Motivation

An agent finishing a task today runs `cat` and `sed` over whole `.mdcx` files, then writes a Python patch that computes content hashes and bumps revisions itself. Across 218 recorded sessions from 2026-12-08 to 2026-12-12, a state-touching session spent about 6.0k tokens on state, against 4.7k before MDCX, and 35 of 206 MDCX-era writes (17%) failed validation and were resent. Streams still in Markdown are refused outright. An edit to one node also silently contradicts every node that cites it, because nothing reports the citing nodes. Left alone, every session keeps paying the extra tokens, patch failures keep stalling work, and recorded evidence drifts from the nodes it names.

## 🧭 Context

Work state is the set of `.mdcx` documents under the home state root that [ADR-3](adr-3-home-state-root.md) places; [state-format.md](../../../../plugins/essential/references/state-format.md) owns how they are decoded and validated, and [state-systems.md](../../../../plugins/essential/references/state-systems.md#access-boundary) owns who may write them. Writers hold a lease ([lease.md](../../../../plugins/essential/directions/lease.md)) and write through `plugins/essential/scripts/state-transaction.ts`, the one atomic multi-document write path.

A node is one annotated block, such as a task or a journal event, addressed by its ref. Evidence on a node carries a locator: a URI, plus an optional hash and revision that hint whether the cited content changed. Today those hashes cover whole files and are written but never verified on read.

Codex delivers MCP tool calls to PreToolUse hooks as `mcp__<server>__<tool>`, as the native guard rows of [`COMPATIBILITY.md`](../../../../COMPATIBILITY.md) show, and Claude Code does the same. Grok Build runs its PreToolUse validators too, but names MCP tools `<server>__<tool>`, so they do not match the guard's registrations. [Harness projections](../../harness-projections.md) owns the projection differences.

## ✅ Decision

MDCX state is reached only through four MCP tools, and every other route is refused. The tools speak in nodes and prose; the agent never sees a hash, a line number, or a raw file.

- **Tools.** Essential serves `state_find`, `state_read`, `state_update`, and `state_stream` from one stdio server, registered through the plugin manifest's `mcpServers` as `plugins/web/.mcp.json` does. They are generic over every state document kind, with presets for reads that span nodes. `essential:references/state-tools.md` owns the input types, selectors, and ops.
  - `state_find` searches by OR terms, regex, scope, kind, attribute, phase, or meaning through qmd, and traces back links: `refersTo` with a `depth` follows attribute refs, link targets, and inline annotation refs across documents and streams.
  - `state_read` returns prose with markup and escapes stripped and commit ids shortened to seven characters. It selects by ref, ref span, type, attribute, field, section, row, `around`, or time; only a parse error ever cites a line. Defaults are narrow fields with capped summaries. `section` accepts a list, an `outline` view returns the heading tree, `doc: 'decision'` without a slug lists the decisions, and a selector that matches nothing replies with the valid refs and headings. `brief` and `runnable` are the documented entry reads, and lists render as positional fields under one header line.
  - `state_update` applies a list of ops atomically through the lease and `state-transaction.ts`. `set` takes `expect`, `replace` requires exactly one match, and `dryRun` previews without writing. It refuses plan, charter, and history, which change only through `essential:plan` and `state_stream`'s `approve-plan`, and an `approved` or `legacy` approval whose subject resolves to a plan or charter, since nothing checks an appended node for the user's receipt; a `requested`, `rejected`, or `withdrawn` node for a plan or charter grants nothing, so it is allowed and the user can retract an approval through the tool. Approvals and actors only grow: an op may append a node at the end and nothing else. The server names the caller from the caller record the state guard writes before each call, and a write without one is refused unless the harness opts into advisory mode, where the server treats the caller as the main agent. Through `state_update` the main agent can still append an `approved` node for any file other than a plan or charter, and a risk acceptance or a revision may link it, and can append a `party: human` actor; such an approval or actor is trusted at the main agent's word, as it is through the state-write CLI, because `approvalOf` checks no receipt. An approval ledger refuses a legacy node, which records a migration the tools never run and would approve whatever a migrated document's origin names. An agent's own memory is written without a lease when the call names `agent` and no `stream`, in a call of its own and by a subagent only for its own memory: through one atomic replace, refused as stale when the file moved, with its path checked for symbolic links before and after the write; a write found to have landed outside `memories/<agent>/MEMORY.mdcx` under the state root is reported as `write_failed`, naming where it landed. A call that names an agent refuses any op whose slug or memory path names a different agent. It rebuilds derived documents, rolls a full journal into a new segment, and warns past the size and memory limits, which are soft: a write is never refused for size (`essential:references/output-manifest.md`). Every reply lists what changed and every node that cites a changed or removed node.
  - `state_stream` carries the lifecycle: open, resume, status, lease, check-plan, approve-plan, checkpoint, handover, submit, complete, reopen, check, publish, park, unpark, and archive. `check` takes a scope, `work` for one stream or `state` for the state-wide doctor. `essential:references/state-tools.md` owns each action's inputs and effect. The server holds the lease token for the session and the first write acquires the lease. A live lease is taken over only when the user asks.
- **Node-addressed edits.** A write splices only the edited nodes, so every other byte of the document is unchanged. The splice comes from `contextual-markdown`'s `select`, `hash`, and `patch`.
- **Node-scoped hashes.** A hash covers only the node it cites, as its canonical content without position. Its tag names both the canonical form and the algorithm, and `state-format.md` owns the encoding. Only a reference to a whole file keeps a whole-file hash. The tools verify hashes and report the result in words, such as a node changed since it was recorded, and never print one. An unknown tag is reported as "cannot verify", never as "changed". An untagged or whole-file hash in a migrated file is reported as "unverified (legacy hash)" and is never treated as a mismatch.
- **URI-only evidence.** An agent writes evidence as a URI alone, which is the locator. It may add `revision`, the commit the URI was observed at, as a change-detection hint only. The tool fills in any receipt hash itself.
- **State guard.** A PreToolUse hook, `state-guard`, refuses raw `.mdcx` state access: the file tools, any shell command naming a state `.mdcx` path (absolute, `~`, `$HOME`, or relative while the working directory is inside the state root), including one that runs an essential script such as the doctor's, whose check `state_stream`'s `check` runs instead, recursive reads and globs into the state root that reach `.mdcx` files, and qmd queries on the state collections. Where the harness identifies the calling subagent, the guard also refuses that subagent's `state_update` and the writing `state_stream` actions, except a subagent's update to its own agent memory; `state_find`, `state_read`, and the read-only `state_stream` actions `status` and `check` stay open to it. The guard enforces this in Claude Code and Codex. In Grok Build, whose tool names it does not match, it writes no caller record, so the server refuses every write through the tools there: Grok reads state through them and writes none. Codex's subagent identification is unverified, so the subagent rule there is advisory until a recorded payload shows it. The only code exempt is what the guard never sees, the tool server and hooks.
- **Other files in the state root.** Files that are not MDCX stay directly readable and writable: `artifacts/`, `spec/`, `lease.json`, and checkpoint JSON.
- **Usage guide.** `essential:references/state-tools.md` also owns the recipes and one rule: when real work needs state access the tools cannot give, the agent stops that part, tells the user, and suggests a pull request to the [alvis/.agents](https://github.com/alvis/.agents) repository; it never works around the guard. Each tool description, the guard's refusal, and the unsupported reply point to it.

### Legacy streams are read again

[#220](https://github.com/alvis/.agents/pull/220) cut the runtime over to MDCX and made every reader refuse a legacy `.md` stream with `migration_required`, leaving [#221](https://github.com/alvis/.agents/pull/221)'s Doctor migration as the only way forward. That refusal is lifted:

- Existing state files stay byte-for-byte as they are. Legacy streams are neither migrated nor rewritten.
- A legacy `.md` stream is read and written directly under the state-write lease, as before #220. The tools name a legacy stream and its path and stay out of it.
- A stream is legacy when its directory holds `state.md` and no `state.mdcx`; the tools never create MDCX documents inside it.
- A legacy root document (`overview.md`, `actors.md`, `backlogs.md`, or an agent's `MEMORY.md`) never stands in for its `.mdcx` counterpart: MDCX work uses or creates the `.mdcx` beside it, and the legacy file stays as written and is listed as legacy state. A repository with legacy root documents therefore keeps working in MDCX without migration.
- The migrator and the `migration_required` refusals are removed. The structural doctor stays: it diagnoses an MDCX stream that does not parse or violates an invariant, and reports a legacy stream as legacy without reading its content. [#490](https://github.com/alvis/.agents/pull/490)'s reader of legacy tables and root headers served only the migrator, so it goes with it.

## 🔀 Alternatives considered

- **Keep raw access and add a read script.** It leaves the guard's absence in place, so agents keep hand-building patches and re-reading whole files.
- **One tool per document kind or view.** The usage inventory showed such a list cannot keep up with the document kinds, so tools are generic with a few presets and domain ops.
- **A fifth tool for back links.** It would reopen the four-tool set; the trace is a `state_find` mode plus the citing nodes in every write reply.
- **Block-only addressing.** It cannot reach inline attribute refs, which evidence and links use.
- **Line-number ranges.** They break on any edit above them; node refs do not.
- **Whole-file hashes in evidence.** Any unrelated edit to the file invalidates every receipt that cites it.
- **Migrate legacy streams, or rewrite migrated files to drop repeated hashes.** Declined; existing state stays as written.

## 🤝 Accepted Trade Offs

- Codex starts a plugin's MCP server in the plugin folder and passes it no plugin-root variable, so Essential's Codex manifest names its own `.codex-mcp.json`, whose launcher takes the folder it starts in, and the server locates the state root from the directory the guard records with each call; a call without a record has no project there and is refused.
- Grok Build is read-only through the tools: it loads the Claude plugin's `.mcp.json`, which enforces the caller rule, and no guard there writes caller records. The user chose this over an advisory mode, which Grok cannot be given without an MCP configuration of its own. Grok agents that must write state edit the files by hand, which nothing in Grok refuses.
- OpenCode V2 gets the tools through the adapter's MCP projection, which substitutes the plugin's checkout folder for the plugin root and sets `ESSENTIAL_STATE_GUARD=advisory`, but no guard, because the outcome is met in Claude Code and Codex and the user declined porting it; every call there runs as the main agent's, and `COMPATIBILITY.md` must disclose the gap in a row.
- Subagents lose direct state writes, which go through the main agent; this buys a single writer under the lease. Where a harness cannot identify the calling subagent, the subagent rule is advisory there and `COMPATIBILITY.md` says so.
- A need the tools cannot meet stops the agent and asks the user for a pull request instead of letting it work around the guard; this buys a guard with no silent exceptions.
- Legacy `.md` streams stay outside the tools, so they keep their hand-edited risks; this buys untouched history and no migration.

## ⚖️ Consequences

Reading and writing state become one call each, the tools report stale edits and citing nodes instead of leaving them to be found, and a write either lands whole or writes nothing. Receipts survive unrelated edits because their hashes cover one node, and a normalizer change cannot invalidate old ones because each hash names its version and the server keeps every version still in use.

The server holds the lease token only while it lives, since a stdio server lasts as long as its session. If the server restarts, the next write re-acquires the lease, and losing the token must never strand the lease.

Success is measured per need, not per session. A probe replayed one session's state reads as selector queries and compared each with the same need served from the Markdown-era copy. The test over the replayed read needs is that both the total and the median per need cost less than the same needs served from the Markdown copy. The per-session figure against the 4.7k average is reported for information only. The probe's gaps, wide default fields, single-section reads, no outline, undefined decision listing, and unhelpful empty selectors, are addressed by the read defaults above.

State access now depends on a running MCP server and a hook that must deliver tool identity, so a harness that changes either breaks enforcement and the compatibility matrix must be kept current. The server and guard add a surface that each harness's projection must carry, and backing up work state is unchanged from ADR-3.
