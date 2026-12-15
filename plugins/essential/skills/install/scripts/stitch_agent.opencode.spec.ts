import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, onTestFinished } from "vitest";

import { AgentTemplateError, stitchOpenCodeAgentDefinition } from "./stitch_agent.ts";

interface TemplateOptions {
  readonly claude?: Record<string, unknown>;
  readonly description?: string;
  readonly body?: string;
}

const defaultClaude = { maxTurns: 40, initialPrompt: "Greet the user, then wait.", color: "blue" };

function temporaryDirectory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "stitch-opencode-")));
  onTestFinished(() => {
    rmSync(path, { force: true, recursive: true });
  });
  return path;
}

function memory(name: string): string {
  return `\n## Memory\n\nI retain durable facts in \`<state-root>/memories/${name}/MEMORY.mdcx\` following \`essential:templates/memory.md\`. Claims carry evidence and a last-verified date. I archive stale claims before 150 lines or 20KB, with detail in \`topics/<stable-area>/<specific-subject>.md\`.\n`;
}

/**
 * writes a checkout holding an essential plugin and one agent template
 * @param name the agent's name
 * @param options Claude settings, description and body overrides
 * @returns the checkout and the template directory
 */
function fixture(name: string, options: TemplateOptions = {}): { readonly root: string; readonly template: string } {
  const root = temporaryDirectory();
  mkdirSync(join(root, "plugins/essential/directions"), { recursive: true });
  mkdirSync(join(root, "plugins/essential/references"), { recursive: true });
  writeFileSync(join(root, "plugins/essential/directions/lead.md"), "Lead.\n");
  writeFileSync(join(root, "plugins/essential/references/state-systems.md"), "State.\n");
  const template = join(root, "plugins/coding/agents", name);
  mkdirSync(join(template, "frontmatter"), { recursive: true });
  const write = (file: string, value: unknown): void => writeFileSync(join(template, "frontmatter", file), JSON.stringify(value));
  write("meta.json", {
    name,
    description: options.description ?? "Test role. Preferably named Ava, Kit, or June when the main agent spawns this role.",
    requirements: { model: "capable", effort: "deliberate" },
  });
  write("claude.json", options.claude ?? defaultClaude);
  write("codex.json", {});
  write("grok.json", {});
  writeFileSync(join(template, "base.md"), options.body ?? `# ${name}\n\nApply @essential:directions/lead.md.\n${memory(name)}`);
  return { root, template };
}

describe("fn:stitchOpenCodeAgentDefinition", () => {
  it("should open with the subagent frontmatter, then the initial prompt, then the body with essential references in the checkout", () => {
    const { root, template } = fixture("first-agent");
    const file = stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root });

    expect(file.split("\n").slice(0, 10)).toEqual([
      "---",
      'description: "Test role. Preferably named Ava, Kit, or June when the main agent spawns this role."',
      "mode: subagent",
      "steps: 40",
      'color: "#3b82f6"',
      "---",
      "",
      "Greet the user, then wait.",
      "",
      "# first-agent",
    ]);
    expect(file).toContain(`Apply @${root}/plugins/essential/directions/lead.md.`);
    expect(file).toContain(`@${root}/plugins/essential/references/state-systems.md`);
    expect(file.endsWith("\n")).toBe(true);
    expect(file.endsWith("\n\n")).toBe(false);
  });

  it.each([
    { color: "blue", hex: "#3b82f6" },
    { color: "cyan", hex: "#06b6d4" },
    { color: "green", hex: "#22c55e" },
    { color: "magenta", hex: "#d946ef" },
    { color: "orange", hex: "#f97316" },
    { color: "purple", hex: "#a855f7" },
    { color: "red", hex: "#ef4444" },
    { color: "yellow", hex: "#eab308" },
  ])("should project the Claude color $color to $hex", ({ color, hex }) => {
    const { root, template } = fixture("colored", { claude: { ...defaultClaude, color } });

    expect(stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root })).toContain(`\ncolor: "${hex}"\n`);
  });

  it.each([
    { case: "an unknown color name", claude: { ...defaultClaude, color: "chartreuse" } },
    { case: "a color that is not text", claude: { ...defaultClaude, color: 7 } },
    { case: "no color", claude: { maxTurns: 40, initialPrompt: "Wait." } },
  ])("should leave the color out for $case", ({ claude }) => {
    const { root, template } = fixture("plain", { claude });

    expect(stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root })).not.toContain("color:");
  });

  it("should escape quotes, backslashes, line breaks and non-ASCII characters in the description", () => {
    const { root, template } = fixture("escaped", { description: 'Says "hi" \\ and\nleaves é ✓ 😀. Preferably named Ava, Kit, or June when the main agent spawns this role.' });
    const line = stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root }).split("\n")[1]!;

    expect(line).toBe('description: "Says \\"hi\\" \\\\ and\\nleaves \\u00e9 \\u2713 \\ud83d\\ude00. Preferably named Ava, Kit, or June when the main agent spawns this role."');
  });

  it("should trim the initial prompt and the end of the body", () => {
    const { root, template } = fixture("trimmed", { claude: { ...defaultClaude, initialPrompt: "\n  Wait here.  \n" } });
    const file = stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root });

    expect(file).toContain("---\n\nWait here.\n\n# trimmed");
  });

  it("should leave a body with no essential reference as it is", () => {
    const { root, template } = fixture("bare", { body: `# bare\n${memory("bare")}` });

    expect(stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root })).not.toContain(`@${root}/plugins/essential/directions`);
  });

  it.each([
    { case: "no turn limit", claude: { initialPrompt: "Wait." }, message: "agent limited requires a positive maxTurns" },
    { case: "a zero turn limit", claude: { maxTurns: 0, initialPrompt: "Wait." }, message: "agent limited requires a positive maxTurns" },
    { case: "a fractional turn limit", claude: { maxTurns: 1.5, initialPrompt: "Wait." }, message: "agent limited requires a positive maxTurns" },
    { case: "a turn limit that is text", claude: { maxTurns: "5", initialPrompt: "Wait." }, message: "agent limited requires a positive maxTurns" },
    { case: "no initial prompt", claude: { maxTurns: 5 }, message: "agent limited requires initialPrompt" },
    { case: "a blank initial prompt", claude: { maxTurns: 5, initialPrompt: "  \n" }, message: "agent limited requires initialPrompt" },
  ])("should refuse a template with $case", ({ claude, message }) => {
    const { root, template } = fixture("limited", { claude });

    expect(() => stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root })).toThrow(new AgentTemplateError(message));
  });

  it("should refuse hooks it holds no reviewed fence for, as a template error that keeps the policy error", () => {
    const { root, template } = fixture("unreviewed", { claude: { ...defaultClaude, hooks: { PreToolUse: [] } } });
    const error = (() => {
      try {
        stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root });
      } catch (caught) {
        return caught as AgentTemplateError;
      }
      throw new Error("expected a refusal");
    })();

    expect([error, (error.cause as Error).name]).toEqual([new AgentTemplateError("unsupported security-sensitive hooks for agent unreviewed"), "Error"]);
  });

  it("should refuse an essential reference the checkout's essential plugin cannot resolve", () => {
    const { root, template } = fixture("dangling");
    rmSync(join(root, "plugins/essential/directions/lead.md"));

    expect(() => stitchOpenCodeAgentDefinition(template, { marketplaceRoot: root })).toThrow(`missing Essential reference: ${join(root, "plugins/essential/directions/lead.md")}`);
  });
});
