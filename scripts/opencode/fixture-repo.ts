import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { onTestFinished, vi } from "vitest";

import { copyTemplate, preparedTemplate } from "#fixture-template";
import { deleteDomainReceipt } from "../../plugins/essential/scripts/domain-context.ts";
import { resolveHookReceipts } from "../opencode_hook_receipts.ts";
import { createFakeOpenCodeContext } from "../opencode-fake-context.ts";
import { createPlugin } from "./index.js";

import type { FakeOpenCodeContext, FakeOpenCodeContextParams } from "../opencode-fake-context.ts";

/** one structured record the adapter wrote to standard error */
export interface LogLine {
  readonly level: string;
  readonly message: string;
  readonly service: string;
  readonly [field: string]: unknown;
}

/** a running adapter and the handles a spec drives it through */
export interface StartedAdapter extends FakeOpenCodeContext {
  /** ends the adapter's subscription and clears its state; the test also does this on finish */
  readonly cleanup: () => void;
  /** the project directory the adapter was set up for */
  readonly directory: string;
  /** every record the adapter has written so far */
  readonly log: () => LogLine[];
}

/** how to start the adapter against one checkout */
export interface StartParams {
  /** the marketplace checkout to load in place */
  readonly repo: string;
  /** the location directory, defaulting to a fresh empty directory */
  readonly directory?: string;
  /** the plugin options the host passes to setup */
  readonly options?: Record<string, unknown>;
  /** the user's config folder, defaulting to a fresh empty one */
  readonly configHome?: string;
  /** further host state, such as sessions and transcripts */
  readonly seed?: Partial<FakeOpenCodeContextParams>;
  /** a host that already exists, such as one an earlier setup used or one a spec seeded itself; it replaces `seed` and `options` */
  readonly host?: FakeOpenCodeContext;
}

interface OpenCodePlugin {
  readonly id: string;
  readonly setup: (context: unknown) => Promise<() => void>;
}

/** the real marketplace checkout this spec file sits in; real-path form so equality with reader results holds */
export const repoRoot = realpathSync(resolve(import.meta.dirname, "../.."));

/** the plugins the gate fixture carries: Essential's gates and payloads and the Coding domain plugin */
const gatePlugins = { essential: [], coding: ["essential"] } as const;

/**
 * makes an empty directory that is removed when the test finishes
 * @param prefix name prefix hinting at the owner
 * @returns the real path of the new directory
 */
export function makeDirectory(prefix: string): string {
  const path = join(realpathSync(process.env.TMPDIR ?? "/tmp"), `${prefix}${crypto.randomUUID().slice(0, 8)}`);
  mkdirSync(path, { recursive: true });
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return realpathSync(path);
}

/**
 * reads the OpenCode projection contract of the real checkout
 * @returns the parsed contract
 */
export function readRealContract(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repoRoot, "scripts/opencode_contract.json"), "utf8")) as Record<string, unknown>;
}

/**
 * writes a marketplace catalog, one manifest per plugin, and the real contract into a checkout
 * @param root the checkout directory
 * @param dependencies each plugin's name with the plugins it depends on
 */
export function writeMarketplace(root: string, dependencies: Readonly<Record<string, readonly string[]>>): void {
  const plugins = Object.keys(dependencies).map((name) => ({ name, source: `./plugins/${name}` }));
  writeText(root, ".claude-plugin/marketplace.json", JSON.stringify({ name: "fixture", plugins }));
  writeText(root, "scripts/opencode_contract.json", JSON.stringify(readRealContract()));
  for (const [name, needs] of Object.entries(dependencies)) {
    writeText(root, `plugins/${name}/.claude-plugin/plugin.json`, JSON.stringify({ name, dependencies: needs }));
  }
}

/**
 * creates a small checkout holding only the named plugins, each with a manifest and no hooks
 * @param dependencies each plugin's name with the plugins it depends on
 * @returns the checkout directory, removed when the test finishes
 */
export function createFixtureRepo(dependencies: Readonly<Record<string, readonly string[]>> = { essential: [] }): string {
  const root = makeDirectory("opencode-repo-");
  writeMarketplace(root, dependencies);
  return root;
}

/**
 * writes a text file under a checkout, creating its directory
 * @param root the checkout directory
 * @param relativePath slash-separated location under the checkout
 * @param content text written verbatim
 * @param executable whether the file is made executable
 * @returns the absolute path of the file
 */
export function writeText(root: string, relativePath: string, content: string, executable = false): string {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  writeFileSync(path, content);
  if (executable) chmodSync(path, 0o755);
  return path;
}

/**
 * creates a checkout with Essential's and Coding's real hook registrations and allow-all gate scripts
 *
 * every gate is a script that reads its input and succeeds, so a spec replaces exactly the gate it exercises; payloads, policies and
 * supporting files are the real ones. one copy of the tree is built per run and each call copies it
 * @param transformContract rewrites the contract before it is written, such as to give a gate another tool alias
 * @returns the checkout directory, removed when the test finishes
 */
export function createGateRepo(transformContract: (contract: Record<string, unknown>) => Record<string, unknown> = (contract) => contract): string {
  const template = preparedTemplate("opencode-gate-repo", buildGateTemplate);
  const root = makeDirectory("opencode-gates-");
  copyTemplate(template, root);
  writeText(root, "scripts/opencode_contract.json", JSON.stringify(transformContract(readRealContract())));
  return root;
}

/**
 * replaces a checkout file with a link to another path
 * @param root the checkout directory
 * @param relativePath slash-separated location of the file under the checkout
 * @param target the path the link points at
 */
export function replaceWithLink(root: string, relativePath: string, target: string): void {
  const path = join(root, relativePath);
  rmSync(path, { force: true });
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}

/** a script that drains its input and exits cleanly */
export const allowScript = "#!/bin/sh\ncat >/dev/null\nexit 0\n";

/** a script that drains its input and exits non-zero with a message on standard error */
export const failingScript = "#!/bin/sh\ncat >/dev/null\necho 'gate unavailable' >&2\nexit 2\n";

/**
 * builds a hook script that drains its input and prints one line
 * @param output the line printed to standard output
 * @returns the script text
 */
export function hookScript(output: string): string {
  return `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' '${output}'\n`;
}

/**
 * builds a hook script that denies with a reason
 * @param reason the reason the gate gives
 * @returns the script text
 */
export function denyingScript(reason: string): string {
  return hookScript(JSON.stringify({ decision: "deny", reason }));
}

/**
 * sets up the adapter against a checkout with the host's state faked and the user config folder empty
 * @param params the checkout, location and host seed
 * @returns the adapter's handles; setup's own refusal rejects
 */
export async function startAdapter(params: StartParams): Promise<StartedAdapter> {
  const directory = params.directory ?? makeDirectory("opencode-project-");
  // a copy of this marketplace under the user's own config folder would stand the adapter down
  vi.stubEnv("XDG_CONFIG_HOME", params.configHome ?? makeDirectory("opencode-config-"));
  const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const host = params.host ?? createFakeOpenCodeContext({ ...params.seed, directory, options: params.options });
  const plugin: OpenCodePlugin = createPlugin(params.repo);
  const cleanup = await plugin.setup(host.context);
  onTestFinished(cleanup);
  return { ...host, cleanup, directory, log: () => write.mock.calls.map(([line]) => JSON.parse(String(line)) as LogLine) };
}

/**
 * removes the domain receipts a test's sessions leave in the shared receipt folder
 * @param repo the checkout the adapter loaded
 * @param directory the location directory
 * @param sessionIDs the sessions that may hold receipts
 */
export function forgetDomainReceipts(repo: string, directory: string, sessionIDs: readonly string[]): void {
  onTestFinished(() => {
    for (const sessionID of sessionIDs) {
      for (const audience of ["root", "child"]) deleteDomainReceipt(["opencode", sessionID, repo, directory, audience]);
    }
  });
}

/**
 * asks the adapter for the system context of one session
 * @param host the running adapter
 * @param sessionID the session the model request belongs to
 * @returns the injected system text
 */
export async function requestContext(host: FakeOpenCodeContext, sessionID: string): Promise<string> {
  const request = { sessionID, system: [] as { type: string; text: string }[] };
  await host.invoke("session", "context", request);
  return request.system.map((part) => part.text).join("\n");
}

function buildGateTemplate(directory: string): void {
  writeMarketplace(directory, gatePlugins);
  const contract = readRealContract();
  const filesByName = Object.fromEntries(Object.keys(gatePlugins).map((name) => [name, listFiles(join(repoRoot, "plugins", name))]));
  for (const name of Object.keys(gatePlugins)) {
    const pluginRoot = join(repoRoot, "plugins", name);
    const pluginFiles = filesByName[name]!;
    const receipts = resolveHookReceipts({ contract, pluginFiles, pluginFilesByName: filesByName, pluginName: name, pluginRoot });
    const copied = new Set(["hooks/hooks.json", ...pluginFiles.filter((path) => path === "hooks/context.json" || /^skills\/[^/]+\/SKILL\.md$/.test(path))].map((path) => `${name}/${path}`));
    const gates = new Set<string>();
    for (const receipt of receipts) {
      const resources = [receipt.managed_resource, receipt.requirements.supporting_resource, ...(receipt.requirements.supporting_resources ?? []), receipt.requirements.runtime_resource];
      const isGate = receipt.enforcement_mode !== "domain" && !receipt.managed_resource.endsWith(".md");
      if (isGate) gates.add(receipt.managed_resource);
      for (const resource of resources) if (resource !== undefined && !gates.has(resource)) copied.add(resource);
    }
    for (const path of copied) copyReal(directory, path);
    for (const gate of gates) writeText(directory, join("plugins", gate), allowScript, true);
  }
  // every resource a receipt names relative to plugins/ is copied above except the other plugin's runtime, which lives in Essential,
  // and the Grok install reader that runtime imports
  copyReal(directory, "essential/scripts/domain-context.ts");
  copyReal(directory, "essential/scripts/grok.ts");
}

function copyReal(directory: string, resource: string): void {
  const source = join(repoRoot, "plugins", resource);
  writeText(directory, join("plugins", resource), readFileSync(source, "utf8"), (statSync(source).mode & 0o111) !== 0);
}

function listFiles(root: string): string[] {
  return readdirSync(root, { recursive: true }).filter((path) => !lstatSync(join(root, path)).isDirectory())
}
