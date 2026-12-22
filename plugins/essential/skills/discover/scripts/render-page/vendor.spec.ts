import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { temporaryDirectory } from "../test-support.ts";
import { RenderError } from "./error.ts";
import {
  acceptMermaidRuntime,
  getVendorBytes,
  getVendorRuntime,
  MERMAID_CACHE,
  patchFffd,
} from "./vendor.ts";

/** a body that satisfies every Mermaid validator, so a test can break one at a time. */
function bundle(extra = ""): string {
  const filler = "x".repeat(1_000_100);
  return `${filler}flowchart-v2 ${extra} ;globalThis["mermaid"] = {};`;
}

describe("fn:patchFffd", () => {
  it("should escape a raw replacement character", () => {
    const raw = String.fromCharCode(0xfffd);

    expect(patchFffd(`before${raw}after`)).toEqual("before\\uFFFDafter");
  });
});

describe("fn:acceptMermaidRuntime", () => {
  it("should accept a whole bundle", () => {
    expect(() => acceptMermaidRuntime(bundle())).not.toThrow();
  });

  it("should refuse a body below the size floor", () => {
    expect(() => acceptMermaidRuntime('flowchart-v2 globalThis["mermaid"] =')).toThrow(
      /far below the 1000000 byte floor/,
    );
  });

  it("should refuse a body that is not the expected bundle", () => {
    const wrong = `${"x".repeat(1_000_100)}globalThis["mermaid"] = {};`;

    expect(() => acceptMermaidRuntime(wrong)).toThrow(/does not contain 'flowchart-v2'/);
  });

  it("should refuse a body that never publishes the global", () => {
    const truncated = `${"x".repeat(1_000_100)}flowchart-v2`;

    expect(() => acceptMermaidRuntime(truncated)).toThrow(/does not end by publishing the global/);
  });

  // the one that matters offline: a lazy-loading build renders those diagram
  // types empty, silently, on a machine with no network
  it("should refuse a body that would load grammars over the network", () => {
    expect(() => acceptMermaidRuntime(bundle("import('./flowchart.js')"))).toThrow(
      /contains a dynamic import\(\)/,
    );
  });
});

describe("fn:getVendorRuntime", () => {
  it("should return the cached copy without reaching the network", async () => {
    const cache = join(await temporaryDirectory(), "runtime.cache.js");
    await writeFile(cache, "cached body", "utf8");

    expect(
      await getVendorRuntime("Test", "https://invalid.test/none.js", cache),
    ).toEqual("cached body");
  });

  // a corrupt cache is fatal rather than silently re-downloaded, so the
  // refusal has to name the file whose deletion is the whole remedy
  it("should name the cache file when the cached copy is refused", async () => {
    const cache = join(await temporaryDirectory(), "runtime.cache.js");
    await writeFile(cache, "too short to be a bundle", "utf8");

    await expect(
      getVendorRuntime(
        "Mermaid",
        "https://invalid.test/none.js",
        cache,
        acceptMermaidRuntime,
      ),
    ).rejects.toStrictEqual(
      new RenderError(
        `the cached Mermaid runtime (24 bytes) is far below the 1000000 byte floor, so it is not the bundle; delete ${MERMAID_CACHE} so the next run downloads a fresh copy`,
      ),
    );
  });

  it("should download only when nothing is cached", async () => {
    const cache = join(await temporaryDirectory(), "nested", "runtime.cache.js");
    const url = "data:text/javascript,downloaded%20body";

    expect(await getVendorRuntime("Test", url, cache)).toEqual("downloaded body");
    expect(await readFile(cache, "utf8")).toEqual("downloaded body");
  });

  it("should name both the missing cache and the failed download", async () => {
    const cache = join(await temporaryDirectory(), "absent.cache.js");

    await expect(
      getVendorRuntime("Test", "https://invalid.test/none.js", cache),
    ).rejects.toThrow(
      /no cached Test at .*absent\.cache\.js, and it could not be downloaded from https:\/\/invalid\.test\/none\.js/,
    );
  });
});

describe("fn:getVendorBytes", () => {
  it("should return the cached bytes without reaching the network", async () => {
    const cache = join(await temporaryDirectory(), "font.woff2");
    await writeFile(cache, new Uint8Array([0, 255, 128]));

    expect(
      await getVendorBytes("Test", "https://invalid.test/none.woff2", cache),
    ).toEqual(new Uint8Array([0, 255, 128]));
  });

  it("should keep a download byte for byte, with no text patching", async () => {
    // a font decoded as text would turn every invalid sequence into U+FFFD
    const cache = join(await temporaryDirectory(), "nested", "font.woff2");
    const url = "data:font/woff2;base64,AP+A";

    expect(await getVendorBytes("Test", url, cache)).toEqual(new Uint8Array([0, 255, 128]));
    expect(new Uint8Array(await readFile(cache))).toEqual(new Uint8Array([0, 255, 128]));
  });

  it("should validate whichever copy it returns, naming where it came from", async () => {
    const cache = join(await temporaryDirectory(), "font.woff2");
    await writeFile(cache, new Uint8Array([1]));
    const origins: (string | undefined)[] = [];
    await getVendorBytes("Test", "https://invalid.test/none.woff2", cache, (_, origin) => {
      origins.push(origin);
    });

    expect(origins).toEqual(["cached"]);
  });

  it("should name both the missing cache and the failed download", async () => {
    const cache = join(await temporaryDirectory(), "absent.woff2");

    await expect(
      getVendorBytes("Test", "https://invalid.test/none.woff2", cache),
    ).rejects.toThrow(/no cached Test at .*absent\.woff2, and it could not be downloaded/);
  });

  it("should name the status a CDN answered with instead of the file", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("gone", { status: 404, statusText: "Not Found" })),
    );
    const cache = join(await temporaryDirectory(), "absent.woff2");

    await expect(
      getVendorBytes("Test", "https://invalid.test/none.woff2", cache),
    ).rejects.toThrow("https://invalid.test/none.woff2 answered 404 Not Found");
  });
});
