import { chmodSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createFixtureRepo, makeDirectory, writeText } from "./fixture-repo.ts";
import { createPluginFileReader, isDirectoryLink } from "./plugin-files.js";

describe("fn:createPluginFileReader", () => {
  it("should read a file under plugins with its real path and text", async () => {
    const repo = createFixtureRepo();
    const path = writeText(repo, "plugins/essential/notes.md", "hello\n");

    await expect(createPluginFileReader(repo).read("essential/notes.md")).resolves.toEqual({ path, text: "hello\n" });
  });

  it("should refuse to read an absent file but report it absent to readIfPresent", async () => {
    const reader = createPluginFileReader(createFixtureRepo());

    await expect(reader.read("essential/absent.txt")).rejects.toThrow("missing plugin file essential/absent.txt");
    await expect(reader.readIfPresent("essential/absent.txt")).resolves.toBeUndefined();
  });

  it.each(["/etc/passwd", "../scripts/opencode_contract.json", "essential/../../scripts/opencode_contract.json", "essential/..\\..\\x", ""])("should refuse the unsafe path %j before touching the disk", async (path) => {
    const reader = createPluginFileReader(createFixtureRepo());

    await expect(reader.read(path)).rejects.toThrow(`unsafe plugin path ${path}`);
  });

  it("should read a file whose name merely begins with two dots", async () => {
    const repo = createFixtureRepo();
    writeText(repo, "plugins/essential/..hidden", "x");

    await expect(createPluginFileReader(repo).read("essential/..hidden")).resolves.toMatchObject({ text: "x" });
  });

  it("should follow a link that stays inside plugins and report the target's real path", async () => {
    const repo = createFixtureRepo({ essential: [], a: ["essential"] });
    const target = writeText(repo, "plugins/essential/shared.json", "{}");
    symlinkSync("../essential/shared.json", join(repo, "plugins/a/shared.json"));

    await expect(createPluginFileReader(repo).read("a/shared.json")).resolves.toEqual({ path: target, text: "{}" });
  });

  it("should accept plugins that is itself a link to a folder inside the checkout", async () => {
    const repo = makeDirectory("opencode-linked-plugins-");
    writeText(repo, "store/essential/notes.md", "kept");
    symlinkSync(join(repo, "store"), join(repo, "plugins"));

    await expect(createPluginFileReader(repo).read("essential/notes.md")).resolves.toMatchObject({ text: "kept" });
  });

  it.each([
    { case: "a file link", name: "file-link", kind: "file" },
    { case: "a directory link", name: "dir-link/inner.json", kind: "directory" },
  ])("should refuse $case whose target lies outside plugins", async ({ name, kind }) => {
    const repo = createFixtureRepo();
    const outside = makeDirectory("opencode-outside-");
    writeText(outside, "inner.json", "{}");
    symlinkSync(kind === "file" ? join(outside, "inner.json") : outside, join(repo, "plugins/essential", name.split("/")[0]!));

    await expect(createPluginFileReader(repo).read(`essential/${name}`)).rejects.toThrow(`plugin path escapes plugins essential/${name}`);
  });

  it.each(["read", "readIfPresent"] as const)("should refuse a dangling link on %s instead of calling it absent", async (method) => {
    const repo = createFixtureRepo();
    symlinkSync(join(makeDirectory("opencode-outside-"), "nowhere"), join(repo, "plugins/essential/dangling"));

    await expect(createPluginFileReader(repo)[method]("essential/dangling")).rejects.toThrow("unreadable plugin path essential/dangling");
  });

  it("should refuse a path that exists but cannot be read as a file", async () => {
    const repo = createFixtureRepo();
    mkdirSync(join(repo, "plugins/essential/folder"));

    await expect(createPluginFileReader(repo).read("essential/folder")).rejects.toThrow("unreadable plugin path essential/folder");
  });

  it("should refuse a file the user may not read", async () => {
    const repo = createFixtureRepo();
    const path = writeText(repo, "plugins/essential/locked", "x");
    chmodSync(path, 0o000);

    await expect(createPluginFileReader(repo).read("essential/locked")).rejects.toThrow("unreadable plugin path essential/locked");
  });
});

describe("fn:isDirectoryLink", () => {
  it("should report a link to a directory and not a link to a file or a dangling link", async () => {
    const root = makeDirectory("opencode-links-");
    writeText(root, "file.txt", "x");
    mkdirSync(join(root, "folder"));
    symlinkSync(join(root, "folder"), join(root, "to-folder"));
    symlinkSync(join(root, "file.txt"), join(root, "to-file"));
    symlinkSync(join(root, "nowhere"), join(root, "dangling"));

    await expect(Promise.all(["to-folder", "to-file", "dangling"].map((name) => isDirectoryLink(join(root, name))))).resolves.toEqual([true, false, false]);
  });
});
