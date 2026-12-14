#!/usr/bin/env bun
/** Project this marketplace into an OpenCode V2 config directory. */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  cpSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";

import {
  injectRequirementsLine,
  loadAgentSources,
  readAgentRequirements,
} from "../plugins/essential/skills/install/scripts/stitch_agent.ts";
import type { AgentSources } from "../plugins/essential/skills/install/scripts/stitch_agent.ts";

import { resolveHookReceipts } from "./opencode_hook_receipts.ts";

import type { HookReceipt } from "./opencode_hook_receipts.ts";

type JsonObject = Record<string, unknown>;

// Path(__file__).resolve().parents[1]: fully symlink-resolved so containment
// checks agree with resolvePath even under macOS /var or /tmp aliases.
const ROOT = realpathSync(resolve(import.meta.dirname, ".."));
const MARKETPLACE_PATH = join(ROOT, ".claude-plugin", "marketplace.json");
const ADAPTER_PATH = join(ROOT, "scripts", "opencode_adapter.js");
const CONTRACT_PATH = join(ROOT, "scripts", "opencode_contract.json");
const MANIFEST_RELATIVE_PATH = "alvis/manifest.json";
const ADAPTER_RELATIVE_PATH = "plugins/alvis-marketplace.js";
/** the V1 installer's manager, which also named its state folder */
const V1_MANAGER = "alvis-opencode-v1";
/** the V1 adapter's plugin factory was a named export; the V2 adapter exports a default object */
const V1_ADAPTER_EXPORT_PATTERN =
  /\bexport\s+(?:const|let|var|(?:async\s+)?function)\s+AlvisMarketplace\b|\bexport\s*\{[^}]*\bAlvisMarketplace\b/;
const SKILL_LINK_PATTERN = /(\]\()([^)\s]+)(\))/g;
const JSON_RELATIVE_PATH_PATTERN = /"(\.\.?\/[^"\\]+)"/g;
const SKILL_DIRECTORY_PATH_PATTERN =
  /(\$(?:\{)?(?:[A-Z][A-Z0-9_]*_)?SKILL_DIR(?:\})?)\/\.\.\/\.\./g;
const PROJECTED_TEXT_SUFFIXES = new Set([
  ".js",
  ".json",
  ".md",
  ".py",
  ".sh",
  ".toml",
  ".ts",
]);
/**
 * V2 drops an agent color that is not `#rrggbb`, so each Claude color name maps
 * to its Tailwind 500 shade, a mid-tone that stays legible on light and dark themes
 */
const OPEN_CODE_COLOR_BY_CLAUDE_COLOR: Readonly<Record<string, string>> = {
  blue: "#3b82f6",
  cyan: "#06b6d4",
  green: "#22c55e",
  magenta: "#d946ef",
  orange: "#f97316",
  purple: "#a855f7",
  red: "#ef4444",
  yellow: "#eab308",
};

/** one entry of a V2 agent `permissions` list; OpenCode applies the last entry whose action and resource match */
interface PermissionRule {
  readonly action: string;
  /** glob whose `*` crosses `/`; OpenCode expands a leading `~/` for path actions */
  readonly resource: string;
  readonly effect: "allow" | "ask" | "deny";
}

interface ReadOnlyAgentPolicy {
  readonly hook_sha256: string;
  /** ordered so every broad deny precedes the narrower allow that reopens the memory folder */
  readonly rules: readonly PermissionRule[];
}

/**
 * actions a fenced reviewer keeps under its deny-all base: the built-in reading tools, and the
 * projected read-only MCP tools, whose action is `<server>_<tool>`; every other action, such as
 * `subagent`, worktree, automation or a generator, stays denied so no delegate can write for it
 */
const READ_ONLY_ACTIONS = [
  "read",
  "glob",
  "grep",
  "webfetch",
  "websearch",
  "skill",
  "question",
  "state_state_read",
  "state_state_find",
  "state_state_stream",
  "context7_*",
  "grep_*",
] as const;

/** the host's own secret-file read rules, restated because the reviewer's later `read *` allow would otherwise win over them */
const SECRET_READ_RULES: readonly PermissionRule[] = [
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
];

/** the home state root; edit and external_directory resources outside the project are absolute paths */
const STATE_ROOT_GLOB = "~/.agents/states";

/** path forms that could step out of the memory folder if a resource is matched before normalisation; mirrors the Claude fence's refusals */
const TRAVERSAL_GLOBS = ["*/../*", "*/..", "*/./*", "*//*"] as const;

/** state-root subtrees a critic's memory glob could otherwise reach before its own folder, because OpenCode's `*` crosses `/`; mirrors the Claude fence */
const MEMORY_GLOB_ESCAPES = [
  "memories/*",
  "works",
  "archive",
  "journals",
  "backlogs",
  "notion",
] as const;

/** rules that reopen only a fenced critic's own memory folder, under `essential:templates/memory.md`, after the deny-all base */
function criticMemoryRules(action: string, name: string): readonly PermissionRule[] {
  const deny = (resource: string): PermissionRule => ({ action, resource, effect: "deny" });
  return [
    { action, resource: `${STATE_ROOT_GLOB}/*/memories/${name}/*`, effect: "allow" },
    ...MEMORY_GLOB_ESCAPES.map((subtree) =>
      deny(`${STATE_ROOT_GLOB}/*/${subtree}/*memories/${name}/*`),
    ),
    ...TRAVERSAL_GLOBS.map(deny),
  ];
}

/** a deny-all fence that keeps reading and reopens writes to the critic's memory folder alone */
function criticMemoryPolicy(name: string, hookSha256: string): ReadOnlyAgentPolicy {
  return {
    hook_sha256: hookSha256,
    rules: [
      // V2 allows every action, outside folders included, unless a later rule denies it
      { action: "*", resource: "*", effect: "deny" },
      ...READ_ONLY_ACTIONS.map(
        (action): PermissionRule => ({ action, resource: "*", effect: "allow" }),
      ),
      ...SECRET_READ_RULES,
      ...criticMemoryRules("edit", name),
      ...criticMemoryRules("external_directory", name),
    ],
  };
}

const READ_ONLY_AGENT_POLICIES: Readonly<Record<string, ReadOnlyAgentPolicy>> = {
  "aesthetic-evaluator": criticMemoryPolicy(
    "aesthetic-evaluator",
    "c77063f84800825f7ee3e573d322b3f1f1d3846c416d01e93313582be473cd28",
  ),
  "code-quality-critic": criticMemoryPolicy(
    "code-quality-critic",
    "a99f2110f85073954a688ad15eee1a9b64580b749b75525c69524d74f21038cc",
  ),
};

/** Raised when the projection cannot be completed safely. */
class ProjectionError extends Error {}

function readJsonObject(path: string): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ProjectionError(
      `cannot read JSON object ${path}: ${String(error)}`,
    );
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ProjectionError(`expected JSON object in ${path}`);
  }
  return value as JsonObject;
}

let cachedContract: JsonObject | undefined;

function projectionContract(): JsonObject {
  if (cachedContract !== undefined) return cachedContract;
  const contract = readJsonObject(CONTRACT_PATH);
  const manager = contract.manager;
  const schemaVersion = contract.schema_version;
  const separator = contract.skill_separator;
  if (typeof manager !== "string" || manager === "") {
    throw new ProjectionError(`invalid manager in ${CONTRACT_PATH}`);
  }
  if (!Number.isInteger(schemaVersion) || (schemaVersion as number) < 1) {
    throw new ProjectionError(`invalid schema version in ${CONTRACT_PATH}`);
  }
  if (separator !== "-") {
    throw new ProjectionError(
      `unsupported skill separator in ${CONTRACT_PATH}`,
    );
  }
  cachedContract = contract;
  return contract;
}

function contractString(key: string): string {
  const value = projectionContract()[key];
  if (typeof value !== "string" || value === "") {
    throw new ProjectionError(`invalid ${key} in ${CONTRACT_PATH}`);
  }
  return value;
}

function contractSchemaVersion(): number {
  return projectionContract().schema_version as number;
}

/** Resolve symlinks in the longest existing prefix, like Path.resolve(strict=False). */
function resolvePath(...input: readonly string[]): string {
  const absolute = resolve(...input);
  const missing: string[] = [];
  let probe = absolute;
  for (;;) {
    try {
      return join(realpathSync(probe), ...missing.reverse());
    } catch {
      const parent = dirname(probe);
      if (parent === probe) return absolute;
      missing.push(basename(probe));
      probe = parent;
    }
  }
}

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === "" ||
    (!path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      path !== ".." &&
      !isAbsolute(path))
  );
}

/**
 * The user's home directory, honoring $HOME before the platform lookup like
 * Python's expanduser — Bun's homedir() skips $HOME, which would send a
 * caller-provided environment to the real home.
 */
function homeDirectory(): string {
  return process.env.HOME ?? homedir();
}

function expandUser(value: string): string {
  return value.startsWith("~") ? `${homeDirectory()}${value.slice(1)}` : value;
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function fileDigest(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** a target's installer state directory under the given manager's folder */
function managerStateDirectory(manager: string, target: string): string {
  const stateHome =
    process.env.XDG_STATE_HOME ?? join(homeDirectory(), ".local", "state");
  return resolvePath(expandUser(stateHome), manager, sha256Text(target));
}

function stateDirectory(target: string): string {
  return managerStateDirectory(contractString("manager"), target);
}

function ownershipPath(target: string): string {
  return join(stateDirectory(target), "ownership.json");
}

/**
 * Lists the paths of a V1 projection of the target that the user must remove.
 *
 * @param target OpenCode config directory being projected
 * @returns absolute paths, empty when no V1 artefact is present
 */
function v1ProjectionPaths(target: string): readonly string[] {
  const found = new Set<string>();
  const v1State = managerStateDirectory(V1_MANAGER, target);
  if (pathExists(v1State)) found.add(v1State);
  const manifestPath = join(target, MANIFEST_RELATIVE_PATH);
  const manifest = readOptionalJsonObject(manifestPath);
  if (manifest?.manager === V1_MANAGER) {
    found.add(join(target, "alvis"));
    const managedPaths = Array.isArray(manifest.managed_paths)
      ? manifest.managed_paths.filter((path) => typeof path === "string")
      : [];
    for (const path of managedPaths) {
      const unit = v1RemovalUnit(normalizedParts(path));
      if (unit !== undefined && pathExists(join(target, unit))) {
        found.add(join(target, unit));
      }
    }
  }
  const adapterPath = join(target, ADAPTER_RELATIVE_PATH);
  if (
    lstatSync(adapterPath, { throwIfNoEntry: false })?.isFile() === true &&
    V1_ADAPTER_EXPORT_PATTERN.test(readFileSync(adapterPath, "utf8"))
  ) {
    found.add(adapterPath);
  }
  return [...found];
}

/** the smallest path that removes a V1 managed file with the artefact owning it, or undefined for an unsafe path */
function v1RemovalUnit(parts: readonly string[]): string | undefined {
  if (parts.length === 0 || parts.includes("..")) return undefined;
  if (parts[0] === "alvis") return "alvis";
  if (parts[0] === "skills" && parts.length >= 2) return `skills/${parts[1]}`;
  return parts.join("/");
}

/** Stops before any write when a V1 projection occupies the target; V1 artefacts are never removed or migrated. */
function rejectV1Projection(target: string): void {
  const paths = v1ProjectionPaths(target);
  if (paths.length > 0) {
    throw new ProjectionError(
      [
        "an OpenCode V1 projection blocks this install; remove these paths, then rerun:",
        ...paths.map((path) => `  ${path}`),
      ].join("\n"),
    );
  }
}

/** a JSON object at a regular file, or undefined when absent, a symlink, or unparseable */
function readOptionalJsonObject(path: string): JsonObject | undefined {
  if (lstatSync(path, { throwIfNoEntry: false })?.isFile() !== true) {
    return undefined;
  }
  try {
    return readJsonObject(path);
  } catch {
    // an unreadable manifest is not V1 evidence; the managed-manifest check reports it
    return undefined;
  }
}

function transactionPath(target: string): string {
  return join(stateDirectory(target), "transaction.json");
}

/** True when a path or broken symlink occupies a location. */
function pathExists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function fsyncDirectory(directory: string): void {
  const descriptor = openSync(
    directory,
    constants.O_RDONLY | (constants.O_DIRECTORY ?? 0),
  );
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function writeDurableJson(path: string, value: JsonObject): void {
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.tmp`,
  );
  try {
    const descriptor = openSync(temporary, "wx");
    try {
      writeSync(descriptor, `${ensureAscii(JSON.stringify(value, null, 2))}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    chmodSync(temporary, 0o600);
    renameSync(temporary, path);
    fsyncDirectory(dirname(path));
  } finally {
    if (existsFollowing(temporary)) unlinkSync(temporary);
  }
}

function removeDurableFile(path: string): void {
  if (existsFollowing(path)) {
    unlinkSync(path);
    fsyncDirectory(dirname(path));
  }
}

function existsFollowing(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function ownershipRecord(target: string, manifestPath: string): JsonObject {
  return {
    manager: contractString("manager"),
    schema_version: contractSchemaVersion(),
    target,
    manifest_sha256: fileDigest(manifestPath),
  };
}

/** Render non-ASCII as lowercase \uXXXX escapes, like json.dumps(ensure_ascii=True). */
function ensureAscii(text: string): string {
  return text.replace(/[\u0080-\u{10FFFF}]/gu, (character) => {
    const code = character.codePointAt(0)!;
    if (code <= 0xffff) return `\\u${code.toString(16).padStart(4, "0")}`;
    const offset = code - 0x10000;
    const high = 0xd800 + (offset >> 10);
    const low = 0xdc00 + (offset & 0x3ff);
    return `\\u${high.toString(16).padStart(4, "0")}\\u${low
      .toString(16)
      .padStart(4, "0")}`;
  });
}

function renderCanonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(renderCanonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value as JsonObject)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${renderCanonical((value as JsonObject)[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function canonicalJson(value: unknown): string {
  return ensureAscii(renderCanonical(value));
}

function readValidOwnership(target: string, manifestPath: string): JsonObject {
  const recordPath = ownershipPath(target);
  const info = lstatSync(recordPath, { throwIfNoEntry: false });
  if (!info || !info.isFile()) {
    throw new ProjectionError(
      `managed manifest has no authenticated ownership record: ${manifestPath}`,
    );
  }
  const record = readJsonObject(recordPath);
  const expected = ownershipRecord(target, manifestPath);
  if (canonicalJson(record) !== canonicalJson(expected)) {
    throw new ProjectionError(
      `managed manifest ownership does not match ${recordPath}`,
    );
  }
  return record;
}

function rejectSourceSymlinkComponents(
  sourcePath: string,
  pluginName: string,
): void {
  const pathFromRoot = relative(ROOT, sourcePath);
  if (
    pathFromRoot === "" ||
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(pathFromRoot)
  ) {
    throw new ProjectionError(
      `invalid plugin source for ${pluginName}: ${sourcePath}`,
    );
  }
  let currentPath = ROOT;
  for (const component of pathFromRoot.split(/[\\/]/).filter(Boolean)) {
    currentPath = join(currentPath, component);
    const info = lstatSync(currentPath, { throwIfNoEntry: false });
    if (!info) return;
    if (info.isSymbolicLink()) {
      throw new ProjectionError(
        `plugin source contains symlink component for ${pluginName}: ${currentPath}`,
      );
    }
  }
}

function marketplacePlugins(): Record<string, string> {
  const marketplace = readJsonObject(MARKETPLACE_PATH);
  const entries = marketplace.plugins;
  if (!Array.isArray(entries)) {
    throw new ProjectionError(`missing plugins array in ${MARKETPLACE_PATH}`);
  }
  const pluginsByName: Record<string, string> = {};
  for (const entry of entries) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ProjectionError("marketplace plugin entries must be objects");
    }
    const record = entry as JsonObject;
    const name = record.name;
    const source = record.source;
    if (typeof name !== "string" || typeof source !== "string") {
      throw new ProjectionError(
        "marketplace plugins require string name and source",
      );
    }
    const sourcePath = resolve(ROOT, source);
    rejectSourceSymlinkComponents(sourcePath, name);
    const pluginRoot = resolvePath(sourcePath);
    const pluginInfo = existsFollowing(pluginRoot)
      ? statSync(pluginRoot)
      : undefined;
    if (!isInside(ROOT, pluginRoot) || !pluginInfo?.isDirectory()) {
      throw new ProjectionError(`invalid plugin source for ${name}: ${source}`);
    }
    if (name in pluginsByName) {
      throw new ProjectionError(`duplicate marketplace plugin ${name}`);
    }
    pluginsByName[name] = pluginRoot;
  }
  return pluginsByName;
}

function pluginDependencies(
  pluginRoot: string,
  expectedName: string,
): readonly string[] {
  const manifestPath = join(pluginRoot, ".claude-plugin", "plugin.json");
  const manifest = readJsonObject(manifestPath);
  if (manifest.name !== expectedName) {
    throw new ProjectionError(`plugin name mismatch in ${manifestPath}`);
  }
  const dependencies = manifest.dependencies ?? [];
  if (
    !Array.isArray(dependencies) ||
    !dependencies.every((dependency) => typeof dependency === "string")
  ) {
    throw new ProjectionError(
      `dependencies must be strings in ${manifestPath}`,
    );
  }
  return dependencies as readonly string[];
}

function resolvePlugins(
  selectedPlugins: readonly string[],
  pluginsByName: Readonly<Record<string, string>>,
): readonly string[] {
  const resolved: string[] = [];
  const visiting: string[] = [];

  function visit(name: string): void {
    if (resolved.includes(name)) return;
    if (visiting.includes(name)) {
      throw new ProjectionError(
        `plugin dependency cycle: ${[...visiting, name].join(" -> ")}`,
      );
    }
    const pluginRoot = pluginsByName[name];
    if (pluginRoot === undefined) {
      throw new ProjectionError(`unknown plugin ${name}`);
    }
    visiting.push(name);
    for (const dependency of pluginDependencies(pluginRoot, name))
      visit(dependency);
    visiting.pop();
    resolved.push(name);
  }

  for (const selectedPlugin of selectedPlugins) visit(selectedPlugin);
  return resolved;
}

function projectTarget(
  scope: "project" | "user",
  projectRoot?: string,
): string {
  if (scope === "user") {
    if (projectRoot !== undefined) {
      throw new ProjectionError(
        "--project-root is valid only with --scope project",
      );
    }
    const configHome =
      process.env.XDG_CONFIG_HOME ?? join(homeDirectory(), ".config");
    return resolvePath(expandUser(configHome), "opencode");
  }
  let root = projectRoot;
  if (root === undefined) {
    const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
    });
    if (result.status !== 0 || result.stdout === null) {
      throw new ProjectionError(
        "project scope requires a Git worktree or --project-root",
      );
    }
    root = result.stdout.toString().trim();
  }
  const resolvedRoot = resolvePath(expandUser(root));
  let rootInfo;
  try {
    rootInfo = statSync(resolvedRoot);
  } catch {
    throw new ProjectionError(
      `project root is not a directory: ${resolvedRoot}`,
    );
  }
  if (!rootInfo.isDirectory()) {
    throw new ProjectionError(
      `project root is not a directory: ${resolvedRoot}`,
    );
  }
  return join(resolvedRoot, ".opencode");
}

function worktreeFiles(sourceRoot: string): readonly string[] {
  const repositoryRelativeRoot = relative(ROOT, sourceRoot)
    .split("\\")
    .join("/");
  if (
    repositoryRelativeRoot === "" ||
    repositoryRelativeRoot === ".." ||
    repositoryRelativeRoot.startsWith("../")
  ) {
    throw new ProjectionError(
      `source root is outside the repository: ${sourceRoot}`,
    );
  }
  const gitDirectoryResult = spawnSync(
    "git",
    ["rev-parse", "--absolute-git-dir"],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (
    gitDirectoryResult.status !== 0 ||
    typeof gitDirectoryResult.stdout !== "string" ||
    gitDirectoryResult.stdout.trim() === ""
  ) {
    const detail =
      typeof gitDirectoryResult.stderr === "string" &&
      gitDirectoryResult.stderr.trim() !== ""
        ? gitDirectoryResult.stderr.trim()
        : `exit ${gitDirectoryResult.status ?? "unknown"}`;
    throw new ProjectionError(`cannot resolve source repository: ${detail}`);
  }
  const gitDirectory = gitDirectoryResult.stdout.trim();
  const result = spawnSync(
    "git",
    [
      `--git-dir=${gitDirectory}`,
      `--work-tree=${ROOT}`,
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      repositoryRelativeRoot,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (result.status !== 0 || typeof result.stdout !== "string") {
    const detail =
      typeof result.stderr === "string" && result.stderr.trim() !== ""
        ? result.stderr.trim()
        : `exit ${result.status ?? "unknown"}`;
    throw new ProjectionError(`cannot enumerate source files: ${detail}`);
  }
  const files: string[] = [];
  for (const repositoryRelativePath of result.stdout
    .split("\0")
    .filter(Boolean)) {
    const sourcePath = join(ROOT, repositoryRelativePath);
    const info = lstatSync(sourcePath, { throwIfNoEntry: false });
    if (!info) continue;
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new ProjectionError(
        `source path is not a regular file: ${sourcePath}`,
      );
    }
    if (!isInside(sourceRoot, sourcePath)) {
      throw new ProjectionError(
        `source inventory escapes plugin root: ${sourcePath}`,
      );
    }
    files.push(relative(sourceRoot, sourcePath).split("\\").join("/"));
  }
  return files.sort();
}

interface CopyRegularFilesParams {
  readonly destinationRoot: string;
  readonly files: readonly string[];
  readonly sourceRoot: string;
}

function copyRegularFile(sourcePath: string, destinationPath: string): void {
  const info = lstatSync(sourcePath, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink() || !info.isFile()) {
    throw new ProjectionError(
      `source path is not a regular file: ${sourcePath}`,
    );
  }
  mkdirSync(dirname(destinationPath), { recursive: true });
  cpSync(sourcePath, destinationPath, { preserveTimestamps: true });
}

function copyRegularFiles(params: CopyRegularFilesParams): void {
  const { destinationRoot, files, sourceRoot } = params;
  for (const relativePath of files) {
    const sourcePath = join(sourceRoot, relativePath);
    const destinationPath = join(destinationRoot, relativePath);
    copyRegularFile(sourcePath, destinationPath);
  }
}

function splitLinesKeepingEndings(text: string): readonly string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function rewriteSkillName(
  text: string,
  projectedName: string,
  source: string,
): string {
  if (projectedName.length > 64) {
    throw new ProjectionError(
      `OpenCode skill name exceeds 64 characters: ${projectedName}`,
    );
  }
  const lines = [...splitLinesKeepingEndings(text)];
  if (lines.length === 0 || lines[0]!.trim() !== "---") {
    throw new ProjectionError(`skill has no YAML frontmatter: ${source}`);
  }
  let closingIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]!.trim() === "---") {
      closingIndex = index;
      break;
    }
  }
  if (closingIndex === -1) {
    throw new ProjectionError(`skill frontmatter is not closed: ${source}`);
  }
  const nameIndexes: number[] = [];
  for (let index = 1; index < closingIndex; index += 1) {
    if (/^name\s*:/.test(lines[index]!)) nameIndexes.push(index);
  }
  if (nameIndexes.length !== 1) {
    throw new ProjectionError(
      `skill requires exactly one frontmatter name: ${source}`,
    );
  }
  const newline = lines[nameIndexes[0]!]!.endsWith("\r\n") ? "\r\n" : "\n";
  lines[nameIndexes[0]!] = `name: ${projectedName}${newline}`;
  return lines.join("");
}

interface RewriteContext {
  readonly destinationFile: string;
  readonly stagedRoot: string;
  readonly sourceSkillRoot: string;
}

function rewriteMarkdownLinks(
  text: string,
  sourceFile: string,
  context: RewriteContext,
): string {
  const pluginsRoot = join(ROOT, "plugins");
  return text.replace(SKILL_LINK_PATTERN, (_match, prefix, target, suffix) => {
    if (
      target.startsWith("#") ||
      target.startsWith("/") ||
      target.startsWith("{") ||
      target.startsWith("$") ||
      target.includes("://")
    ) {
      return `${prefix}${target}${suffix}`;
    }
    const fragmentIndex = target.indexOf("#");
    const pathText =
      fragmentIndex === -1 ? target : target.slice(0, fragmentIndex);
    const fragment =
      fragmentIndex === -1 ? undefined : target.slice(fragmentIndex + 1);
    const sourceTarget = resolvePath(resolve(dirname(sourceFile), pathText));
    if (
      !existsFollowing(sourceTarget) ||
      !isInside(pluginsRoot, sourceTarget)
    ) {
      return `${prefix}${target}${suffix}`;
    }
    if (isInside(context.sourceSkillRoot, sourceTarget)) {
      return `${prefix}${target}${suffix}`;
    }
    const relativeSource = relative(pluginsRoot, sourceTarget);
    const destinationTarget = join(
      context.stagedRoot,
      "alvis",
      "plugins",
      relativeSource,
    );
    const relativeTarget = relative(
      dirname(context.destinationFile),
      destinationTarget,
    );
    let projectedTarget = relativeTarget.split("\\").join("/");
    if (fragment !== undefined) projectedTarget += `#${fragment}`;
    return `${prefix}${projectedTarget}${suffix}`;
  });
}

function rewriteJsonResourcePaths(
  text: string,
  sourceFile: string,
  context: RewriteContext,
): string {
  const pluginsRoot = join(ROOT, "plugins");
  return text.replace(JSON_RELATIVE_PATH_PATTERN, (_match, target: string) => {
    const sourceTarget = resolvePath(resolve(dirname(sourceFile), target));
    if (
      !existsFollowing(sourceTarget) ||
      !isInside(pluginsRoot, sourceTarget) ||
      isInside(context.sourceSkillRoot, sourceTarget)
    ) {
      return `"${target}"`;
    }
    const relativeSource = relative(pluginsRoot, sourceTarget);
    const destinationTarget = join(
      context.stagedRoot,
      "alvis",
      "plugins",
      relativeSource,
    );
    const relativeTarget = relative(
      dirname(context.destinationFile),
      destinationTarget,
    );
    return ensureAscii(JSON.stringify(relativeTarget.split("\\").join("/")));
  });
}

function rewriteSkillRuntimePaths(
  text: string,
  pluginName: string,
  isSkillEntrypoint: boolean,
): string {
  const bundlePath = `../../alvis/plugins/${pluginName}`;
  let rewritten = text.replace(
    SKILL_DIRECTORY_PATH_PATTERN,
    (_match, variable: string) => `${variable}/${bundlePath}`,
  );
  if (isSkillEntrypoint) {
    rewritten = rewritten.split("`../..`").join(`\`${bundlePath}\``);
  }
  return rewritten;
}

function walkRelativeFiles(
  root: string,
  directory: string = root,
): readonly string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...walkRelativeFiles(root, entryPath));
    else if (entry.isFile()) {
      found.push(relative(root, entryPath).split("\\").join("/"));
    } else {
      throw new ProjectionError(
        `staged path is not a regular file: ${entryPath}`,
      );
    }
  }
  return found.sort();
}

interface ProjectSkillParams {
  readonly pluginName: string;
  readonly sourceFiles: readonly string[];
  readonly sourceSkillRoot: string;
  readonly stagedRoot: string;
}

function projectSkill(params: ProjectSkillParams): string {
  const { pluginName, sourceFiles, sourceSkillRoot, stagedRoot } = params;
  const separator = contractString("skill_separator");
  const projectedName = [pluginName, basename(sourceSkillRoot)].join(separator);
  const destinationRoot = join(stagedRoot, "skills", projectedName);
  copyRegularFiles({
    destinationRoot,
    files: sourceFiles,
    sourceRoot: sourceSkillRoot,
  });
  for (const relativePath of sourceFiles) {
    const extension = relativePath.slice(relativePath.lastIndexOf("."));
    if (!PROJECTED_TEXT_SUFFIXES.has(extension)) continue;
    const sourceFile = join(sourceSkillRoot, relativePath);
    const destinationFile = join(destinationRoot, relativePath);
    let text = readFileSync(sourceFile, "utf8");
    const context: RewriteContext = {
      destinationFile,
      stagedRoot,
      sourceSkillRoot,
    };
    if (relativePath === "SKILL.md") {
      text = rewriteSkillName(text, projectedName, sourceFile);
    }
    if (extension === ".md")
      text = rewriteMarkdownLinks(text, sourceFile, context);
    if (extension === ".json")
      text = rewriteJsonResourcePaths(text, sourceFile, context);
    text = rewriteSkillRuntimePaths(
      text,
      pluginName,
      relativePath === "SKILL.md",
    );
    writeFileSync(destinationFile, text, "utf8");
  }
  return projectedName;
}

function skillDescription(skillPath: string): string {
  const text = readFileSync(skillPath, "utf8");
  const match = /^description:\s*(.+)$/m.exec(text);
  if (!match) {
    throw new ProjectionError(`skill description missing: ${skillPath}`);
  }
  let value = match[1]!.trim();
  if (
    value.length >= 2 &&
    value[0] === value[value.length - 1] &&
    (value[0] === "'" || value[0] === '"')
  ) {
    value = value.slice(1, -1);
  }
  return value.split(/\s+/).filter(Boolean).join(" ");
}

function writeCommand(
  destination: string,
  projectedName: string,
  description: string,
): void {
  const renderedDescription = ensureAscii(
    JSON.stringify(`Load and run ${projectedName}: ${description}`),
  );
  writeFileSync(
    destination,
    [
      "---",
      `description: ${renderedDescription}`,
      "---",
      "",
      `Load the \`${projectedName}\` skill with the native skill tool, follow it exactly, and apply it to:`,
      "",
      "$ARGUMENTS",
      "",
    ].join("\n"),
    "utf8",
  );
}

function agentPermissions(
  name: string,
  claude: JsonObject,
): ReadOnlyAgentPolicy | undefined {
  const hooks = claude.hooks;
  if (hooks === undefined || hooks === null) return undefined;
  const policy = READ_ONLY_AGENT_POLICIES[name];
  if (
    policy === undefined ||
    hooks === null ||
    typeof hooks !== "object" ||
    Array.isArray(hooks)
  ) {
    throw new ProjectionError(
      `unsupported security-sensitive hooks for agent ${name}`,
    );
  }
  if (
    createHash("sha256").update(canonicalJson(hooks), "utf8").digest("hex") !==
    policy.hook_sha256
  ) {
    throw new ProjectionError(
      `changed security-sensitive hooks for agent ${name}`,
    );
  }
  return policy;
}

function writeAgent(agentRoot: string, destination: string): string {
  let sources: AgentSources;
  try {
    sources = loadAgentSources(agentRoot);
  } catch (error) {
    throw new ProjectionError(
      `invalid canonical metadata for agent ${basename(agentRoot)}: ${(error as Error).message}`,
    );
  }
  const meta = sources.metadata;
  const claude = sources.claude;
  const name = meta.name;
  const description = meta.description;
  if (
    typeof name !== "string" ||
    name !== basename(agentRoot) ||
    typeof description !== "string"
  ) {
    throw new ProjectionError(
      `invalid canonical metadata for agent ${basename(agentRoot)}`,
    );
  }
  const steps = claude.maxTurns;
  if (!Number.isInteger(steps) || (steps as number) < 1) {
    throw new ProjectionError(`agent ${name} requires a positive maxTurns`);
  }
  const initialPrompt = claude.initialPrompt;
  if (typeof initialPrompt !== "string" || initialPrompt.trim() === "") {
    throw new ProjectionError(`agent ${name} requires initialPrompt`);
  }
  const color = claude.color;
  const projectedColor =
    typeof color === "string"
      ? OPEN_CODE_COLOR_BY_CLAUDE_COLOR[color]
      : undefined;
  const permissions = agentPermissions(name, claude);

  const frontmatter = [
    "---",
    `description: ${ensureAscii(JSON.stringify(description))}`,
    "mode: subagent",
    `steps: ${steps}`,
  ];
  if (projectedColor !== undefined)
    // quoted because YAML reads an unquoted `#` as a comment
    frontmatter.push(`color: ${JSON.stringify(projectedColor)}`);
  if (permissions !== undefined) {
    frontmatter.push(
      "permissions:",
      ...permissions.rules.flatMap(({ action, effect, resource }) => [
        `  - action: ${JSON.stringify(action)}`,
        `    resource: ${ensureAscii(JSON.stringify(resource))}`,
        `    effect: ${effect}`,
      ]),
    );
  }
  frontmatter.push("---", "");
  const body = injectRequirementsLine(
    readFileSync(join(agentRoot, "base.md"), "utf8").trim(),
    readAgentRequirements(meta),
  );
  writeFileSync(
    destination,
    [...frontmatter, initialPrompt.trim(), "", body, ""].join("\n"),
    "utf8",
  );
  return name;
}

function sourceRevision(): string {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT });
  return result.status === 0 && result.stdout !== null
    ? result.stdout.toString().trim()
    : "unknown";
}

function stagedFiles(stagedRoot: string): readonly string[] {
  return walkRelativeFiles(stagedRoot);
}

function writeManifest(
  stagedRoot: string,
  scope: "project" | "user",
  selectedPlugins: readonly string[],
  resolvedPlugins: readonly string[],
  hookReceiptsByPlugin: Readonly<Record<string, readonly HookReceipt[]>>,
): JsonObject {
  const filesBeforeManifest = stagedFiles(stagedRoot);
  const digests: Record<string, string> = {};
  for (const path of filesBeforeManifest) {
    digests[path] = fileDigest(join(stagedRoot, path));
  }
  const aggregate = createHash("sha256");
  for (const [path, digest] of Object.entries(digests)) {
    aggregate.update(`${path}\0${digest}\n`, "utf8");
  }
  const manifest: JsonObject = {
    schema_version: contractSchemaVersion(),
    manager: contractString("manager"),
    scope,
    selected_plugins: [...selectedPlugins],
    resolved_plugins: [...resolvedPlugins],
    plugins: resolvedPlugins.map((name) => ({
      name,
      bundle_path: `alvis/plugins/${name}`,
      hooks: hookReceiptsByPlugin[name] ?? [],
    })),
    source: {
      revision: sourceRevision(),
      marketplace_sha256: fileDigest(MARKETPLACE_PATH),
      projection_sha256: aggregate.digest("hex"),
    },
    file_digests: digests,
    managed_paths: [...Object.keys(digests), MANIFEST_RELATIVE_PATH],
  };
  const manifestPath = join(stagedRoot, MANIFEST_RELATIVE_PATH);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(
    manifestPath,
    `${ensureAscii(JSON.stringify(manifest, null, 2))}\n`,
    "utf8",
  );
  return manifest;
}

function buildProjection(
  stagedRoot: string,
  scope: "project" | "user",
  selectedPlugins: readonly string[],
  resolvedPlugins: readonly string[],
  pluginsByName: Readonly<Record<string, string>>,
): JsonObject {
  mkdirSync(join(stagedRoot, "plugins"), { recursive: true });
  mkdirSync(join(stagedRoot, "skills"));
  mkdirSync(join(stagedRoot, "commands"));
  mkdirSync(join(stagedRoot, "agents"));
  mkdirSync(join(stagedRoot, "alvis"));
  copyRegularFile(
    ADAPTER_PATH,
    join(stagedRoot, ADAPTER_RELATIVE_PATH),
  );
  copyRegularFile(CONTRACT_PATH, join(stagedRoot, "alvis", "contract.json"));

  const skillNames = new Set<string>();
  const agentNames = new Set<string>();
  const pluginFilesByName: Record<string, readonly string[]> = {};
  for (const pluginName of resolvedPlugins) {
    const pluginRoot = pluginsByName[pluginName]!;
    const pluginFiles = worktreeFiles(pluginRoot);
    pluginFilesByName[pluginName] = pluginFiles;
    copyRegularFiles({
      destinationRoot: join(stagedRoot, "alvis", "plugins", pluginName),
      files: pluginFiles,
      sourceRoot: pluginRoot,
    });
    const skillDirectoryNames = [
      ...new Set(
        pluginFiles.flatMap((path) => {
          const match = /^skills\/([^/]+)\/SKILL\.md$/.exec(path);
          return match ? [match[1]!] : [];
        }),
      ),
    ].sort();
    for (const skillDirectoryName of skillDirectoryNames) {
      const skillRoot = join(pluginRoot, "skills", skillDirectoryName);
      const skillPrefix = `skills/${skillDirectoryName}/`;
      const skillFiles = pluginFiles
        .filter((path) => path.startsWith(skillPrefix))
        .map((path) => path.slice(skillPrefix.length));
      const projectedName = projectSkill({
        pluginName,
        sourceFiles: skillFiles,
        sourceSkillRoot: skillRoot,
        stagedRoot,
      });
      if (skillNames.has(projectedName)) {
        throw new ProjectionError(
          `projected skill collision: ${projectedName}`,
        );
      }
      skillNames.add(projectedName);
      writeCommand(
        join(stagedRoot, "commands", `${projectedName}.md`),
        projectedName,
        skillDescription(join(skillRoot, "SKILL.md")),
      );
    }

    const pluginAgentNames = [
      ...new Set(
        pluginFiles.flatMap((path) => {
          const match = /^agents\/([^/]+)\/base\.md$/.exec(path);
          return match ? [match[1]!] : [];
        }),
      ),
    ].sort();
    for (const agentName of pluginAgentNames) {
      if (agentNames.has(agentName)) {
        throw new ProjectionError(`cross-plugin agent collision: ${agentName}`);
      }
      agentNames.add(agentName);
      writeAgent(
        join(pluginRoot, "agents", agentName),
        join(stagedRoot, "agents", `${agentName}.md`),
      );
    }
  }
  const hookReceiptsByPlugin = Object.fromEntries(
    resolvedPlugins.map((pluginName) => {
      try {
        return [
          pluginName,
          resolveHookReceipts({
            contract: projectionContract(),
            pluginFiles: pluginFilesByName[pluginName]!,
            pluginFilesByName,
            pluginName,
            pluginRoot: pluginsByName[pluginName]!,
          }),
        ];
      } catch (error) {
        const exception = error as Error;
        throw new ProjectionError(exception.message);
      }
    }),
  );
  return writeManifest(
    stagedRoot,
    scope,
    selectedPlugins,
    resolvedPlugins,
    hookReceiptsByPlugin,
  );
}

function isIdentifier(value: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && !value.includes("\n");
}

function isHexDigest64(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value) && !value.includes("\n");
}

function normalizedParts(pathText: string): readonly string[] {
  return pathText.split("/").filter((part) => part !== "" && part !== ".");
}

function isCanonicalManagedPath(
  parts: readonly string[],
  pluginNames: ReadonlySet<string>,
): boolean {
  const joined = parts.join("/");
  if (
    joined === MANIFEST_RELATIVE_PATH ||
    joined === "alvis/contract.json" ||
    joined === ADAPTER_RELATIVE_PATH
  ) {
    return true;
  }
  if (parts.length >= 3 && parts[0] === "skills" && isIdentifier(parts[1]!)) {
    return true;
  }
  if (
    parts.length === 2 &&
    (parts[0] === "agents" || parts[0] === "commands")
  ) {
    const file = parts[1]!;
    const dotIndex = file.lastIndexOf(".");
    return (
      dotIndex > 0 &&
      file.slice(dotIndex) === ".md" &&
      isIdentifier(file.slice(0, dotIndex))
    );
  }
  return (
    parts.length >= 4 &&
    parts[0] === "alvis" &&
    parts[1] === "plugins" &&
    pluginNames.has(parts[2]!)
  );
}

type ExistingProjectionClassification = "fresh" | "managed";

interface PreviousProjection {
  readonly classification: ExistingProjectionClassification;
  readonly managedPaths: ReadonlySet<string>;
}

function validateManagedPathParents(target: string, destination: string): void {
  let parent = dirname(destination);
  while (parent !== target && isInside(target, parent)) {
    if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new ProjectionError(`symlink blocks managed path: ${parent}`);
    }
    parent = dirname(parent);
  }
}

function validateManagedPathState(
  target: string,
  relativePath: string,
  expectedDigest: string,
): void {
  const destination = join(target, relativePath);
  validateManagedPathParents(target, destination);
  const info = lstatSync(destination, { throwIfNoEntry: false })!;
  if (!info) {
    throw new ProjectionError(`managed path is missing: ${destination}`);
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new ProjectionError(
      `managed path is not a regular file: ${destination}`,
    );
  }
  if (fileDigest(destination) !== expectedDigest) {
    throw new ProjectionError(`managed path was modified: ${destination}`);
  }
}

function loadPreviousProjection(target: string): PreviousProjection {
  const manifestPath = join(target, MANIFEST_RELATIVE_PATH);
  const info = lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!info) return { classification: "fresh", managedPaths: new Set() };
  if (info.isSymbolicLink()) {
    throw new ProjectionError(
      `managed manifest must not be a symlink: ${manifestPath}`,
    );
  }
  const manifest = readJsonObject(manifestPath);
  if (
    manifest.manager !== contractString("manager") ||
    manifest.schema_version !== contractSchemaVersion()
  ) {
    throw new ProjectionError(
      `unmanaged or incompatible manifest: ${manifestPath}`,
    );
  }
  readValidOwnership(target, manifestPath);
  const paths = manifest.managed_paths;
  if (
    !Array.isArray(paths) ||
    !paths.every((path) => typeof path === "string")
  ) {
    throw new ProjectionError(`invalid managed_paths in ${manifestPath}`);
  }
  const digests = manifest.file_digests;
  if (
    digests === null ||
    typeof digests !== "object" ||
    Array.isArray(digests) ||
    !Object.values(digests).every(
      (digest) => typeof digest === "string" && isHexDigest64(digest),
    )
  ) {
    throw new ProjectionError(`invalid file_digests in ${manifestPath}`);
  }
  const plugins = manifest.plugins;
  if (!Array.isArray(plugins)) {
    throw new ProjectionError(`invalid plugins in ${manifestPath}`);
  }
  const pluginNames = new Set<string>();
  for (const plugin of plugins) {
    if (
      plugin === null ||
      typeof plugin !== "object" ||
      Array.isArray(plugin)
    ) {
      throw new ProjectionError(`invalid plugin receipt in ${manifestPath}`);
    }
    const receipt = plugin as JsonObject;
    const name = receipt.name;
    const bundlePath = receipt.bundle_path;
    if (
      typeof name !== "string" ||
      !isIdentifier(name) ||
      bundlePath !== `alvis/plugins/${name}` ||
      pluginNames.has(name)
    ) {
      throw new ProjectionError(`invalid plugin receipt in ${manifestPath}`);
    }
    pluginNames.add(name);
  }
  const managedPaths = new Set<string>();
  for (const pathText of paths as readonly string[]) {
    const parts = normalizedParts(pathText);
    if (
      isAbsolute(pathText) ||
      parts.length === 0 ||
      pathText.split("/").includes("..") ||
      !isCanonicalManagedPath(parts, pluginNames)
    ) {
      throw new ProjectionError(
        `unsafe managed path in ${manifestPath}: ${pathText}`,
      );
    }
    managedPaths.add(parts.join("/"));
  }
  const digestKeys = new Set(Object.keys(digests as Record<string, string>));
  const expectedDigestPaths = new Set(
    [...managedPaths].filter((path) => path !== MANIFEST_RELATIVE_PATH),
  );
  const expectedKeys = new Set([...expectedDigestPaths].map((path) => path));
  if (
    digestKeys.size !== expectedKeys.size ||
    [...expectedKeys].some((key) => !digestKeys.has(key))
  ) {
    throw new ProjectionError(
      `managed paths and digests differ in ${manifestPath}`,
    );
  }
  const orderedPaths = [...managedPaths].sort();
  for (let index = 0; index < orderedPaths.length; index += 1) {
    const path = orderedPaths[index]!;
    if (
      orderedPaths
        .slice(index + 1)
        .some((other) => other.startsWith(`${path}/`))
    ) {
      throw new ProjectionError(
        `overlapping managed paths in ${manifestPath}: ${path}`,
      );
    }
  }
  for (const path of expectedDigestPaths) {
    validateManagedPathState(
      target,
      path,
      (digests as Record<string, string>)[path]!,
    );
  }
  return { classification: "managed", managedPaths };
}

function journalPaths(journal: JsonObject, key: string): Set<string> {
  const values = journal[key];
  if (
    !Array.isArray(values) ||
    !values.every((value) => typeof value === "string")
  ) {
    throw new ProjectionError(`invalid ${key} in transaction journal`);
  }
  const paths = new Set<string>();
  for (const value of values as readonly string[]) {
    const parts = normalizedParts(value);
    if (
      paths.has(value) ||
      isAbsolute(value) ||
      parts.length === 0 ||
      value.split("/").includes("..")
    ) {
      throw new ProjectionError(`unsafe ${key} in transaction journal`);
    }
    paths.add(value);
  }
  if (paths.size !== (values as readonly string[]).length) {
    throw new ProjectionError(`invalid ${key} in transaction journal`);
  }
  return paths;
}

function journalDigests(
  journal: JsonObject,
  key: string,
): Record<string, string> {
  const values = journal[key];
  if (
    values === null ||
    typeof values !== "object" ||
    Array.isArray(values) ||
    !Object.entries(values).every(
      ([path, digest]) =>
        typeof path === "string" &&
        typeof digest === "string" &&
        isHexDigest64(digest),
    )
  ) {
    throw new ProjectionError(`invalid ${key} in transaction journal`);
  }
  return values as Record<string, string>;
}

function validateRecoveryFile(path: string, expectedDigest: string): void {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink() || !info.isFile()) {
    throw new ProjectionError(
      `transaction recovery path is not a file: ${path}`,
    );
  }
  if (fileDigest(path) !== expectedDigest) {
    throw new ProjectionError(
      `transaction recovery path was modified: ${path}`,
    );
  }
}

function cleanupTransaction(target: string): void {
  const directory = stateDirectory(target);
  const backupRoot = join(directory, "backup");
  if (existsFollowing(backupRoot)) {
    rmRecursive(backupRoot);
    fsyncDirectory(directory);
  }
  removeDurableFile(transactionPath(target));
}

function rmRecursive(path: string): void {
  rmSync(path, { force: true, recursive: true });
}

function restorePreparedTransaction(target: string, journal: JsonObject): void {
  const previousPaths = journalPaths(journal, "previous_paths");
  const desiredPaths = journalPaths(journal, "desired_paths");
  const previousDigests = journalDigests(journal, "previous_file_digests");
  const desiredDigests = journalDigests(journal, "desired_file_digests");
  const sameMembers = (
    keys: ReadonlySet<string>,
    digests: Record<string, string>,
  ): boolean =>
    keys.size === Object.keys(digests).length &&
    Object.keys(digests).every((key) => keys.has(key));
  if (
    !sameMembers(previousPaths, previousDigests) ||
    !sameMembers(desiredPaths, desiredDigests)
  ) {
    throw new ProjectionError(
      "transaction journal path and digest sets differ",
    );
  }
  const backupRoot = join(stateDirectory(target), "backup");

  for (const relativePath of [...previousPaths].sort()) {
    const destination = join(target, relativePath);
    const backup = join(backupRoot, relativePath);
    if (pathExists(backup)) {
      validateRecoveryFile(backup, previousDigests[relativePath]!);
      if (pathExists(destination)) {
        if (!desiredPaths.has(relativePath)) {
          throw new ProjectionError(
            `unexpected recovery collision: ${destination}`,
          );
        }
        validateRecoveryFile(destination, desiredDigests[relativePath]!);
        unlinkSync(destination);
      }
      mkdirSync(dirname(destination), { recursive: true });
      renameSync(backup, destination);
    } else {
      validateRecoveryFile(destination, previousDigests[relativePath]!);
    }
  }

  for (const relativePath of [...desiredPaths]
    .filter((path) => !previousPaths.has(path))
    .sort()
    .reverse()) {
    const destination = join(target, relativePath);
    if (pathExists(destination)) {
      validateRecoveryFile(destination, desiredDigests[relativePath]!);
      unlinkSync(destination);
      removeEmptyParents(destination, target);
    }
  }

  const previousOwnership = journal.previous_ownership;
  const recordPath = ownershipPath(target);
  if (previousOwnership === undefined || previousOwnership === null) {
    removeDurableFile(recordPath);
  } else if (
    previousOwnership !== null &&
    typeof previousOwnership === "object" &&
    !Array.isArray(previousOwnership)
  ) {
    writeDurableJson(recordPath, previousOwnership as JsonObject);
  } else {
    throw new ProjectionError(
      "invalid previous_ownership in transaction journal",
    );
  }
  cleanupTransaction(target);
}

function recoverInterruptedTransaction(target: string): void {
  const journalPath = transactionPath(target);
  // Path.exists() follows links, so a broken symlink counts as absent here;
  // a live symlink still fails the dedicated check below.
  if (!existsFollowing(journalPath)) return;
  if (lstatSync(journalPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new ProjectionError(
      `transaction journal must not be a symlink: ${journalPath}`,
    );
  }
  const journal = readJsonObject(journalPath);
  if (
    journal.manager !== contractString("manager") ||
    journal.schema_version !== contractSchemaVersion() ||
    journal.target !== target
  ) {
    throw new ProjectionError(`invalid transaction journal: ${journalPath}`);
  }
  if (journal.status === "prepared") {
    restorePreparedTransaction(target, journal);
    return;
  }
  if (journal.status === "committed") {
    readValidOwnership(target, join(target, MANIFEST_RELATIVE_PATH));
    cleanupTransaction(target);
    return;
  }
  throw new ProjectionError(`invalid transaction status in ${journalPath}`);
}

function validateCollisions(
  target: string,
  desiredPaths: Iterable<string>,
  previousManagedPaths: ReadonlySet<string>,
): void {
  if (pathExists(target)) {
    const targetInfo = lstatSync(target, { throwIfNoEntry: false })!;
    if (targetInfo.isSymbolicLink() || !targetInfo.isDirectory()) {
      throw new ProjectionError(
        `OpenCode config target must be a directory: ${target}`,
      );
    }
  }
  for (const relativePath of desiredPaths) {
    const destination = join(target, relativePath);
    if (pathExists(destination) && !previousManagedPaths.has(relativePath)) {
      throw new ProjectionError(
        `unmanaged path collision: ${destination} [classification=unmanaged; recovery=move-or-remove-path]`,
      );
    }
    let parent = dirname(destination);
    while (parent !== target && isInside(target, parent)) {
      if (pathExists(parent)) {
        const parentInfo = lstatSync(parent, { throwIfNoEntry: false })!;
        if (parentInfo.isSymbolicLink()) {
          throw new ProjectionError(`symlink blocks projection: ${parent}`);
        }
        if (!parentInfo.isDirectory()) {
          throw new ProjectionError(
            `non-directory blocks projection: ${parent}`,
          );
        }
      }
      parent = dirname(parent);
    }
  }
}

function removeEmptyParents(path: string, target: string): void {
  let parent = dirname(path);
  while (parent !== target && isInside(target, parent)) {
    try {
      rmdirSync(parent);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOENT") {
        return;
      }
      throw error;
    }
    parent = dirname(parent);
  }
}

function installStagedProjection(
  stagedRoot: string,
  target: string,
): PreviousProjection {
  const desiredPaths = new Set(stagedFiles(stagedRoot));
  const previousProjection = loadPreviousProjection(target);
  const previousPaths = previousProjection.managedPaths;
  validateCollisions(target, desiredPaths, previousPaths);
  const affectedPaths = [
    ...new Set([...previousPaths, ...desiredPaths]),
  ].sort();

  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(target, { recursive: true });
  const directory = ensurePrivateStateDirectory(target);
  const journalPath = transactionPath(target);
  const backupRoot = join(directory, "backup");
  if (pathExists(journalPath) || pathExists(backupRoot)) {
    throw new ProjectionError(
      `installer transaction state already exists for ${target}; rerun to recover`,
    );
  }
  const existingPreviousPaths = new Set(
    [...previousPaths].filter((path) => pathExists(join(target, path))),
  );
  const previousOwnershipPath = ownershipPath(target);
  const ownershipInfo = lstatSync(previousOwnershipPath, {
    throwIfNoEntry: false,
  });
  const previousOwnership =
    ownershipInfo && ownershipInfo.isFile()
      ? readJsonObject(previousOwnershipPath)
      : null;
  const journal: JsonObject = {
    manager: contractString("manager"),
    schema_version: contractSchemaVersion(),
    target,
    status: "prepared",
    previous_paths: [...existingPreviousPaths].sort(),
    desired_paths: [...desiredPaths].sort(),
    previous_file_digests: Object.fromEntries(
      [...existingPreviousPaths]
        .sort()
        .map((path) => [path, fileDigest(join(target, path))]),
    ),
    desired_file_digests: Object.fromEntries(
      [...desiredPaths]
        .sort()
        .map((path) => [path, fileDigest(join(stagedRoot, path))]),
    ),
    previous_ownership: previousOwnership,
  };
  writeDurableJson(journalPath, journal);
  mkdirSync(backupRoot, { mode: 0o700 });
  fsyncDirectory(directory);
  try {
    for (const relativePath of affectedPaths) {
      const destination = join(target, relativePath);
      if (!pathExists(destination)) continue;
      const backup = join(backupRoot, relativePath);
      mkdirSync(dirname(backup), { recursive: true });
      renameSync(destination, backup);
    }

    const installOrder = [...desiredPaths]
      .sort()
      .sort(
        (a, b) =>
          Number(a === MANIFEST_RELATIVE_PATH) -
          Number(b === MANIFEST_RELATIVE_PATH),
      );
    for (const relativePath of installOrder) {
      const source = join(stagedRoot, relativePath);
      const destination = join(target, relativePath);
      mkdirSync(dirname(destination), { recursive: true });
      renameSync(source, destination);
    }
    writeDurableJson(
      ownershipPath(target),
      ownershipRecord(target, join(target, MANIFEST_RELATIVE_PATH)),
    );
    journal.status = "committed";
    writeDurableJson(journalPath, journal);
  } catch (installError) {
    try {
      restorePreparedTransaction(target, journal);
      // Preserve the backup even when cancellation interrupts rollback.
    } catch (rollbackError) {
      throw new ProjectionError(
        `rollback failed; recover managed files from ${backupRoot}: ${String(rollbackError)}`,
      );
    }
    throw installError;
  }

  cleanupTransaction(target);
  for (const relativePath of [...previousPaths]
    .filter((path) => !desiredPaths.has(path))
    .sort()
    .reverse()) {
    removeEmptyParents(join(target, relativePath), target);
  }
  return previousProjection;
}

function ensurePrivateStateDirectory(target: string): string {
  const directory = stateDirectory(target);
  if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new ProjectionError(
      `installer state directory must not be a symlink: ${directory}`,
    );
  }
  mkdirSync(directory, { mode: 0o700, recursive: true });
  if (!statSync(directory).isDirectory()) {
    throw new ProjectionError(
      `installer state path is not a directory: ${directory}`,
    );
  }
  chmodSync(directory, 0o700);
  return directory;
}

export interface InstallerArguments {
  /** config scope being projected */
  readonly scope: "project" | "user";
  /** selected plugin names in first-mention order */
  readonly plugins: readonly string[];
  /** whether every catalogued plugin was requested via --all */
  readonly installAll: boolean;
  /** explicit project root overriding Git worktree detection */
  readonly projectRoot?: string;
  /** build and validate without touching the target or installer state */
  readonly dryRun: boolean;
}
export type ParsedArguments =
  | { readonly kind: "arguments"; readonly value: InstallerArguments }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "help" };

const program = "install_opencode.ts";
const usage = `usage: ${program} [-h] --scope {user,project} (--plugin NAME | --all)
${" ".repeat(program.length + 8)}[--project-root PROJECT_ROOT] [--dry-run]`;
const help = `${usage}

Project this marketplace into an OpenCode V2 config directory.

options:
  -h, --help            show this help message and exit
  --scope {user,project}
  --plugin NAME
  --all
  --project-root PROJECT_ROOT
  --dry-run
`;

/**
 * Parses the public installer command line with argparse-compatible errors.
 *
 * @param argv - command-line tokens without the program name
 * @returns parsed arguments, a help request, or an error message
 */
export function parseArgs(argv: readonly string[]): ParsedArguments {
  let scope: InstallerArguments["scope"] | undefined;
  let projectRoot: string | undefined;
  let installAll = false;
  let dryRun = false;
  let sawPlugin = false;
  const plugins: string[] = [];
  const unrecognized: string[] = [];

  function optionValue(argument: string): string {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) {
      return fail(`argument ${argument}: expected one argument`);
    }
    index += 1;
    return value;
  }
  function fail(message: string): never {
    throw Object.assign(new Error(message), { parseFailure: true });
  }

  let index = -1;
  try {
    while (++index < argv.length) {
      const argument = argv[index]!;
      if (argument === "-h" || argument === "--help") return { kind: "help" };
      else if (argument === "--scope") {
        const value = optionValue("--scope");
        if (value !== "user" && value !== "project") {
          fail(
            `argument --scope: invalid choice: '${value}' (choose from user, project)`,
          );
        }
        scope = value;
      } else if (argument.startsWith("--scope=")) {
        const value = argument.slice("--scope=".length);
        if (value !== "user" && value !== "project") {
          fail(
            `argument --scope: invalid choice: '${value}' (choose from user, project)`,
          );
        }
        scope = value;
      } else if (argument === "--plugin") {
        if (installAll)
          fail("argument --plugin: not allowed with argument --all");
        plugins.push(optionValue("--plugin"));
        sawPlugin = true;
      } else if (argument.startsWith("--plugin=")) {
        if (installAll)
          fail("argument --plugin: not allowed with argument --all");
        plugins.push(argument.slice("--plugin=".length));
        sawPlugin = true;
      } else if (argument === "--all") {
        if (sawPlugin)
          fail("argument --all: not allowed with argument --plugin");
        installAll = true;
      } else if (argument === "--project-root") {
        projectRoot = optionValue("--project-root");
      } else if (argument.startsWith("--project-root=")) {
        projectRoot = argument.slice("--project-root=".length);
      } else if (argument === "--dry-run") {
        dryRun = true;
      } else unrecognized.push(argument);
    }
  } catch (error) {
    if ((error as { parseFailure?: boolean }).parseFailure === true) {
      return { kind: "error", message: (error as Error).message };
    }
    throw error;
  }
  if (scope === undefined) {
    return {
      kind: "error",
      message: "the following arguments are required: --scope",
    };
  }
  if (!sawPlugin && !installAll) {
    return {
      kind: "error",
      message: "one of the arguments --plugin --all is required",
    };
  }
  if (unrecognized.length > 0) {
    return {
      kind: "error",
      message: `unrecognized arguments: ${unrecognized.join(" ")}`,
    };
  }
  return {
    kind: "arguments",
    value: { scope, plugins, installAll, projectRoot, dryRun },
  };
}

/**
 * Builds and optionally installs an OpenCode V2 projection.
 *
 * @param argv - command-line arguments; defaults to `process.argv.slice(2)`
 * @returns the process exit code
 */
export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") {
    process.stdout.write(help);
    return 0;
  }
  if (parsed.kind === "error") {
    process.stderr.write(`${usage}\n${program}: error: ${parsed.message}\n`);
    return 2;
  }
  const args = parsed.value;
  try {
    const pluginsByName = marketplacePlugins();
    const selectedPlugins = args.installAll
      ? Object.keys(pluginsByName)
      : [...new Set(args.plugins)];
    const resolvedPlugins = resolvePlugins(selectedPlugins, pluginsByName);
    const target = projectTarget(args.scope, args.projectRoot);
    rejectV1Projection(target);
    if (args.dryRun) {
      if (pathExists(transactionPath(target))) {
        throw new ProjectionError(
          "an interrupted transaction requires a non-dry-run recovery",
        );
      }
    } else {
      recoverInterruptedTransaction(target);
    }
    const temporaryParent = args.dryRun ? undefined : dirname(target);
    if (temporaryParent !== undefined) {
      mkdirSync(temporaryParent, { recursive: true });
    }
    const stagedRoot = mkdtempSync(
      join(temporaryParent ?? tmpdir(), "alvis-opencode-stage-"),
    );
    let manifest: JsonObject;
    let previousProjection: PreviousProjection;
    try {
      manifest = buildProjection(
        stagedRoot,
        args.scope,
        selectedPlugins,
        resolvedPlugins,
        pluginsByName,
      );
      if (args.dryRun) {
        previousProjection = loadPreviousProjection(target);
        validateCollisions(
          target,
          stagedFiles(stagedRoot),
          previousProjection.managedPaths,
        );
      } else {
        previousProjection = installStagedProjection(stagedRoot, target);
      }
    } finally {
      rmRecursive(stagedRoot);
    }
    const managedPaths = manifest.managed_paths;
    if (!Array.isArray(managedPaths)) {
      throw new ProjectionError("generated manifest has no managed paths");
    }
    process.stdout.write(
      `${ensureAscii(
        JSON.stringify(
          {
            status: args.dryRun ? "dry-run" : "installed",
            target,
            selected_plugins: selectedPlugins,
            resolved_plugins: resolvedPlugins,
            existing_projection: previousProjection.classification,
            managed_file_count: managedPaths.length,
          },
          null,
          2,
        ),
      )}\n`,
    );
    return 0;
  } catch (error) {
    if (error instanceof ProjectionError) {
      process.stderr.write(`${program}: error: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) process.exit(main());
