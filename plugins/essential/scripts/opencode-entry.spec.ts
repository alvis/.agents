import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  describeCopiedOpenCodeInstalls,
  findCopiedOpenCodeInstalls,
  openCodeConfigDirectory,
  openCodePluginEntry,
  unknownCheckout,
} from "./opencode-entry.ts";

function temporaryDirectory(): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), "opencode-entry-")));
  onTestFinished(() => {
    rmSync(path, { force: true, recursive: true });
  });
  return path;
}

function write(root: string, relativePath: string, content = "{}"): string {
  const path = join(root, relativePath);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
  return path;
}

/** a copy installer manifest naming what it copied */
function copyManifest(managedPaths: unknown, manager = "alvis-opencode"): string {
  return JSON.stringify({ manager, managed_paths: managedPaths });
}

/** an empty state home for the installer's receipts, and the folder the installer keeps for a config root */
function stateFolder(manager: string, key: string, stateHome: string): string {
  const path = join(stateHome, manager, createHash("sha256").update(key, "utf8").digest("hex"));
  mkdirSync(path, { recursive: true });
  return path;
}

function unlistedFolders(root: string): string[] {
  return ["skills", "commands"].map((name) => join(root, name));
}

describe("fn:openCodeConfigDirectory", () => {
  it("should use XDG_CONFIG_HOME when it is set", () => {
    vi.stubEnv("XDG_CONFIG_HOME", "/xdg/config");

    expect(openCodeConfigDirectory()).toBe("/xdg/config/opencode");
  });

  it.each(["", undefined])("should fall back to the home config folder when XDG_CONFIG_HOME is %j", (value) => {
    vi.stubEnv("HOME", "/home/someone");
    vi.stubEnv("XDG_CONFIG_HOME", value);

    expect(openCodeConfigDirectory()).toBe("/home/someone/.config/opencode");
  });

  it("should fall back to the operating system's home folder when HOME is unset", () => {
    vi.stubEnv("HOME", undefined);
    vi.stubEnv("XDG_CONFIG_HOME", undefined);

    expect(openCodeConfigDirectory()).toBe(resolve(homedir(), ".config", "opencode"));
  });

  it("should expand a leading tilde against HOME", () => {
    vi.stubEnv("HOME", "/home/someone");
    vi.stubEnv("XDG_CONFIG_HOME", "~/cfg");

    expect(openCodeConfigDirectory()).toBe("/home/someone/cfg/opencode");
  });

  it("should leave a tilde that is not the first character alone", () => {
    vi.stubEnv("XDG_CONFIG_HOME", "/cfg/~x");

    expect(openCodeConfigDirectory()).toBe("/cfg/~x/opencode");
  });
});

describe("fn:findCopiedOpenCodeInstalls", () => {
  it("should find nothing in a root that holds no copy, even one with an alvis folder", () => {
    const root = temporaryDirectory();
    mkdirSync(join(root, "alvis"));

    expect(findCopiedOpenCodeInstalls([root])).toEqual([]);
  });

  it("should find nothing in a root that does not exist", () => {
    expect(findCopiedOpenCodeInstalls([join(temporaryDirectory(), "missing")])).toEqual([]);
  });

  it("should list the adapter file alone and name the folders to check when no manifest says what was copied", () => {
    const root = temporaryDirectory();
    const adapter = write(root, "plugins/alvis-marketplace.js");

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [adapter], unlisted: unlistedFolders(root) }]);
  });

  it.each([
    { case: "another tool's manager", manifest: copyManifest(["skills/a/SKILL.md"], "someone-else") },
    { case: "no manager", manifest: JSON.stringify({ managed_paths: ["skills/a/SKILL.md"] }) },
    { case: "a syntax error", manifest: "{ not json" },
    { case: "a null value", manifest: "null" },
    { case: "a list", manifest: "[]" },
  ])("should list only the manifest marker when the manifest has $case", ({ manifest }) => {
    const root = temporaryDirectory();
    const path = write(root, "alvis/manifest.json", manifest);

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [path], unlisted: unlistedFolders(root) }]);
  });

  it("should list a manifest that is not a regular file as a marker only", () => {
    const root = temporaryDirectory();
    const real = write(temporaryDirectory(), "manifest.json", copyManifest(["skills/a/SKILL.md"]));
    mkdirSync(join(root, "alvis"));
    symlinkSync(real, join(root, "alvis/manifest.json"));

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [join(root, "alvis/manifest.json")], unlisted: unlistedFolders(root) }]);
  });

  it("should list a manifest nobody can read as a marker and name the folders to check", () => {
    const root = temporaryDirectory();
    const path = write(root, "alvis/manifest.json", copyManifest(["skills/a/SKILL.md"]));
    chmodSync(path, 0o000);
    onTestFinished(() => {
      chmodSync(path, 0o644);
    });

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [path], unlisted: unlistedFolders(root) }]);
  });

  it("should list everything a full manifest names, the alvis folder and the installer's state folders, and nothing to check", () => {
    const root = temporaryDirectory();
    const stateHome = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", stateHome);
    const manifest = write(root, "alvis/manifest.json", copyManifest([
      "skills/alpha/SKILL.md",
      "skills/alpha/references/notes.md",
      "commands/run.md",
      "agents/critic.md",
      "alvis/state.json",
      "agents/gone.md",
    ]));
    const alpha = write(root, "skills/alpha/SKILL.md");
    const command = write(root, "commands/run.md");
    const agent = write(root, "agents/critic.md");
    const adapter = write(root, "plugins/alvis-marketplace.js");
    const current = stateFolder("alvis-opencode", root, stateHome);
    const earlier = stateFolder("alvis-opencode-v1", root, stateHome);

    expect(findCopiedOpenCodeInstalls([root])).toEqual([
      { root, paths: [adapter, manifest, join(root, "alvis"), join(root, "agents/critic.md"), join(root, "commands/run.md"), join(root, "skills/alpha"), current, earlier], unlisted: [] },
    ]);
    expect([alpha, command, agent].every((path) => path.startsWith(root))).toBe(true);
  });

  it("should accept the earlier installer's manager", () => {
    const root = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", temporaryDirectory());
    const manifest = write(root, "alvis/manifest.json", copyManifest([], "alvis-opencode-v1"));

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [manifest, join(root, "alvis")], unlisted: [] }]);
  });

  it("should treat managed paths that are not a list as naming nothing", () => {
    const root = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", temporaryDirectory());
    const manifest = write(root, "alvis/manifest.json", copyManifest("skills/a"));

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [manifest, join(root, "alvis")], unlisted: [] }]);
  });

  it("should never list a path outside the root, however hostile the manifest's managed paths are", () => {
    const root = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", temporaryDirectory());
    const outside = write(temporaryDirectory(), "secret.txt");
    write(root, "skills/kept/SKILL.md");
    write(root, "agents/x");
    write(root, "docs/guide.md");
    const manifest = write(root, "alvis/manifest.json", copyManifest([
      outside,
      "/etc/passwd",
      "../outside",
      "skills/../../outside",
      "agents/../../outside",
      "back\\slash",
      "nul\0byte",
      "",
      ".",
      "skills",
      "agents",
      7,
      null,
      { path: "skills/kept/SKILL.md" },
      "./skills//kept/SKILL.md",
      "skills/kept/SKILL.md",
      "docs/guide.md",
    ]));

    const [found] = findCopiedOpenCodeInstalls([root]);

    expect(found).toEqual({ root, paths: [manifest, join(root, "alvis"), join(root, "docs/guide.md"), join(root, "skills/kept")], unlisted: [] });
  });

  it("should list only managed paths that exist", () => {
    const root = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", temporaryDirectory());
    const manifest = write(root, "alvis/manifest.json", copyManifest(["skills/absent/SKILL.md", "commands/absent.md"]));

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [manifest, join(root, "alvis")], unlisted: [] }]);
  });

  it("should count a root it cannot inspect as holding a copy, so an unreadable root is never reported clean", () => {
    const root = temporaryDirectory();
    const adapter = write(root, "plugins/alvis-marketplace.js");
    const manifest = write(root, "alvis/manifest.json", "{}");
    chmodSync(root, 0o000);
    onTestFinished(() => {
      chmodSync(root, 0o755);
    });

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [adapter, manifest], unlisted: unlistedFolders(root) }]);
  });

  it.each([
    { case: "its parent is a file", prepare: (root: string) => writeFileSync(join(root, "plugins"), "") },
    { case: "the root itself is a file", prepare: (root: string) => { rmSync(root, { recursive: true }); writeFileSync(root, ""); } },
  ])("should find nothing when $case, because nothing is there rather than unreadable", ({ prepare }) => {
    const root = temporaryDirectory();
    prepare(root);

    expect(findCopiedOpenCodeInstalls([root])).toEqual([]);
  });

  it("should find a project's copy through the project's own state folder", () => {
    const project = temporaryDirectory();
    const stateHome = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", stateHome);
    const root = join(project, ".opencode");
    const manifest = write(root, "alvis/manifest.json", copyManifest([]));
    const state = stateFolder("alvis-opencode", root, stateHome);

    expect(findCopiedOpenCodeInstalls([root])).toEqual([{ root, paths: [manifest, join(root, "alvis"), state], unlisted: [] }]);
  });

  it("should find the state folder of a config root reached through a link, which the installer hashed resolved", () => {
    const real = temporaryDirectory();
    const stateHome = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", stateHome);
    const link = join(temporaryDirectory(), "config-link");
    symlinkSync(real, link);
    const manifest = write(real, "alvis/manifest.json", copyManifest([]));
    const state = stateFolder("alvis-opencode", real, stateHome);

    expect(findCopiedOpenCodeInstalls([link])).toEqual([{ root: link, paths: [join(link, "alvis/manifest.json"), join(link, "alvis"), state], unlisted: [] }]);
    expect(manifest.startsWith(real)).toBe(true);
  });

  it("should find the state folder of a project reached through a linked project folder", () => {
    const project = temporaryDirectory();
    const stateHome = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", stateHome);
    const link = join(temporaryDirectory(), "project-link");
    symlinkSync(project, link);
    write(project, ".opencode/alvis/manifest.json", copyManifest([]));
    const state = stateFolder("alvis-opencode", join(project, ".opencode"), stateHome);

    expect(findCopiedOpenCodeInstalls([join(link, ".opencode")])[0]?.paths).toEqual([join(link, ".opencode/alvis/manifest.json"), join(link, ".opencode/alvis"), state]);
  });

  it("should find the state folder of a root whose folder does not exist yet by resolving its existing ancestors", () => {
    const parent = temporaryDirectory();
    const stateHome = temporaryDirectory();
    vi.stubEnv("XDG_STATE_HOME", stateHome);
    const link = join(temporaryDirectory(), "parent-link");
    symlinkSync(parent, link);
    const root = join(link, "nested/config");
    write(parent, "nested/config/alvis/manifest.json", copyManifest([]));
    const state = stateFolder("alvis-opencode", join(parent, "nested/config"), stateHome);

    expect(findCopiedOpenCodeInstalls([root])[0]?.paths).toContain(state);
  });

  it("should read the state home from HOME when XDG_STATE_HOME is unset and expand a leading tilde in it", () => {
    const home = temporaryDirectory();
    vi.stubEnv("HOME", home);
    vi.stubEnv("XDG_STATE_HOME", undefined);
    const root = temporaryDirectory();
    write(root, "alvis/manifest.json", copyManifest([]));
    const defaultState = stateFolder("alvis-opencode", root, join(home, ".local/state"));
    vi.stubEnv("XDG_STATE_HOME", "~/custom");
    const tildeState = stateFolder("alvis-opencode-v1", root, join(home, "custom"));

    expect(findCopiedOpenCodeInstalls([root])[0]?.paths).toEqual([join(root, "alvis/manifest.json"), join(root, "alvis"), tildeState]);
    vi.stubEnv("XDG_STATE_HOME", undefined);
    expect(findCopiedOpenCodeInstalls([root])[0]?.paths).toEqual([join(root, "alvis/manifest.json"), join(root, "alvis"), defaultState]);
  });

  it("should report each root once, in the order given, resolving relative roots", () => {
    const first = temporaryDirectory();
    const second = temporaryDirectory();
    write(first, "plugins/alvis-marketplace.js");
    write(second, "plugins/alvis-marketplace.js");

    expect(findCopiedOpenCodeInstalls([second, first, second, `${first}/../${first.split("/").pop()!}`]).map(({ root }) => root)).toEqual([second, first]);
    expect(resolve(first)).toBe(first);
  });
});

describe("fn:describeCopiedOpenCodeInstalls", () => {
  it("should return nothing for no finding", () => {
    expect(describeCopiedOpenCodeInstalls([])).toBe("");
  });

  it("should name one path per line and add the folders to check for a copy with no manifest", () => {
    const root = "/config";

    expect(describeCopiedOpenCodeInstalls([
      { root, paths: ["/config/plugins/alvis-marketplace.js"], unlisted: ["/config/skills", "/config/commands"] },
      { root: "/project", paths: ["/project/alvis", "/project/skills/a"], unlisted: [] },
    ])).toBe([
      "  /config/plugins/alvis-marketplace.js",
      "  no manifest lists what was copied, so also check /config/skills, /config/commands for copies of its skills and commands",
      "  /project/alvis",
      "  /project/skills/a",
    ].join("\n"));
  });
});

describe("fn:openCodePluginEntry", () => {
  it("should render the package folder alone when no plugin is selected", () => {
    expect(openCodePluginEntry("/checkout")).toBe('{"package":"/checkout/scripts/opencode"}');
  });

  it("should add the options only when plugins are selected", () => {
    expect(JSON.parse(openCodePluginEntry("/checkout", ["web", "react"]))).toEqual({ package: "/checkout/scripts/opencode", options: { plugins: ["web", "react"] } });
    expect(openCodePluginEntry("/checkout", [])).toBe(openCodePluginEntry("/checkout"));
  });

  it("should accept the stand-in for a checkout the caller does not know", () => {
    expect(openCodePluginEntry(unknownCheckout)).toBe('{"package":"<marketplace-checkout>/scripts/opencode"}');
  });
});
