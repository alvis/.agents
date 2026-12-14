---
name: install
description: "Install or refresh Essential's specialist agents for Claude Code, Codex, Grok Build, or OpenCode V2, and attach startup guidance in Grok's user configuration. Use when setting up this marketplace, installing its agent team, refreshing installed definitions, or restoring Grok's plugin instructions."
requirements:
  model: routine
  effort: deliberate
---

# Install

<purpose>
Install this marketplace's agent templates and, only in Grok Build, attach its startup bootstrap. Bash and Bun must be available. This skill configures an already available Essential plugin; acquiring or enabling marketplace plugins belongs to the harness's plugin manager, or in OpenCode V2 to the `opencode.json` entry the user adds.
</purpose>

## Select the harness

<harness>
Use the active runtime: `claude`, `codex`, `grok`, or `opencode`. Determine it from the session, not from installed directories or a plugin-root variable inherited from another harness.

Resolve `scripts/install.sh` from the directory containing this loaded `SKILL.md`; ordinary shell commands need not receive hook environment variables.
</harness>

## Install or refresh

<install>
Run the resolved script with `--harness` set to the active runtime:

```bash
bash "<loaded skill directory>/scripts/install.sh" --harness grok
```

Replace `grok` with `claude`, `codex`, or `opencode` for those runtimes. Use `--destination <absolute-agent-directory>` only when the user selected a custom agent directory. Default destinations are `~/.claude/agents`, `${CODEX_HOME:-$HOME/.codex}/agents`, `${GROK_HOME:-$HOME/.grok}/agents`, and `${XDG_CONFIG_HOME:-~/.config}/opencode/agents` respectively. A custom agent destination does not relocate Grok's user configuration.

The installer validates and stitches the discovered templates before changing files. Claude and Codex discovery uses source-checkout siblings or enabled same-marketplace plugins; repeatable `--include-marketplace <name>` arguments add only marketplaces the user explicitly trusts. Grok takes each plugin's path, enablement and trust from `grok inspect --json` and requires exactly one enabled, trusted Essential there. It takes agents from Grok installs that `grok plugin list --json` records from Essential's marketplace; plugins Grok loads from Claude Code contribute only when Essential itself is loaded from the same source checkout. Discovery failures must be corrected; do not substitute a scan of installed directories.

Agent metadata and harness overlays remain authoritative. Claude receives Markdown, Codex receives TOML, Grok receives Markdown with the agent's name, description and Grok overlay fields, and OpenCode receives Markdown subagents. Grok agents carry no model or effort setting: the installer rejects `model` and `effort` in a Grok overlay, and Grok Build 2.0 ignores frontmatter `model` and `tools`, so a Grok agent runs on the session's model with its default tools. The installer also supplies the shared support files those agents need; OpenCode agents instead cite Essential's files in the marketplace checkout.

For `opencode`, the installer writes only agents and their ownership record, because OpenCode loads skills, commands, hooks, and MCP servers in place from the marketplace checkout. It takes that checkout from this Essential plugin when the plugin runs from a source checkout; otherwise it refuses and prints the command to rerun with `--repo <checkout>`. Repeatable `--plugin <name>` installs the agents of those plugins and their dependencies, with `essential` always included, and every marketplace plugin's agents without it. `--repo` and `--plugin` apply only to `opencode`, and `--include-marketplace` never does. On success the installer prints the checkout path and the `plugins` entry for `opencode.json`; give both to the user, who adds the entry, because Essential never edits that file. If an earlier copy-based OpenCode installation exists, it refuses before writing anything and lists the paths to remove; relay the list and rerun once the user has removed them.

The installer also grants the harness write access to three roots, adding each missing entry once and never turning a sandbox on: `~/.agents/states`, where work state lives (`essential:references/state.md`), and qmd's cache (`$XDG_CACHE_HOME/qmd`, default `~/.cache/qmd`) and config (`$QMD_CONFIG_DIR`, else `$XDG_CONFIG_HOME/qmd`, default `~/.config/qmd`), which `essential:scripts/qmd-index` keeps current. Per root, Claude gets a `sandbox.filesystem.allowWrite` entry for Bash, Codex a `writable_roots` entry, and Grok a `read_write` entry in the user's selected sandbox profile; Claude's file tools get an `Edit(~/.agents/states/**)` rule in `permissions.allow` for the state root only, because qmd runs the commands in its `index.yml` without asking. A sandboxed agent can still add an `update:` or `processor:` command to that file, in Claude through Bash under `allowWrite` and in Codex, Grok, and OpenCode through file tools as well; `qmd-index` updates only its own collections and refuses when one of them carries such a command, but a `qmd update` run by hand executes every one, so read `index.yml` before running one. A root that is relative, the home folder, or one containing it is refused and reported rather than granted. When the entries cannot be placed safely, such as a Codex permissions profile or a built-in Grok profile, the installer prints the line to add by hand and carries on. If qmd's `index.yml` is a symlink to a file outside the granted config root, a sandboxed `qmd-index ensure` reports `unavailable`. OpenCode V2 allows external directories by default, so nothing is granted there.

<IMPORTANT>
Only the Grok branch attaches a marked instruction to read and follow `@<absolute-path>/GROK.md` in `${GROK_HOME:-$HOME/.grok}/AGENTS.md`. It preserves other content and refreshes its own unchanged block on reinstallation. Claude and Codex installation never reads or writes that file.

Installation records owned paths and hashes under the selected agent directory's `.essential/`. Existing unowned content that differs from the generated bytes, modified owned files, and conflicting attachment ownership stop installation before changes. Resolve the reported conflict with the user; do not overwrite it manually or remove its ownership record to bypass the check. Byte-identical generated files may be adopted.
</IMPORTANT>

Reinstallation updates unchanged owned files and removes unchanged files no longer generated. It preserves edited former agents and their support files. Failed operations roll back their changes. If recovery itself fails, preserve the reported recovery files and report the incomplete operation.
</install>

## Verify and report

<verification>
Require a successful installer exit and inspect its reported destinations and installed count. Check one emitted agent definition in that destination. For Grok, also inspect the managed `AGENTS.md` block and confirm its absolute bootstrap path exists.

Start a fresh session to load the new agent definitions. In Grok, `grok inspect --json` must list the user `AGENTS.md` among its project instructions; a fresh session must then read the bootstrap and the applicable enabled-plugin payloads. A successful file write alone does not prove model compliance.

Report the harness, installed count, agent destination, Grok attachment outcome or OpenCode entry when applicable, and any preserved conflicts or recovery paths. Use `essential:uninstall` to remove this installation's unmodified managed files and Grok attachment; never suggest deleting the entire agents directory.
</verification>
