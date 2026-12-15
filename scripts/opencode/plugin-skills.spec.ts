import { mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createFakeOpenCodeContext } from "../opencode-fake-context.ts";
import { createFixtureRepo, makeDirectory, repoRoot, startAdapter, writeText } from "./fixture-repo.ts";
import { createPluginFileReader } from "./plugin-files.js";
import { loadSkills } from "./plugin-skills.js";

import type { FakeCommandDefinition, FakeSkill } from "../opencode-fake-context.ts";

/** a SKILL.md with the frontmatter the adapter accepts */
function skillText(description: string, body = "body\n"): string {
  return `---\nname: one\ndescription: ${description}\n---\n${body}`;
}

/** a fixture checkout holding Essential and one skill under it */
function repoWithSkill(text: string, directory = "one"): string {
  const repo = createFixtureRepo();
  writeText(repo, `plugins/essential/skills/${directory}/SKILL.md`, text);
  return repo;
}

/** the skills and commands the host holds after the adapter's transforms run */
function applied(host: ReturnType<typeof createFakeOpenCodeContext>): { readonly skills: Record<string, FakeSkill>; readonly commands: Record<string, FakeCommandDefinition> } {
  return { skills: host.configureSkills(), commands: host.configureCommands() };
}

/** the `<plugin>:<skill>` names and SKILL.md paths of a checkout's selected plugins, found on disk */
function skillsOnDisk(plugins: readonly string[]): [string, string][] {
  return plugins.flatMap((plugin) =>
    readdirSync(join(repoRoot, "plugins", plugin, "skills"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry): [string, string] => [`${plugin}:${entry.name}`, join(repoRoot, "plugins", plugin, "skills", entry.name, "SKILL.md")]),
  );
}

describe("opencode adapter skills and commands", () => {
  describe("registration for the real checkout", () => {
    it("should register one skill and one command per SKILL.md under the colon name, with the real path and the body alone", async () => {
      const host = await startAdapter({ repo: repoRoot, options: { plugins: ["essential"] } });
      const { skills, commands } = applied(host);
      const expected = skillsOnDisk(["essential"]);

      expect(Object.values(skills).map((skill) => [skill.name, skill.path]).sort()).toEqual([...expected].sort());
      expect(Object.values(skills).every((skill) => skill.id === skill.name && !skill.content.startsWith("---") && skill.content !== "")).toBe(true);
      expect(Object.values(skills).every((skill) => skill.description !== undefined && skill.description !== "" && !skill.description.includes("\n"))).toBe(true);
      expect(Object.keys(commands).sort()).toEqual(expected.map(([name]) => name).sort());
      expect(Object.values(commands).map((command) => [command.name, command.description]).sort()).toEqual(Object.values(skills).map((skill) => [skill.name, `Load and run ${skill.name}: ${skill.description}`]).sort());
    });

    it("should register skills of the selected plugins and their dependencies and no other", async () => {
      const host = await startAdapter({ repo: repoRoot, options: { plugins: ["web"] } });
      const { skills, commands } = applied(host);
      const prefixes = (names: string[]): string[] => [...new Set(names.map((name) => name.split(":")[0]!))].sort();

      expect([prefixes(Object.keys(skills)), prefixes(Object.keys(commands))]).toEqual([["coding", "essential", "web"], ["coding", "essential", "web"]]);
      expect(Object.keys(skills).sort()).toEqual(skillsOnDisk(["essential", "coding", "web"]).map(([name]) => name).sort());
    });
  });

  describe("registration for a fixture checkout", () => {
    it.each(["steer", "queue"] as const)("should forward the session, the arguments and %s delivery when a command runs", async (delivery) => {
      const host = await startAdapter({ repo: repoWithSkill(skillText("d")) });
      applied(host);

      await host.runCommand("essential:one", { sessionID: "ses_1", prompt: { text: "add the thing" }, delivery });

      expect(host.synthetic).toEqual([{ sessionID: "ses_1", delivery, text: expect.stringMatching(/essential:one[\s\S]*add the thing/) }]);
    });

    it("should unquote a quoted description and collapse its whitespace while keeping the body", async () => {
      const repo = repoWithSkill(skillText("'A   spaced \t description'", "# body\n\ntext\n"));
      const host = await startAdapter({ repo });

      expect(applied(host).skills["essential:one"]).toEqual({
        id: "essential:one",
        name: "essential:one",
        description: "A spaced description",
        path: join(repo, "plugins/essential/skills/one/SKILL.md"),
        content: "# body\n\ntext\n",
      });
    });

    it("should register skills in directory name order and skip a folder with no SKILL.md", async () => {
      const repo = repoWithSkill(skillText("d"), "b");
      writeText(repo, "plugins/essential/skills/a/SKILL.md", skillText("d"));
      mkdirSync(join(repo, "plugins/essential/skills/hollow"));
      const host = await startAdapter({ repo });

      expect(Object.keys(applied(host).skills)).toEqual(["essential:a", "essential:b"]);
    });

    it("should register no skill for a plugin without a skills folder", async () => {
      const host = await startAdapter({ repo: createFixtureRepo() });

      expect(applied(host)).toEqual({ skills: {}, commands: {} });
    });

    it("should accept a skill name of exactly 64 characters and refuse one of 65", async () => {
      const longest = "a".repeat(64 - "essential:".length);
      const accepted = await startAdapter({ repo: repoWithSkill(skillText("d"), longest) });

      expect(Object.keys(applied(accepted).skills)).toEqual([`essential:${longest}`]);
      await expect(startAdapter({ repo: repoWithSkill(skillText("d"), `${longest}a`) })).rejects.toThrow(`OpenCode skill name exceeds 64 characters: essential:${longest}a`);
    });

    it.each([
      { case: "is empty", text: "", message: "skill has no YAML frontmatter" },
      { case: "has no frontmatter", text: "no frontmatter here\n", message: "skill has no YAML frontmatter" },
      { case: "leaves its frontmatter open", text: "---\nname: one\ndescription: d\n", message: "skill frontmatter is not closed" },
      { case: "names itself twice", text: "---\nname: one\nname: two\ndescription: d\n---\n", message: "skill requires exactly one frontmatter name" },
      { case: "has no name", text: "---\ndescription: d\n---\n", message: "skill requires exactly one frontmatter name" },
      { case: "has no description", text: "---\nname: one\n---\n", message: "skill description missing" },
      { case: "folds its description", text: "---\nname: one\ndescription: >-\n  folded\n---\n", message: "skill description must be one line" },
      { case: "keeps its description as a literal block", text: "---\nname: one\ndescription: |\n  literal\n---\n", message: "skill description must be one line" },
    ])("should refuse setup when a SKILL.md $case", async ({ text, message }) => {
      await expect(startAdapter({ repo: repoWithSkill(text) })).rejects.toThrow(message);
    });

    it("should refuse setup when a plugin's skills entry is a file instead of a folder", async () => {
      const repo = createFixtureRepo();
      writeText(repo, "plugins/essential/skills", "not a folder\n");

      await expect(startAdapter({ repo })).rejects.toThrow(/ENOTDIR/);
    });

    it("should refuse setup for a SKILL.md link whose target is missing", async () => {
      const repo = createFixtureRepo();
      mkdirSync(join(repo, "plugins/essential/skills/one"), { recursive: true });
      symlinkSync(join(makeDirectory("opencode-outside-"), "nowhere"), join(repo, "plugins/essential/skills/one/SKILL.md"));

      await expect(startAdapter({ repo })).rejects.toThrow("unreadable plugin path essential/skills/one/SKILL.md");
    });

    it("should refuse to list skills when the skills folder holds a link to a directory", async () => {
      const repo = createFixtureRepo();
      mkdirSync(join(repo, "plugins/essential/skills"), { recursive: true });
      const linked = join(repo, "plugins/essential/skills/linked");
      symlinkSync(makeDirectory("opencode-outside-"), linked);
      const plugins = [{ name: "essential", root: join(repo, "plugins/essential"), hooks: [] }];

      await expect(loadSkills({ plugins, reader: createPluginFileReader(repo) })).rejects.toThrow(`skills folder contains a link to a directory: ${linked}`);
    });
  });

  describe("sharing one location with other registrations", () => {
    it("should register once when setup runs twice at one location and again when the host reloads", async () => {
      const repo = repoWithSkill(skillText("d"));
      const host = createFakeOpenCodeContext({ directory: makeDirectory("opencode-project-") });
      await startAdapter({ repo, host });
      await startAdapter({ repo, host });
      const first = applied(host);

      expect([Object.keys(first.skills), Object.keys(first.commands)]).toEqual([["essential:one"], ["essential:one"]]);
      expect(applied(host)).toEqual(first);
    });

    it("should show the edited description on the skill and the command when setup runs again after an edit", async () => {
      const repo = repoWithSkill(skillText("old words"));
      const host = createFakeOpenCodeContext({ directory: makeDirectory("opencode-project-") });
      await startAdapter({ repo, host });
      applied(host);
      writeText(repo, "plugins/essential/skills/one/SKILL.md", skillText("new words"));
      await startAdapter({ repo, host });
      const { skills, commands } = applied(host);

      expect([skills["essential:one"]?.description, commands["essential:one"]?.description]).toEqual(["new words", "Load and run essential:one: new words"]);
    });

    it("should refuse setup and register nothing when the host holds the skill id from another file", async () => {
      const repo = repoWithSkill(skillText("d"));
      const held: FakeSkill = { id: "essential:one", name: "essential:one", description: "mine", path: "/somewhere/else/SKILL.md", content: "x" };
      const host = createFakeOpenCodeContext({ directory: makeDirectory("opencode-project-"), skills: [held] });

      await expect(startAdapter({ repo, host })).rejects.toThrow("skill name collision: essential:one is already registered from /somewhere/else/SKILL.md");
      expect([host.registered(), Object.keys(host.configureCommands()), Object.keys(host.configureSkills())]).toEqual([[], [], ["essential:one"]]);
    });

    it("should refuse setup and register nothing when the host holds the command name with no skill of ours beside it", async () => {
      const repo = repoWithSkill(skillText("d"));
      const held: FakeCommandDefinition = { name: "essential:one", description: "Load and run essential:one: d", execute: async () => {} };
      const host = createFakeOpenCodeContext({ directory: makeDirectory("opencode-project-"), commands: [held] });

      await expect(startAdapter({ repo, host })).rejects.toThrow("command name collision: essential:one is already registered");
      expect(host.registered()).toEqual([]);
    });

    it("should treat a held command as ours when its skill is held from the same file, whatever its description", async () => {
      const repo = repoWithSkill(skillText("d"));
      const path = join(repo, "plugins/essential/skills/one/SKILL.md");
      const held: FakeSkill = { id: "essential:one", name: "essential:one", path, content: "x" };
      const host = createFakeOpenCodeContext({
        directory: makeDirectory("opencode-project-"),
        skills: [held],
        commands: [{ name: "essential:one", description: "stale", execute: async () => {} }],
      });
      await startAdapter({ repo, host });

      expect(applied(host).commands["essential:one"]?.description).toBe("Load and run essential:one: d");
    });

    it("should kill the plugin's registrations when another plugin adds the skill between the check and the transform", async () => {
      const repo = repoWithSkill(skillText("d"));
      const host = createFakeOpenCodeContext({ directory: makeDirectory("opencode-project-") });
      await host.context.skill.transform((editor: { add: (skill: FakeSkill) => void }) => editor.add({ id: "essential:one", name: "essential:one", path: "/racing/SKILL.md", content: "x" }));
      await startAdapter({ repo, host });

      expect(() => host.configureSkills()).toThrow("skill name collision: essential:one is already registered from /racing/SKILL.md");
      expect([host.registered(), host.configureMcp(), host.configureCommands()]).toEqual([[], {}, {}]);
      await expect(host.invoke("session", "prompt", { sessionID: "s", messageID: "m", prompt: { text: "x" } })).resolves.toBeUndefined();
    });
  });
});
