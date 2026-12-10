import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CASE_TIMEOUT_MS, ensured, fresh, OWN, PREFIX } from "./qmd-index-test-support.ts";

describe("cmd:qmd-index", { timeout: CASE_TIMEOUT_MS }, () => {
  describe("embedding", () => {
    it("should start one detached job that embeds each of our collections in turn and return before it ends", async () => {
      const sandbox = fresh();
      sandbox.seedForeign();

      const run = sandbox.run("ensure", { FAKE_EMBED_RELEASE: sandbox.release });

      expect(sandbox.embedsDone()).toHaveLength(0);
      expect(run.out.status).toBe("ready");
      expect(run.out.embedding).toEqual({ started: true, running: true, pending: expect.any(Number), index_pending: expect.any(Number) });
      expect(run.out.embedding.pending).toBeGreaterThan(0);
      expect(run.out.embedding.index_pending).toBeGreaterThan(run.out.embedding.pending);
      writeFileSync(sandbox.release, "");
      await sandbox.waitFor(() => sandbox.embedsDone().length === OWN.length);
      const embeds = sandbox.commands("embed");
      expect(embeds.map((c) => c.args[c.args.indexOf("-c") + 1]).sort()).toEqual([...OWN].sort());
      for (const call of embeds) {
        expect(call.args).toEqual(expect.arrayContaining(["--chunk-strategy", "auto", "--timeout", "30"]));
      }
    });

    it("should not start a second job while ours runs, and report it as running", async () => {
      const sandbox = fresh();
      sandbox.run("ensure", { FAKE_EMBED_RELEASE: sandbox.release });

      const again = sandbox.run("ensure", { FAKE_EMBED_RELEASE: sandbox.release });

      expect(again.out.embedding).toMatchObject({ started: false, running: true });
      writeFileSync(sandbox.release, "");
      await sandbox.waitFor(() => sandbox.embedsDone().length === OWN.length);
      expect(sandbox.commands("embed")).toHaveLength(OWN.length);
    });

    it("should report lexical while only another repository has vectors, and hybrid once ours are embedded", async () => {
      const sandbox = fresh();
      sandbox.seedForeign();
      sandbox.setQmdState((state) => {
        state.vec = ["other-repo-docs/note.md"];
      });

      const before = sandbox.run("ensure", { FAKE_EMBED_RELEASE: sandbox.release });
      expect(before.out.mode).toBe("lexical");

      writeFileSync(sandbox.release, "");
      await sandbox.waitFor(() => sandbox.embedsDone().length === OWN.length);
      const after = sandbox.run("status");

      expect(after.out.mode).toBe("hybrid");
      expect(after.out.embedding).toEqual({ pending: 0, index_pending: 0, running: false, started: false });
    });

    it("should start the background embed by hand only when our documents are pending", async () => {
      const sandbox = ensured();
      expect(sandbox.run("embed").out.embedding.started).toBe(false);

      writeFileSync(join(sandbox.stateRoot, "works/demo/new.md"), "# New\n");
      sandbox.qmdUpdate();
      const manual = sandbox.run("embed");

      expect(manual.code).toBe(0);
      expect(manual.out.embedding.started).toBe(true);
      // the fake ignores masks, so every collection rooted above the new file has one pending document
      const rooted = [`${PREFIX}-streams`, `${PREFIX}-history`, `${PREFIX}-memory`];
      await sandbox.waitFor(() => sandbox.embedsDone().length === OWN.length + rooted.length);
      const later = sandbox.commands("embed").slice(OWN.length).map((c) => c.args[c.args.indexOf("-c") + 1]);
      expect(later.sort()).toEqual([...rooted].sort());
    });

    it("should report no collections and start nothing on embed before any ensure", () => {
      const sandbox = fresh();

      const { out } = sandbox.run("embed");

      expect(out).toEqual({ status: "unavailable", mode: null, reason: expect.stringContaining(PREFIX), prefix: PREFIX });
      expect(existsSync(join(sandbox.trees, `${PREFIX}.embed.pid`))).toBe(false);
    });

    it.each([
      ["start every collection", 1, OWN],
      ["start nothing", 0, []],
    ])("should follow qmd status with a remote embed model and %s when its pending count is %i", async (_name, pending, started) => {
      const sandbox = ensured();
      writeFileSync(sandbox.configFile, "models:\n  embed: https://embeddings.example.test/v1#some-model\n");
      sandbox.interceptQmd("status", "", `echo "  Total:    1 files indexed"; [ ${pending} -gt 0 ] && echo "  Pending:  ${pending} need embedding"; exit 0`);
      const mark = sandbox.embedsDone().length;

      const { out } = sandbox.run("embed");

      expect(out.embedding.started).toBe(started.length > 0);
      if (started.length) await sandbox.waitFor(() => sandbox.embedsDone().length === mark + OWN.length);
      expect(sandbox.embedsDone().slice(mark).map((c) => c.args[1])).toEqual(started);
    });

    it("should count vectors of every model when qmd's config names none", () => {
      const sandbox = ensured();
      const { models: _models, ...config } = Bun.YAML.parse(readFileSync(sandbox.configFile, "utf8")) as Record<string, unknown>;
      writeFileSync(sandbox.configFile, Bun.YAML.stringify(config));

      const { out } = sandbox.run("status");

      expect(out.mode).toBe("hybrid");
      expect(out.embedding.pending).toBe(0);
    });
  });

  describe("status", () => {
    it("should report the same shape as ensure and change nothing", async () => {
      const sandbox = fresh();
      const before = sandbox.run("status");
      expect(before.out.status).toBe("unavailable");
      expect(before.out.reason).toMatch(/run qmd-index ensure/);

      const ensuredRun = sandbox.run("ensure");
      await sandbox.waitFor(() => sandbox.embedsDone().length === OWN.length);
      const mark = sandbox.calls().length;
      const stateBefore = readFileSync(sandbox.qmdState, "utf8");

      const status = sandbox.run("status");

      expect(status.code).toBe(0);
      expect(Object.keys(status.out).sort()).toEqual(Object.keys(ensuredRun.out).sort());
      expect(status.out).toMatchObject({ status: "ready", mode: "hybrid", sha: ensuredRun.out.sha });
      expect(readFileSync(sandbox.qmdState, "utf8")).toBe(stateBefore);
      const allowed = ["--help", "collection list", "status"];
      const added = sandbox.calls().slice(mark).map((c) => `${c.args[0]} ${c.args[0] === "collection" ? c.args[1] : ""}`.trim());
      expect(added.every((call) => allowed.includes(call))).toBe(true);
    });
  });

  describe("reading the index", () => {
    it("should report pending null and lexical when index.sqlite is missing", () => {
      const sandbox = ensured();
      rmSync(sandbox.env.INDEX_PATH as string);

      const { out } = sandbox.run("status");

      expect(out).toMatchObject({ status: "ready", mode: "lexical", embedding: { pending: null } });
    });

    it("should report pending null and lexical when index.sqlite has another schema", () => {
      const sandbox = ensured();
      sandbox.sql(["DROP TABLE documents", "CREATE TABLE documents (something TEXT)"]);

      const { out } = sandbox.run("status");

      expect(out).toMatchObject({ mode: "lexical", embedding: { pending: null } });
    });

    it("should count a document as embedded only when every expected chunk has a vector", () => {
      const sandbox = ensured();
      expect(sandbox.run("status").out.embedding.pending).toBe(0);

      sandbox.sql(["UPDATE content_vectors SET total_chunks = 2 WHERE hash LIKE '%docs/guide.md'"]);
      const partial = sandbox.run("status").out;

      // the fake ignores masks, so the docs and code collections both hold guide.md
      expect(partial).toMatchObject({ mode: "hybrid", embedding: { pending: 2 } });
    });

    it("should report pending null and lexical for a remote embed model, and still name every root", () => {
      const sandbox = ensured();
      writeFileSync(sandbox.configFile, "models:\n  embed: https://embeddings.example.test/v1#some-model\n");

      const { out } = sandbox.run("status");

      expect(out).toMatchObject({ status: "ready", mode: "lexical", embedding: { pending: null } });
      const roots = Object.fromEntries(out.collections.map((c: { name: string; root: string }) => [c.name, c.root]));
      expect(roots[`${PREFIX}-docs`]).toBe(join(sandbox.trees, PREFIX));
      expect(roots[`${PREFIX}-memory`]).toBe(sandbox.stateRoot);
      expect(Object.values(roots).every((root) => root)).toBe(true);
    });

    it("should ignore vectors made with another model", () => {
      const sandbox = ensured();

      sandbox.sql(["UPDATE content_vectors SET model = 'older-model'"]);
      const { out } = sandbox.run("status");

      expect(out.mode).toBe("lexical");
      expect(out.embedding.pending).toBeGreaterThan(0);
    });
  });
});
