import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { onTestFinished, vi } from "vitest";

/**
 * creates a temporary directory that lasts until the running test ends
 * @returns absolute path of the created directory
 */
export async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "imagine-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/**
 * silences stderr for the running test
 * @returns reader for the chunks written to stderr so far
 */
export function captureStderr(): () => string[] {
  const write = vi
    .spyOn(process.stderr, "write")
    .mockImplementation(() => true);
  return () => write.mock.calls.map(([chunk]) => String(chunk));
}
