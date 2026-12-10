import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CASE_TIMEOUT_MS, ensured, fresh, PREFIX } from "./qmd-index-test-support.ts";

import type { Sandbox } from "./qmd-index-test-support.ts";

/** the collection adds and removes logged after the given call count */
function editsSince(sandbox: Sandbox, mark: number): unknown[] {
  return sandbox.calls().slice(mark).filter((c) => c.args[0] === "collection" && ["add", "remove"].includes(c.args[1]));
}

describe("cmd:qmd-index", { timeout: CASE_TIMEOUT_MS }, () => {
  describe("when qmd's config cannot be read", () => {
    it.each([
      ["cannot be parsed", "collections: [unclosed\n  : :\n", /cannot parse qmd config/],
      ["is empty", "", /no path for/],
      ["lists collections as an array", "collections: []\n", /unexpected shape in/],
      ["has an empty entry for one of ours", `collections:\n  ${PREFIX}-docs:\n`, /no path for/],
      ["gives a path that is not a string", `collections:\n  ${PREFIX}-docs:\n    path: 5\n`, /unexpected shape for/],
    ])("should report unavailable and remove nothing when qmd's config %s", (_name, text, reason) => {
      const sandbox = ensured();
      const mark = sandbox.calls().length;
      writeFileSync(sandbox.configFile, text);

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(reason);
      expect(editsSince(sandbox, mark)).toHaveLength(0);
      expect(Object.keys(sandbox.qmdState_().collections)).toContain(`${PREFIX}-docs`);
    });

    it("should report unavailable when qmd's config path cannot be read as a file", () => {
      const sandbox = ensured();
      rmSync(sandbox.configFile);
      mkdirSync(sandbox.configFile);

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/cannot read qmd config/);
    });
  });

  describe("when qmd output cannot be read", () => {
    it("should report unavailable when a listed collection has no pattern or file count", () => {
      const sandbox = fresh();
      sandbox.interceptQmd("collection", "list", `echo "${PREFIX}-docs (qmd://${PREFIX}-docs/)"; exit 0`);

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/definition of/);
      expect(sandbox.edits()).toHaveLength(0);
    });

    it("should report unavailable when qmd status has no document total", () => {
      const sandbox = ensured();
      sandbox.interceptQmd("status", "", "echo Documents; exit 0");

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/qmd status/);
    });

    it("should report unavailable and remove nothing when collection list is unreadable", () => {
      const sandbox = ensured();
      const mark = sandbox.calls().length;

      const run = sandbox.run("ensure", { FAKE_QMD_GARBAGE_LIST: "1" });

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/collection list/);
      expect(editsSince(sandbox, mark)).toHaveLength(0);
      expect(sandbox.calls().slice(mark).filter((c) => c.args[0] === "update")).toHaveLength(0);
    });
  });

  describe("when a qmd call fails", () => {
    it("should report qmd's message from stderr", () => {
      const sandbox = ensured();

      const run = sandbox.run("ensure", { FAKE_QMD_FAIL: "status" });

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/boom/);
    });

    it("should report qmd's output when the failing call prints only to stdout", () => {
      const sandbox = ensured();
      sandbox.interceptQmd("status", "", "echo oops; exit 1");

      const run = sandbox.run("ensure");

      expect(run.out.status).toBe("unavailable");
      expect(run.out.reason).toMatch(/oops/);
    });

    it("should report an empty detail when the failing call prints nothing", () => {
      const sandbox = fresh();
      sandbox.interceptQmd("collection", "list", "exit 1");

      const { out } = sandbox.run("ensure");

      expect(out).toEqual({ status: "unavailable", mode: null, reason: expect.stringMatching(/^qmd collection list failed: $/) });
    });

    it("should report unavailable when qmd is installed but cannot start", () => {
      const sandbox = fresh();
      writeFileSync(join(sandbox.pkg, "bin/qmd"), "#!/etc/hosts\n", { mode: 0o755 });

      const { code, out } = sandbox.run("ensure");

      expect(code).toBe(0);
      expect(out.status).toBe("unavailable");
      expect(out.reason).toMatch(/^qmd --help failed: .*EACCES/);
    });

    it("should report unavailable for every command when qmd hangs past the probe timeout", () => {
      const sandbox = fresh();
      sandbox.interceptQmd("--help", "", "exec sleep 5");

      for (const command of ["ensure", "embed", "status"]) {
        const { code, out } = sandbox.run(command, { QMD_PROBE_TIMEOUT_MS: "100" });

        expect(code).toBe(0);
        expect(out).toEqual({ status: "unavailable", mode: null, reason: expect.stringMatching(/^qmd --help failed: timed out/) });
      }
      expect(sandbox.commands("collection")).toHaveLength(0);
    });

    it("should keep the default probe timeout when the override is below its minimum", () => {
      const sandbox = ensured();
      sandbox.interceptQmd("--help", "", "sleep 0.3");

      const { out } = sandbox.run("ensure", { QMD_PROBE_TIMEOUT_MS: "-5" });

      expect(out.status).toBe("ready");
    });
  });

  describe("when a dependency is missing", () => {
    it("should report unavailable and exit 0 when qmd is not installed", () => {
      const sandbox = fresh();
      rmSync(join(sandbox.bin, "qmd"));

      for (const command of ["ensure", "embed", "status"]) {
        const { code, out } = sandbox.run(command);
        expect(code).toBe(0);
        expect(out.status).toBe("unavailable");
        expect(out.reason).toMatch(/not installed/);
      }
    });

    it("should report unavailable without changing anything when the models are missing", () => {
      const sandbox = fresh();
      rmSync(join(sandbox.cache, "qmd/models"), { recursive: true });

      const { code, out } = sandbox.run("ensure");

      expect(code).toBe(0);
      expect(out.status).toBe("unavailable");
      expect(out.reason).toMatch(/model/);
      expect(sandbox.commands("collection")).toHaveLength(0);
      expect(existsSync(join(sandbox.trees, PREFIX))).toBe(false);
    });

    it("should report unavailable from the launcher, without starting the script, when bun is not installed", () => {
      const sandbox = fresh();

      const { code, out } = sandbox.run("ensure", { PATH: `${sandbox.bin}:/usr/bin:/bin` });

      expect(code).toBe(0);
      expect(out).toEqual({ status: "unavailable", mode: null, reason: expect.stringContaining("bun") });
      expect(sandbox.calls()).toHaveLength(0);
    });
  });

  describe("usage", () => {
    it("should print usage when no subcommand is given", () => {
      const sandbox = fresh();

      const { code, stderr } = sandbox.run("");

      expect(code).toBe(2);
      expect(stderr).toMatch(/usage: qmd-index/);
    });

    it("should reject an unknown subcommand, including an inherited property name, with usage", () => {
      const sandbox = fresh();

      for (const command of ["bogus", "constructor"]) {
        const { code, stderr } = sandbox.run(command);
        expect(code).toBe(2);
        expect(stderr).toMatch(/usage: qmd-index/);
      }
    });
  });
});
