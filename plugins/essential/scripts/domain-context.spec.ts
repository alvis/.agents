import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { resolveDomainContext } from "./domain-context.ts";

interface FixturePlugin {
  readonly name: string;
  readonly path: string;
  readonly enabled: boolean;
  readonly trusted: boolean;
}

/**
 * makes a folder removed when the calling test finishes
 * @param name starts the folder's name
 * @returns its path
 */
function temporaryDirectory(name: string): string {
  const path = mkdtempSync(join(tmpdir(), name));

  onTestFinished(() => rmSync(path, { recursive: true, force: true }));

  return path;
}

function createPlugin(root: string, name: string): FixturePlugin {
  const path = join(root, `${name} plugin`);
  mkdirSync(join(path, "hooks"), { recursive: true });
  writeFileSync(
    join(path, "hooks/context.json"),
    JSON.stringify({
      request_patterns: [`/${name}:`],
      tool_patterns: [`^${name}_tool$`],
      agent_patterns: [`^${name}_worker$`],
    }),
  );
  writeFileSync(
    join(path, "hooks/ALLAGENT.md"),
    `${name}-all={{PLUGIN_DIR}}\n`,
  );
  writeFileSync(join(path, "hooks/MAINAGENT.md"), `${name}-main\n`);
  writeFileSync(join(path, "hooks/SUBAGENT.md"), `${name}-child\n`);
  return { name, path, enabled: true, trusted: true };
}

describe("fn:resolveDomainContext", () => {
  it("should omit unrelated domains and incrementally activate later and cross-domain requests", () => {
    const root = temporaryDirectory("domain context ");
    const alpha = createPlugin(root, "alpha");
    const beta = createPlugin(root, "beta");
    const params = {
      plugins: [alpha, beta],
      cwd: root,
      audience: "main" as const,
    };
    const unrelated = resolveDomainContext({
      ...params,
      evidence: { prompt: "What is 2 plus 2?" },
    });

    expect(unrelated.context).toBe("");

    const first = resolveDomainContext({
      ...params,
      evidence: { prompt: "/alpha:build" },
      receipt: unrelated.receipt,
    });
    expect(first.context).toContain("alpha-all=");
    expect(first.context).not.toContain("beta-all=");
    const repeat = resolveDomainContext({
      ...params,
      evidence: { prompt: "/alpha:build" },
      receipt: first.receipt,
    });
    expect(repeat.context).toBe("");
    const cross = resolveDomainContext({
      ...params,
      evidence: { prompt: "/alpha:build /beta:build" },
      receipt: repeat.receipt,
    });
    expect(cross.context).toContain("beta-all=");
    expect(cross.context).not.toContain("alpha-all=");
  });

  it("should redeliver changed payload bytes while keeping unchanged payloads silent", () => {
    const root = temporaryDirectory("domain context ");
    const plugin = createPlugin(root, "alpha");
    const params = {
      plugins: [plugin],
      cwd: root,
      audience: "main" as const,
      evidence: { prompt: "/alpha:build" },
    };
    const first = resolveDomainContext(params);
    writeFileSync(join(plugin.path, "hooks/ALLAGENT.md"), "changed-all\n");

    const changed = resolveDomainContext({
      ...params,
      receipt: first.receipt,
    });

    expect(changed.context).toContain("changed-all");
    expect(changed.context).not.toContain("alpha-all=");
    expect(
      resolveDomainContext({ ...params, receipt: changed.receipt }).context,
    ).toBe("");
  });

  it.each(["", "not-json", "{}", '{"digest":"forged","activeRoots":[]}'])(
    "should safely recover malformed receipt %s",
    (receipt) => {
      const root = temporaryDirectory("domain context ");
      const plugin = createPlugin(root, "alpha");
      const params = {
        plugins: [plugin],
        cwd: root,
        audience: "main" as const,
        evidence: { prompt: "/alpha:build" },
      };
      const recovered = resolveDomainContext({ ...params, receipt });

      expect(recovered.context).toContain("alpha-all=");
      expect(
        resolveDomainContext({ ...params, receipt: recovered.receipt })
          .context,
      ).toBe("");
    },
  );

  it.each(["cwd", "audience", "enabled roots", "policy"])(
    "should reject receipts from a changed %s scope",
    (scope) => {
      const root = temporaryDirectory("domain context ");
      const plugin = createPlugin(root, "alpha");
      const params = {
        plugins: [plugin],
        cwd: root,
        audience: "main" as const,
        evidence: { prompt: "/alpha:build" },
      };
      const first = resolveDomainContext(params);
      const other = join(root, "other");
      mkdirSync(other);
      if (scope === "policy")
        writeFileSync(
          join(plugin.path, "hooks/context.json"),
          JSON.stringify({
            request_patterns: ["alpha"],
            tool_patterns: [],
            agent_patterns: [],
          }),
        );
      const changed = resolveDomainContext({
        ...params,
        receipt: first.receipt,
        cwd: scope === "cwd" ? other : root,
        audience: scope === "audience" ? "subagent" : "main",
        plugins:
          scope === "enabled roots"
            ? [plugin, createPlugin(root, "beta")]
            : [plugin],
      });

      expect(changed.context).toContain("alpha-all=");
      if (scope === "audience") {
        expect(changed.context).toContain("alpha-child");
        expect(changed.context).not.toContain("alpha-main");
      }
    },
  );

  it("should reset retained delivery explicitly and activate through tool and agent evidence", () => {
    const root = temporaryDirectory("domain context ");
    const plugin = createPlugin(root, "alpha");
    const params = {
      plugins: [plugin],
      cwd: root,
      audience: "main" as const,
      evidence: { tool_name: "alpha_tool" },
    };
    const first = resolveDomainContext(params);

    expect(first.context).toContain("alpha-all=");
    expect(
      resolveDomainContext({ ...params, receipt: first.receipt }).context,
    ).toBe("");
    expect(
      resolveDomainContext({ ...params, receipt: first.receipt, reset: true })
        .context,
    ).toContain("alpha-all=");
    const child = resolveDomainContext({
      ...params,
      audience: "subagent",
      evidence: { agent_type: "alpha_worker" },
    });
    expect(child.context).toContain("alpha-child");
    expect(child.context).not.toContain("alpha-main");
  });
});
