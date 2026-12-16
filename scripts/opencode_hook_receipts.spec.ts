import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  GROK_DELIVERY_PAYLOAD,
  nativeDomainPayloadCommand,
  nativePayloadCommand,
  nativeScriptCommand,
  nativeSkillScriptCommand,
} from "./harness_contract.ts";
import { resolveHookReceipts } from "./opencode_hook_receipts.ts";
import {
  createTemporaryDirectory,
  removeTemporaryDirectory,
  writeFixture,
} from "./test-support.ts";

type JsonObject = Record<string, unknown>;

const contract = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "opencode_contract.json"), "utf8"),
) as JsonObject;

function globalHooks(command: string, event: string, matcher?: string): string {
  const registration: Record<string, unknown> = {
    hooks: [{ command, type: "command" }],
  };
  if (matcher !== undefined) registration.matcher = matcher;
  return `${JSON.stringify({ hooks: { [event]: [registration] } })}\n`;
}

describe("OpenCode hook receipt command validation", () => {
  it("should bind review publication enforcement to the projected gate and contract", async () => {
    const pluginRoot = await createTemporaryDirectory(
      "opencode-review-receipt-",
    );
    const gate = "hooks/scripts/validate-review-publication";
    const runtime = "skills/pr/scripts/review-publication.ts";
    const { matcher } = (contract.opencode_hooks as {
      scripts: Record<string, { matcher: string }>;
    }).scripts["validate-review-publication"];
    const templates = [
      "skills/pr/templates/inline-review.md",
      "skills/pr/templates/overall-review.md",
    ];
    try {
      await writeFixture(
        pluginRoot,
        "hooks/hooks.json",
        globalHooks(
          nativeScriptCommand(gate.replace("hooks/scripts/", ""), { failClosed: true }),
          "PreToolUse",
          matcher,
        ),
      );
      await writeFixture(pluginRoot, gate, "#!/bin/sh\nexit 0\n");
      await writeFixture(pluginRoot, runtime, "export {};\n");
      for (const template of templates)
        await writeFixture(pluginRoot, template, "fixture template\n");
      const params = {
        contract,
        pluginFiles: ["hooks/hooks.json", gate, runtime, ...templates],
        pluginName: "coding",
        pluginRoot,
      };

      expect(resolveHookReceipts(params)).toEqual([
        {
          audiences: ["root", "child"],
          enforcement_mode: "before",
          managed_resource: `coding/${gate}`,
          permission_actions: ["shell"],
          requirements: {
            supporting_resource: `coding/${runtime}`,
            supporting_resources: templates.map(
              (template) => `coding/${template}`,
            ),
          },
          source_event: "PreToolUse",
          source_order: 0,
          source_plugin: "coding",
          source_scope: "global",
          tool_aliases: [...matcher.split("|"), "shell"],
        },
      ]);
      for (const missing of templates) {
        expect(() =>
          resolveHookReceipts({
            ...params,
            pluginFiles: params.pluginFiles.filter((path) => path !== missing),
          }),
        ).toThrow(/resource is not in its plugin/);
      }
      expect(() =>
        resolveHookReceipts({
          ...params,
          pluginFiles: ["hooks/hooks.json", gate],
        }),
      ).toThrow(/resource is not in its plugin/);
    } finally {
      await removeTemporaryDirectory(pluginRoot);
    }
  });

  it("should bind the Stop checkpoint to its runtime and prompt so the adapter can enforce it at idle", async () => {
    const pluginRoot = await createTemporaryDirectory("opencode-stop-receipt-");
    const script = "hooks/scripts/stop-first";
    const runtime = "scripts/state-checkpoint.ts";
    const prompt = "hooks/STOP.md";
    try {
      await writeFixture(
        pluginRoot,
        "hooks/hooks.json",
        globalHooks(nativeScriptCommand(script.replace("hooks/scripts/", ""), { pluginPaths: [prompt] }), "Stop"),
      );
      for (const file of [script, runtime, prompt]) await writeFixture(pluginRoot, file, "fixture\n");
      const params = { contract, pluginFiles: ["hooks/hooks.json", script, runtime, prompt], pluginName: "essential", pluginRoot };

      expect(resolveHookReceipts(params)).toEqual([
        {
          audiences: ["root", "child"],
          enforcement_mode: "stop",
          managed_resource: `essential/${script}`,
          permission_actions: [],
          requirements: {
            supporting_resource: `essential/${runtime}`,
            supporting_resources: [`essential/${prompt}`],
          },
          source_event: "Stop",
          source_order: 0,
          source_plugin: "essential",
          source_scope: "global",
          tool_aliases: [],
        },
      ]);
      expect(() => resolveHookReceipts({ ...params, pluginFiles: ["hooks/hooks.json", script, runtime] })).toThrow(/resource is not in its plugin/);
    } finally {
      await removeTemporaryDirectory(pluginRoot);
    }
  });

  it("should not require a projected agent for an unguarded MAINAGENT payload", async () => {
    const pluginRoot = await createTemporaryDirectory("opencode-hook-receipt-");
    try {
      await writeFixture(
        pluginRoot,
        "hooks/hooks.json",
        globalHooks(
          nativePayloadCommand("SessionStart", "MAINAGENT"),
          "SessionStart",
        ),
      );
      await writeFixture(pluginRoot, "hooks/MAINAGENT.md", "payload\n");

      const receipts = resolveHookReceipts({
        contract,
        pluginFiles: ["hooks/MAINAGENT.md", "hooks/hooks.json"],
        pluginName: "coding",
        pluginRoot,
      });

      expect(receipts).toHaveLength(1);
      expect(receipts[0]?.requirements).toEqual({});
    } finally {
      await removeTemporaryDirectory(pluginRoot);
    }
  });

  it.each(["essential", "web"])(
    "should project %s's MAINAGENT payload without any installed agent",
    async (pluginName) => {
      const pluginRoot = await createTemporaryDirectory(
        "opencode-hook-receipt-",
      );
      try {
        await writeFixture(
          pluginRoot,
          "hooks/hooks.json",
          globalHooks(
            nativePayloadCommand("SessionStart", "MAINAGENT"),
            "SessionStart",
          ),
        );
        await writeFixture(pluginRoot, "hooks/MAINAGENT.md", "payload\n");

        const receipts = resolveHookReceipts({
          contract,
          pluginFiles: ["hooks/MAINAGENT.md", "hooks/hooks.json"],
          pluginName,
          pluginRoot,
        });

        expect(receipts).toHaveLength(1);
        expect(receipts[0]?.requirements).toEqual({});
      } finally {
        await removeTemporaryDirectory(pluginRoot);
      }
    },
  );

  it("should reject a recognized payload command with a prefix mutation", async () => {
    const pluginRoot = await createTemporaryDirectory("opencode-hook-receipt-");
    try {
      const command = nativePayloadCommand("SessionStart", "ALLAGENT");
      await writeFixture(
        pluginRoot,
        "hooks/hooks.json",
        globalHooks(`true; ${command}`, "SessionStart"),
      );
      await writeFixture(pluginRoot, "hooks/ALLAGENT.md", "payload\n");

      expect(() =>
        resolveHookReceipts({
          contract,
          pluginFiles: ["hooks/ALLAGENT.md", "hooks/hooks.json"],
          pluginName: "fixture",
          pluginRoot,
        }),
      ).toThrow(/unsupported OpenCode hook command/);
    } finally {
      await removeTemporaryDirectory(pluginRoot);
    }
  });

  it("should reject a recognized global script with a suffix mutation", async () => {
    const pluginRoot = await createTemporaryDirectory("opencode-hook-receipt-");
    try {
      const command = nativeScriptCommand("validate-question");
      await writeFixture(
        pluginRoot,
        "hooks/hooks.json",
        globalHooks(
          `${command}; true`,
          "PreToolUse",
          "AskUserQuestion|request_user_input|request_user_input_async|ask_user_question",
        ),
      );
      await writeFixture(
        pluginRoot,
        "hooks/scripts/validate-question",
        "#!/bin/sh\n",
      );
      await writeFixture(pluginRoot, "hooks/scripts/context.sh", "#!/bin/sh\n");

      expect(() =>
        resolveHookReceipts({
          contract,
          pluginFiles: [
            "hooks/hooks.json",
            "hooks/scripts/context.sh",
            "hooks/scripts/validate-question",
          ],
          pluginName: "fixture",
          pluginRoot,
        }),
      ).toThrow(/unsupported OpenCode hook command/);
    } finally {
      await removeTemporaryDirectory(pluginRoot);
    }
  });

  it("should reject a recognized skill script with an argument mutation", async () => {
    const pluginRoot = await createTemporaryDirectory("opencode-hook-receipt-");
    try {
      const command = `${nativeSkillScriptCommand("commit", "pre-commit-hook.sh")} --extra`;
      await writeFixture(
        pluginRoot,
        "skills/commit/SKILL.md",
        [
          "---",
          "name: commit",
          "hooks:",
          "  PreToolUse:",
          '    - matcher: "Bash"',
          "      hooks:",
          "        - type: command",
          `          command: ${JSON.stringify(command)}`,
          "---",
          "",
        ].join("\n"),
      );
      await writeFixture(
        pluginRoot,
        "skills/commit/scripts/pre-commit-hook.sh",
        "#!/bin/sh\n",
      );

      expect(() =>
        resolveHookReceipts({
          contract,
          pluginFiles: [
            "skills/commit/SKILL.md",
            "skills/commit/scripts/pre-commit-hook.sh",
          ],
          pluginName: "coding",
          pluginRoot,
        }),
      ).toThrow(/unsupported OpenCode hook command/);
    } finally {
      await removeTemporaryDirectory(pluginRoot);
    }
  });

  it.each(["PreToolUse", "PostToolUse", "PostCompact"])(
    "should project no receipt for Essential's Grok Build %s delivery hook",
    async (event) => {
      const pluginRoot = await createTemporaryDirectory("opencode-hook-receipt-");
      try {
        await writeFixture(
          pluginRoot,
          "hooks/hooks.json",
          globalHooks(nativeDomainPayloadCommand(event, GROK_DELIVERY_PAYLOAD), event, ".*"),
        );

        const receipts = resolveHookReceipts({
          contract,
          pluginFiles: ["hooks/hooks.json"],
          pluginName: "fixture",
          pluginRoot,
        });

        expect(receipts).toEqual([]);
      } finally {
        await removeTemporaryDirectory(pluginRoot);
      }
    },
  );

  it("should reject an exact command registered under a changed matcher", async () => {
    const pluginRoot = await createTemporaryDirectory("opencode-hook-receipt-");
    try {
      const command = nativeScriptCommand("validate-question");
      await writeFixture(
        pluginRoot,
        "hooks/hooks.json",
        globalHooks(command, "PreToolUse", "AskUserQuestion|mutated"),
      );

      expect(() =>
        resolveHookReceipts({
          contract,
          pluginFiles: ["hooks/hooks.json"],
          pluginName: "fixture",
          pluginRoot,
        }),
      ).toThrow(/unsupported OpenCode hook registration/);
    } finally {
      await removeTemporaryDirectory(pluginRoot);
    }
  });
});
