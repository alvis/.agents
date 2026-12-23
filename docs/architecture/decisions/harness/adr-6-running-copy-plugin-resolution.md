# ADR-6: Resolve installed plugins from their declared marketplace, in the copy each harness runs

📌

Plugins use a shared lookup command to find an installed dependency before running its scripts. The lookup searches the invoking plugin's own marketplace unless the plugin's manifest names another marketplace for that dependency, and it finds the dependency through the record each harness keeps of what it installed. When Claude Code runs a marketplace's plugins straight from a folder on the same computer, the lookup answers with that folder, so a hook never guesses an installation path and never runs an outdated copy.

- Status: `Accepted`
- Date: `2026-12-23`

## 🎯 Motivation

A hook is a command an app runs automatically in response to an event. When a hook in the Coding plugin needs to run a script from the Essential plugin, it must first locate Essential's installation. A plugin published from another marketplace, such as a company marketplace that builds on this one, needs the same thing: its hooks inject context through Essential's runtime, so they must find `essential` installed from this marketplace. Without a shared lookup mechanism, each hook would need its own way to find that directory, and a fixed or guessed path could miss the script or run a copy from an unrelated installation. Grok Build makes the risk concrete: it installs Coding and Essential as two separate directories whose names record no marketplace, so a Coding hook under Grok Build can find Essential only by asking Grok Build's own install record which copy came from the same marketplace.

An install record can also be right about what was installed and wrong about what runs. A user who adds a marketplace from a folder on their own computer gets its plugins from that folder: each change there reaches the next session. Claude Code's record still names the copy it made at install. A company plugin whose hooks trusted the record ran Essential's scripts from a copy more than a month old, while every other hook ran the current ones, and nothing reported the difference.

## 🧭 Context

Claude Code, Codex, and Grok Build are the apps that load plugins and run their hooks; this record calls them native harnesses. Each harness tells a hook where its own plugin is installed, but not where its dependencies are installed. Codex sets `PLUGIN_ROOT`; Grok Build sets `GROK_PLUGIN_ROOT`, `CLAUDE_PLUGIN_ROOT`, and `CURSOR_PLUGIN_ROOT` but not `PLUGIN_ROOT`; Claude Code sets `CLAUDE_PLUGIN_ROOT`.

Plugins are installed independently, even when they belong to the same marketplace, the set of plugins distributed together. Their locations depend on the harness: Claude Code records installed locations in the registry `installed_plugins.json`, and Codex uses caches with separate plugin versions per marketplace, laid out as `cache/<marketplace>/<plugin>/<version>`, the same layout as Claude Code's own cache.

Claude Code records each marketplace's source in `known_marketplaces.json`, beside that registry. A marketplace on the same computer has a source of type `directory` when the user added its folder, and of type `file` when the user added its `marketplace.json`; for both, `installLocation` names the folder. As observed in version 2.1.355, Claude Code runs such a marketplace's plugins from that folder and sets `CLAUDE_PLUGIN_ROOT` to it, while the registry's `installPath` keeps naming the copy in its cache. The catalog, `.claude-plugin/marketplace.json`, gives each plugin's place in the folder as its `source`: a path from the folder when it is `.` or starts with `./`, and otherwise a path from the catalog's `metadata.pluginRoot`.

Grok Build 2.0 installs plugins from a marketplace's `.claude-plugin/marketplace.json` and reads each plugin's `.claude-plugin/plugin.json`. It installs each plugin as a separate copy at `${GROK_HOME:-~/.grok}/installed-plugins/<name>-<hash>/`, where `<hash>` is eight hexadecimal digits, and records every copy in `${GROK_HOME:-~/.grok}/installed-plugins/registry.json`. The observed format, version `1`, keys each copy by its directory name and records its `path`, the plugins it provides under `plugins`, and the marketplace it came from under `marketplace`, whose `source_url_or_path` is the marketplace's source. The directory name carries no marketplace, and two marketplaces may publish plugins with the same name. Grok Build also loads the plugins the user installed in Claude Code, running each from its Claude Code location with `GROK_PLUGIN_ROOT` pointing there; such a plugin has no entry in Grok Build's registry.

A plugin declares its dependencies in `.claude-plugin/plugin.json`. A plain string entry names a plugin in the same marketplace. An object entry `{ "name": "essential", "marketplace": "alvis" }` names a plugin in another marketplace, which Claude Code honors only when the declaring marketplace lists that marketplace in `allowCrossMarketplaceDependenciesOn`. A marketplace's name is the `name` in its `.claude-plugin/marketplace.json`. Codex has no dependency projection, but it installs the whole plugin directory, so the `.claude-plugin/plugin.json` declaration is present in its cache too. That declaration permits access; the hook still needs to locate the installed dependency before it can use it.

## ✅ Decision

Each plugin includes a copy of a shared resolver: a command that finds an installed plugin by name. It looks in the invoking plugin's own marketplace, or in the marketplace that the invoking plugin's manifest names for that dependency, and it finds candidates only through the location or record the active harness keeps for that marketplace. All copies come from one maintained source so every hook follows the same lookup rules.

The repository keeps the maintained resolver source at `scripts/plugin-root`; the filename has no extension. The projection script at `scripts/plugin-root-projection.ts` copies it byte-for-byte to `scripts/plugin-root` inside every marketplace plugin. A plugin can therefore invoke its own copy without reaching outside its installation boundary. Downstream marketplaces copy the same file unchanged.

This resolver is the only file permitted to be duplicated across plugin directories. Every other shared behavior or asset has one owning plugin and is consumed through that declared dependency.

The resolver takes one lowercase kebab-case plugin name, such as `essential`, optionally followed by `--exec`, a resource path inside that plugin such as `scripts/domain-context.ts`, and the arguments to pass to that resource. It identifies the active native harness from `PLUGIN_ROOT`, `GROK_PLUGIN_ROOT`, or `CLAUDE_PLUGIN_ROOT` in that precedence order. It then reads the invoking plugin's `.claude-plugin/plugin.json`:

- When exactly one object dependency with the requested name names a marketplace, that lowercase kebab-case marketplace is the target.
- When the requested plugin is declared only as a plain string or as an object without a marketplace, or is not declared, the invoking plugin's own marketplace is the target. A declaration that names the invoking plugin's own marketplace behaves the same way.
- When object dependencies name the requested plugin with conflicting or malformed marketplaces, or the manifest cannot be parsed, the resolver fails.

Without `--exec`, on success it writes the canonical absolute plugin root (the resolved installation directory) followed by one newline to standard output; otherwise it exits with status 1 and no output. With `--exec`, it replaces itself with `bun` running the resource from the resolved root with the remaining arguments. It refuses, with status 1, a diagnostic on standard error and nothing run, a resource path that is absolute, has a `.` or `..` segment, or contains anything other than letters, digits, `.`, `_`, `-`, and `/`; a resource that is not a regular file; and a resource whose real location, after following symbolic links, lies outside the resolved root. A failed lookup in this mode also explains itself on standard error.

A neighbor answers first. When the invoking plugin runs from `plugins/<name>` in its marketplace's own folder, as a local marketplace's plugins can under Claude Code and as the plugins that Grok Build loads from there can, the plugin beside it with the requested name answers before Claude Code's registry or any cache is read, whether or not it is installed. This holds only when the target is the marketplace whose `.claude-plugin/marketplace.json` encloses both, so a dependency declared in another marketplace never resolves to an unrelated neighbor.

For Claude Code, the resolver otherwise selects the requested plugin from the target marketplace in `installed_plugins.json`; only when no marketplace is declared must the invoking plugin's location appear there, because the registry is then the only record of its own marketplace. A plugin loaded from a local directory therefore resolves a declared dependency without being installed itself. When `known_marketplaces.json` gives the target marketplace a `directory` or `file` source, the resolver answers with the plugin's folder below `installLocation`, where that marketplace's catalog places it. It answers with the path the registry records for every other source, and when the folder no longer provides the plugin. A local marketplace that keeps its plugins outside `plugins/` has no neighbors to find, and the registry does not list the folder its plugins run from, so there a dependency on a plugin of the same marketplace must name that marketplace.

For Codex, and for a plugin Grok Build runs from Claude Code's cache, it uses the target marketplace's cache; within its own marketplace it prefers the same installed version, and in every other marketplace it accepts only a single valid installed candidate.

For a plugin Grok Build installed itself, the resolver reads `${GROK_HOME:-~/.grok}/installed-plugins/registry.json`:

1. It finds the invoking plugin's entry: the one whose `path` is the invoking plugin's root.
2. It takes that entry's `marketplace.source_url_or_path` as the invoking plugin's marketplace source.
3. It selects the one entry from the same source whose `plugins` provide the requested name. No such entry, or more than one, fails the lookup.

Under Grok Build, a declared marketplace is honored only when it equals the invoking plugin's own marketplace name, the `name` in that source's `.claude-plugin/marketplace.json`, read from the source directory for a local source and from Grok Build's cached clone under `${GROK_HOME:-~/.grok}/marketplace-cache/` whose origin is the recorded source for a remote one; a dependency from any other marketplace fails. A plugin whose root has no entry in that registry is one Grok Build loaded from Claude Code, and it resolves through the source-layout and cache rules above.

Every candidate must contain a harness manifest, the plugin's identity file, whose declared name equals the requested name: `.codex-plugin/plugin.json` or `.claude-plugin/plugin.json` under Codex, and `.claude-plugin/plugin.json` under Claude Code and Grok Build.

Hooks that need Essential invoke their own copy of the resolver with `essential --exec` and the required `essential:scripts/...` resource, so the hook command remains a single script call. They never assume Essential is in a neighboring directory or at the same depth in a cache as the calling plugin.

## 🔀 Alternatives considered

Guessing a dependency's location from the calling plugin's folder would tie hooks to a particular installation layout. Because the native harnesses use different layouts, a guessed path could miss the dependency or reach an unrelated installation.

Letting a downstream marketplace ship inline hook commands that print its payloads avoids the resolver, but it bypasses Essential's runtime and loses delivery receipts, context gating, and re-injection after compaction. Vendoring a modified resolver into the downstream marketplace would fork the one permitted duplicate.

Keeping Claude Code's recorded copy current would leave the lookup as simple as reading one file. It needs either a new version number for every change to a plugin or a reinstall by the user after each one, and a missed step fails silently. Answering with another marketplace's folder without reading the registry would run a plugin that the user never installed.

Under Grok Build, matching a registry entry by marketplace name across every recorded source would honor a declared marketplace without reading the invoking plugin's own source. Marketplace names are not unique, so two sources can share one, and the resolver could run a copy from an unrelated marketplace. Globbing `installed-plugins/<name>-*` for the requested plugin has the same flaw: the directory name records the plugin but not its marketplace, so any marketplace's same-named plugin would match.

## ⚖️ Consequences

Every plugin carries one small identical resolver, which costs space and requires the projection to stay current. In return, all discovery policy remains in one source file and is copied mechanically. A downstream marketplace can rely on this marketplace's runtime by declaring the dependency with its marketplace, and nothing outside that declaration widens the search. If an installation is missing, ambiguous, malformed, from an undeclared marketplace, or has a manifest that names a different plugin, the resolver exits without running the dependency script. Grok Build cannot resolve a dependency from another marketplace, because its registry records each marketplace by source, and a declared name could match several sources. Under Claude Code, a hook and the plugins it depends on run the same revision of a local marketplace, including changes its owner has not finished. The lookup relies on Claude Code continuing to run such plugins in place; if a later release runs its cached copies instead, the two can differ until the resolver follows. The Grok Build lookup relies on a registry format and, for a declared marketplace from a remote source, a cache layout that Grok Build does not document; if a later release changes either, the lookup fails closed until the resolver follows. A plugin installed both in Claude Code and in Grok Build can load twice under Grok Build, and each copy resolves its dependencies through its own record. Adding a native harness requires extending the canonical resolver and its behavior tests before any hook can rely on that harness.
