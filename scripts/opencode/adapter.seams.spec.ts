import { describe, expect, it, vi } from "vitest";

import { selectMarketplacePlugins } from "../../plugins/essential/scripts/marketplace.ts";
import { resolveHookReceipts } from "../opencode_hook_receipts.ts";
import { createFixtureRepo, createGateRepo, startAdapter } from "./fixture-repo.ts";

import type { HookReceipt } from "../opencode_hook_receipts.ts";

// both modules pass straight through to the real implementation; a spec swaps in a failing or altered answer for the one call it exercises
vi.mock("../../plugins/essential/scripts/marketplace.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../plugins/essential/scripts/marketplace.ts")>();
  return { ...actual, selectMarketplacePlugins: vi.fn(actual.selectMarketplacePlugins) } satisfies Partial<typeof actual>;
});
vi.mock("../opencode_hook_receipts.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../opencode_hook_receipts.ts")>();
  return { ...actual, resolveHookReceipts: vi.fn(actual.resolveHookReceipts) } satisfies Partial<typeof actual>;
});

/** makes the receipt resolver answer with each receipt of the named plugin changed, which no contract can produce */
function alterReceipts(pluginName: string, change: (receipt: HookReceipt) => HookReceipt): void {
  const resolve = vi.mocked(resolveHookReceipts);
  const real = resolve.getMockImplementation()!;
  resolve.mockImplementation((params) => real(params).map((receipt) => (params.pluginName === pluginName ? change(receipt) : receipt)));
}

describe("opencode adapter beside the modules it trusts", () => {
  describe("plugin selection", () => {
    it("should let a failure that is not a marketplace refusal through unchanged", async () => {
      vi.mocked(selectMarketplacePlugins).mockImplementation(() => {
        throw new RangeError("stack exhausted");
      });

      await expect(startAdapter({ repo: createFixtureRepo() })).rejects.toEqual(new RangeError("stack exhausted"));
    });
  });

  describe("hook receipts", () => {
    it("should refuse setup when a domain receipt carries no runtime to run", async () => {
      const repo = createGateRepo();
      alterReceipts("coding", (receipt) => (receipt.enforcement_mode === "domain" ? { ...receipt, requirements: { supporting_resource: receipt.requirements.supporting_resource! } } : receipt));

      await expect(startAdapter({ repo })).rejects.toThrow("invalid Alvis OpenCode domain runtime receipt");
    });

    it("should refuse setup when a gate names the runtime of another plugin", async () => {
      const repo = createGateRepo();
      alterReceipts("coding", (receipt) => (receipt.enforcement_mode === "domain" ? receipt : { ...receipt, requirements: { ...receipt.requirements, runtime_resource: "essential/scripts/domain-context.ts" } }));

      await expect(startAdapter({ repo })).rejects.toThrow("invalid Alvis OpenCode hook receipt");
    });
  });
});
