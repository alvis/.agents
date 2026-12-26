import { spawnSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  mkdtemp,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createStorybookCommandEnvironment } from "./storybook-test-support";

import type { SpawnSyncReturns } from "node:child_process";

const scripts = join(
  import.meta.dirname,
  "..",
  "skills",
  "review",
  "scripts",
  "storybook",
);

function runScript(
  script: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  cwd: string,
): SpawnSyncReturns<string> {
  return spawnSync(join(scripts, script), args, {
    cwd,
    env: environment,
    encoding: "utf8",
    timeout: 15_000,
  });
}

describe("storybook script injection paths", () => {
  it.each([
    ["list-stories.sh", ["--cdp", "9222", "--url", "http://storybook"]],
    [
      "scrape-panels.sh",
      ["--cdp", "9222", "--url", "http://storybook", "--story", "button"],
    ],
  ] as const)(
    "should resolve shared injection for %s",
    async (script, args) => {
      const root = await mkdtemp(join(tmpdir(), "storybook-injection-"));
      const runDir = join(root, "run");
      try {
        const environment = await createStorybookCommandEnvironment(root);
        const result = runScript(
          script,
          script === "list-stories.sh" ? args : [...args, "--run-dir", runDir],
          environment,
          root,
        );

        expect(result.status).toBe(0);
        expect(result.stderr).not.toContain("missing injection");
        expect(result.stdout).not.toBe("");
        expect(await readFile(join(root, "commands.log"), "utf8")).toContain(
          "--cdp 9222",
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    20_000,
  );

  it("should pass an explicit run directory through the capture script", async () => {
    const root = await mkdtemp(join(tmpdir(), "storybook-run-dir-"));
    const runDir = join(root, "explicit-run");
    try {
      const environment = await createStorybookCommandEnvironment(root);
      const result = runScript(
        "capture-states.sh",
        [
          "--cdp",
          "9222",
          "--url",
          "http://storybook",
          "--story",
          "button",
          "--run-dir",
          runDir,
        ],
        environment,
        root,
      );

      expect(result.status).toBe(0);
      expect(result.stdout?.trim()).toContain("states.json");
      expect(result.stderr).not.toContain("missing injection");
      expect(result.stdout).toContain(runDir);
      expect(await readFile(join(root, "commands.log"), "utf8")).toContain(
        "--cdp 9222",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("should ground a screenshot with the state's prompt from the bundled template", async () => {
    const root = await mkdtemp(join(tmpdir(), "storybook-ground-"));
    try {
      const environment = await createStorybookCommandEnvironment(root);
      const claude = join(root, "bin", "claude");
      await writeFile(
        claude,
        `#!/bin/sh\nprintf '%s\\n' "$*" > "${join(root, "prompt.log")}"\nprintf 'ISSUES: none\\n'\n`,
      );
      await chmod(claude, 0o755);
      const image = join(root, "default.png");
      await writeFile(image, "");

      const result = runScript(
        "ground.sh",
        ["--image", image, "--state", "default"],
        environment,
        root,
      );
      const prompt = await readFile(join(root, "prompt.log"), "utf8");

      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({
        state: "default",
        issues: [],
        raw: "ISSUES: none",
      });
      expect(prompt).toContain(`Image: ${image}`);
      expect(prompt.split(`Image: ${image}`)[0]?.trim()).not.toBe("");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("should degrade to an empty list when the shared story injection is unavailable", async () => {
    const root = await mkdtemp(join(tmpdir(), "storybook-missing-injection-"));
    try {
      const copiedScript = join(
        root,
        "plugin",
        "skills",
        "review",
        "scripts",
        "storybook",
        "list-stories.sh",
      );
      await mkdir(join(copiedScript, ".."), { recursive: true });
      await copyFile(join(scripts, "list-stories.sh"), copiedScript);
      await chmod(copiedScript, 0o755);
      const environment = await createStorybookCommandEnvironment(root);
      const result = spawnSync(
        copiedScript,
        ["--cdp", "9222", "--url", "http://storybook"],
        { cwd: root, env: environment, encoding: "utf8", timeout: 15_000 },
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("missing injection");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("should return usage errors without creating a run directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "storybook-usage-"));
    try {
      const environment = await createStorybookCommandEnvironment(root);
      const result = runScript("capture-states.sh", [], environment, root);

      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("usage:");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
