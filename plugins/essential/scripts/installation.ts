import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

import {
  assertSafePath,
  canonicalDirectory,
  commitFiles,
  InstallationError,
  readSnapshot,
} from "./installation/transaction.ts";
import type { FileChange, FileSnapshot } from "./installation/transaction.ts";
import { openCodeConfigDirectory } from "./opencode-entry.ts";
import { planWriteGrant } from "./installation/write-grant.ts";
import type { WriteGrantPaths } from "./installation/write-grant.ts";

/** every harness native agent installation supports */
export const harnessNames = ["claude", "codex", "grok", "opencode"] as const;

/** harnesses supported by native agent installation */
export type HarnessName = (typeof harnessNames)[number];

/**
 * narrows text to a supported harness name
 * @param value text to test
 * @returns whether the text names a supported harness
 */
export function isHarnessName(value: string): value is HarnessName {
  return (harnessNames as readonly string[]).includes(value);
}

/** a generated file relative to the agent destination */
export interface InstallationFile {
  readonly path: string;
  readonly content: string | Buffer;
  readonly kind: "agent" | "support";
}

/** installation settings shared with removal */
export interface InstallationOptions {
  readonly harness?: HarnessName;
  /**
   * where the harness keeps its configuration and which folders it must write;
   * when set, installation also grants the harness write access to each root.
   * Omitted by callers that must not touch harness configuration.
   */
  readonly writeGrant?: WriteGrantPaths;
  readonly stdout?: (text: string) => void;
}

/** files removed or retained by an uninstall */
export interface UninstallResult {
  readonly removed: number;
  readonly preserved: number;
}

interface OwnedFile {
  readonly path: string;
  readonly sha256: string;
  readonly kind: "agent" | "support";
}

interface Receipt {
  readonly version: 1;
  readonly harness: HarnessName;
  readonly destination: string;
  readonly files: readonly OwnedFile[];
}

const receiptRelativePath = ".essential/installation.json";

/**
 * installs generated files and records their ownership
 * @param destination agent directory
 * @param files rendered agents and support files
 * @param options harness and output settings
 */
export function installManagedFiles(
  destination: string,
  files: readonly InstallationFile[],
  options: InstallationOptions = {},
): void {
  const canonicalDestination = canonicalDirectory(destination);
  const harness = options.harness ?? "claude";
  const receiptPath = join(canonicalDestination, receiptRelativePath);
  const beforeReceipt = readSnapshot(receiptPath);
  const previous = readReceipt(beforeReceipt, canonicalDestination, harness);
  const previousByPath = new Map(
    previous?.files.map((file) => [file.path, file]),
  );
  const names = new Set<string>();
  const changes: FileChange[] = [];
  const owned: OwnedFile[] = [];
  for (const file of files) {
    validateRelativePath(file.path, file.kind, harness);
    if (names.has(file.path))
      throw new InstallationError(`duplicate installed path: ${file.path}`);
    names.add(file.path);
    const path = join(canonicalDestination, file.path);
    const before = readSnapshot(path);
    const after = Buffer.from(file.content);
    const previousFile = previousByPath.get(file.path);
    if (
      before !== undefined &&
      !before.content.equals(after) &&
      (previousFile === undefined ||
        hash(before.content) !== previousFile.sha256)
    )
      throw new InstallationError(
        `preserved conflicting file: ${path}; move it aside or restore the recorded version before reinstalling`,
      );
    changes.push({ path, before, after });
    owned.push({ path: file.path, kind: file.kind, sha256: hash(after) });
  }
  const stale = (previous?.files ?? [])
    .filter((file) => !names.has(file.path))
    .map((file) => ({
      file,
      before: readSnapshot(join(canonicalDestination, file.path)),
    }));
  const retainedAgents = stale.some(
    ({ file, before }) =>
      file.kind === "agent" &&
      before !== undefined &&
      hash(before.content) !== file.sha256,
  );
  for (const { file, before } of stale) {
    if (before === undefined) continue;
    const path = join(canonicalDestination, file.path);
    if (
      hash(before.content) !== file.sha256 ||
      (file.kind === "support" && retainedAgents)
    ) {
      owned.push(file);
      options.stdout?.(`preserved: ${path}\n`);
    } else changes.push({ path, before });
  }
  // OpenCode allows external directories by default, so it never needs a grant
  const grant =
    harness === "opencode" || options.writeGrant === undefined
      ? { changes: [] }
      : planWriteGrant(harness, options.writeGrant);
  changes.push(...grant.changes);
  const receipt: Receipt = {
    version: 1,
    harness,
    destination: canonicalDestination,
    files: owned.sort((left, right) => left.path.localeCompare(right.path)),
  };
  changes.push({
    path: receiptPath,
    before: beforeReceipt,
    after: Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`),
  });
  commitFiles(changes);
  for (const file of files)
    options.stdout?.(`installed: ${join(canonicalDestination, file.path)}\n`);
  for (const { path } of grant.changes)
    options.stdout?.(`granted write access: ${path}\n`);
  if (grant.manual !== undefined)
    options.stdout?.(`grant write access by hand: ${grant.manual}\n`);
}

/**
 * removes unchanged owned files while retaining edited agents and their support
 * @param destination installed agent directory
 * @param options harness and output settings
 * @returns removal and preservation counts
 */
export function uninstallAgents(
  destination: string,
  options: InstallationOptions = {},
): UninstallResult {
  const canonicalDestination = canonicalDirectory(destination);
  const harness = options.harness ?? "claude";
  const receiptPath = join(canonicalDestination, receiptRelativePath);
  const beforeReceipt = readSnapshot(receiptPath);
  const previous = readReceipt(beforeReceipt, canonicalDestination, harness);
  if (previous === undefined) return { removed: 0, preserved: 0 };
  const candidates = previous.files.map((file) => ({
    file,
    path: join(canonicalDestination, file.path),
    before: readSnapshot(join(canonicalDestination, file.path)),
  }));
  const preservedAgents = candidates.some(
    ({ file, before }) =>
      file.kind === "agent" &&
      before !== undefined &&
      hash(before.content) !== file.sha256,
  );
  const retained: OwnedFile[] = [];
  const changes: FileChange[] = [];
  for (const { file, path, before } of candidates) {
    if (before === undefined) continue;
    if (
      hash(before.content) !== file.sha256 ||
      (file.kind === "support" && preservedAgents)
    )
      retained.push(file);
    else changes.push({ path, before });
  }
  const removed = changes.length;
  const preserved = retained.length;
  const receipt: Receipt = { ...previous, files: retained };
  const after =
    retained.length === 0
      ? undefined
      : Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
  changes.push({ path: receiptPath, before: beforeReceipt, after });
  commitFiles(changes);
  const write =
    options.stdout ??
    ((text: string): void => {
      process.stdout.write(text);
    });
  for (const file of retained)
    write(`preserved: ${join(canonicalDestination, file.path)}\n`);
  write(`done — removed ${removed} owned file(s); preserved ${preserved}\n`);
  return { removed, preserved };
}

/**
 * resolves only the selected harness's default agent directory
 * @param harness target harness
 * @returns absolute destination directory
 */
export function defaultAgentDestination(harness: HarnessName): string {
  if (harness === "opencode") return resolve(openCodeConfigDirectory(), "agents");
  const home =
    harness === "claude"
      ? resolve(homedir(), ".claude")
      : harness === "codex"
        ? (process.env.CODEX_HOME || resolve(homedir(), ".codex"))
        : (process.env.GROK_HOME || resolve(homedir(), ".grok"));
  return resolve(home, "agents");
}

function readReceipt(
  snapshot: FileSnapshot | undefined,
  destination: string,
  harness: HarnessName,
): Receipt | undefined {
  assertSafePath(destination);
  if (snapshot === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(snapshot.content.toString("utf8"));
  } catch (error) {
    throw new InstallationError(
      `invalid installation receipt: ${(error as Error).message}`,
      { cause: error },
    );
  }
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    value.harness !== harness ||
    value.destination !== destination ||
    !Array.isArray(value.files)
  )
    throw new InstallationError(
      `invalid installation receipt or harness/destination mismatch: ${destination}`,
    );
  const names = new Set<string>();
  const files: OwnedFile[] = value.files.map((file: unknown) => {
    if (
      !isRecord(file) ||
      typeof file.path !== "string" ||
      typeof file.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(file.sha256) ||
      (file.kind !== "agent" && file.kind !== "support")
    )
      throw new InstallationError("invalid owned file in installation receipt");
    validateRelativePath(file.path, file.kind, harness);
    if (names.has(file.path))
      throw new InstallationError(
        `duplicate path in installation receipt: ${file.path}`,
      );
    names.add(file.path);
    return { path: file.path, sha256: file.sha256, kind: file.kind };
  });
  return {
    version: 1,
    harness,
    destination,
    files,
  };
}

function validateRelativePath(
  path: string,
  kind: OwnedFile["kind"],
  harness: HarnessName,
): void {
  if (
    isAbsolute(path) ||
    path
      .split("/")
      .some((part) => part === "" || part === "." || part === "..") ||
    /[\\\r\n\0]/.test(path) ||
    path === receiptRelativePath ||
    (kind === "agent"
      ? !new RegExp(
          `^[a-z0-9]+(?:-[a-z0-9]+)*\\.${harness === "codex" ? "toml" : "md"}$`,
        ).test(path)
      : !path.startsWith(".essential/"))
  )
    throw new InstallationError(`unsafe owned path: ${JSON.stringify(path)}`);
}

function assertUtf8(snapshot: FileSnapshot | undefined, path: string): void {
  if (
    snapshot !== undefined &&
    !Buffer.from(snapshot.content.toString("utf8")).equals(snapshot.content)
  )
    throw new InstallationError(`Grok AGENTS.md is not UTF-8: ${path}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hash(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}
