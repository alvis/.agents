import { describe, expect, it, vi } from "vitest";

import { BrowserDriverError } from "../drive/browser";
import {
  _probe_home_logo_behavior,
  _probe_modal_backdrop,
  auditPage,
} from "./page";
import { CrawlQueue } from "./queue";

import type { Mock } from "vitest";
import type { BrowserDriver } from "../drive/browser";
import type { AuditServer, injectAndRun } from "../drive/inject";
import type { ViewportSpec } from "./page";

const PAGE_URL = "http://127.0.0.1:3200/";
const SUCCESS = { stdout: "", stderr: "", exitCode: 0 };
const REPORT = { categories: { text: { issues: [] } } };
const VIEWPORT: ViewportSpec = {
  label: "Mobile 390x844",
  kind: "mobile",
  width: 390,
  height: 844,
};

const auditServer = {
  host: "127.0.0.1",
  port: 0,
  scripts_dir: "",
} satisfies Partial<AuditServer> as Partial<AuditServer> as AuditServer;

/** builds a driver and an audit runner that record every action in one ordered list */
function createSession(
  options: { evaluated?: string; failScrollWait?: boolean } = {},
): {
  audit_runner: Mock<typeof injectAndRun>;
  calls: unknown[][];
  driver: BrowserDriver;
  queue: CrawlQueue;
} {
  const { evaluated = "false", failScrollWait = false } = options;
  const calls: unknown[][] = [];
  const record = (...call: unknown[]) => {
    calls.push(call);
    return SUCCESS;
  };
  const driver = {
    resize: (width, height) => record("resize", width, height),
    navigate: (url) => record("navigate", url),
    wait_for_fn: (expression, wait) => {
      record("wait_for_fn", expression, wait?.timeout_ms);
      if (failScrollWait && expression.includes("scrollY"))
        throw new BrowserDriverError("scroll did not return to top");
      return SUCCESS;
    },
    snapshot: () => {
      record("snapshot");
      return { refs: { e4: { name: "Open navigation menu", role: "button" } } };
    },
    get_url: () => {
      record("get_url");
      return PAGE_URL;
    },
    click: (uid) => record("click", uid),
    hover: (target) => record("hover", target),
    evaluate: (expression) => ({
      ...record("evaluate", expression),
      stdout: `[{"result":{"result":"${evaluated}"},"success":true}]`,
    }),
    press: (key) => record("press", key),
    reload: () => record("reload"),
  } satisfies Partial<BrowserDriver>;
  const audit_runner = vi.fn<typeof injectAndRun>(async () => {
    record("audit");
    return REPORT;
  });

  return {
    audit_runner,
    calls,
    driver: driver as Partial<BrowserDriver> as BrowserDriver,
    queue: new CrawlQueue({ origin: "http://127.0.0.1:3200" }),
  };
}

describe("page audit stateful probes", () => {
  it("should report missing modal backdrop blur", () => {
    const { driver } = createSession();

    expect(
      _probe_modal_backdrop(driver, { selector_hint: "modal@e4" }),
    ).toEqual([expect.objectContaining({ ruleId: "DES-MODA-04" })]);
  });

  it("should accept a visible blurred modal backdrop", () => {
    const { driver } = createSession({ evaluated: "true" });

    expect(
      _probe_modal_backdrop(driver, { selector_hint: "modal@e4" }),
    ).toEqual([]);
  });

  it("should report a home logo that fails to return to the top", () => {
    const { driver } = createSession({
      evaluated: "true",
      failScrollWait: true,
    });

    expect(
      _probe_home_logo_behavior(driver, {
        current_url: PAGE_URL,
        selector_hint: "header-home-link",
      }),
    ).toEqual([expect.objectContaining({ ruleId: "DES-NAVI-04" })]);
  });

  it("should clear hover between a click and its follow-up audit", async () => {
    const { audit_runner, calls, driver, queue } = createSession();

    await auditPage(driver, auditServer, queue, PAGE_URL, [VIEWPORT], {
      all_pages: false,
      same_origin_host: "127.0.0.1:3200",
      audit_runner,
    });

    const audits = calls.flatMap(([action], at) =>
      action === "audit" ? [at] : [],
    );

    expect(audits).toHaveLength(2);
    expect(
      calls
        .slice(...audits)
        .filter(([action]) => action === "click" || action === "hover"),
    ).toEqual([
      ["click", 4],
      ["hover", "body"],
    ]);
  });

  it("should skip hover and preserve quick-scope structural results", async () => {
    const { audit_runner, calls, driver, queue } = createSession({
      evaluated: String.raw`{\"color\":\"red\"}`,
    });

    const result = await auditPage(
      driver,
      auditServer,
      queue,
      PAGE_URL,
      [VIEWPORT],
      { scope: "quick", audit_runner },
    );

    expect(result).toMatchObject({
      url: PAGE_URL,
      viewport_reports: { "Mobile 390x844": REPORT },
      anchor_urls: [],
      bonus_urls: [],
      hover_findings: [],
      modal_findings: [],
    });
    expect(audit_runner).toHaveBeenCalledTimes(2);
    expect(calls.filter(([action]) => action === "hover")).toEqual([
      ["hover", "body"],
    ]);
  });

  it("should fail immediately when baseline injection is rejected", async () => {
    const { audit_runner, calls, driver, queue } = createSession();
    audit_runner.mockRejectedValue(
      new BrowserDriverError("baseline injection failed"),
    );

    await expect(
      auditPage(driver, auditServer, queue, PAGE_URL, [VIEWPORT], {
        audit_runner,
      }),
    ).rejects.toThrow("baseline injection failed");

    expect(audit_runner).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      ["resize", 390, 844],
      ["navigate", PAGE_URL],
      ["wait_for_fn", expect.any(String), expect.any(Number)],
    ]);
  });

  it("should fail immediately when follow-up injection is rejected", async () => {
    const { audit_runner, calls, driver, queue } = createSession();
    audit_runner.mockResolvedValueOnce(REPORT).mockImplementationOnce(() => {
      calls.push(["rejected audit"]);
      return Promise.reject(
        new BrowserDriverError("follow-up injection failed"),
      );
    });

    await expect(
      auditPage(driver, auditServer, queue, PAGE_URL, [VIEWPORT], {
        scope: "quick",
        audit_runner,
      }),
    ).rejects.toThrow("follow-up injection failed");

    expect(audit_runner).toHaveBeenCalledTimes(2);
    expect(calls.at(-1)).toEqual(["rejected audit"]);
  });
});
