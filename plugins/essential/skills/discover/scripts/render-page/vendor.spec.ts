import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { RenderError } from "./error.ts";
import { PRISM_CACHE, PRISM_VERSION } from "./prism.ts";
import {
  acceptMermaidRuntime,
  CACHE_ROOT,
  getVendorBytes,
  getVendorRuntime,
  MERMAID_CACHE,
  MERMAID_CDN_URL,
  MERMAID_VERSION,
  patchFffd,
} from "./vendor.ts";

/** a body that satisfies every Mermaid validator, so a test can break one at a time. */
function bundle(extra = ""): string {
  const filler = "x".repeat(1_000_100);
  return `${filler}flowchart-v2 ${extra} ;globalThis["mermaid"] = {};`;
}

async function scratch(): Promise<string> {
  return mkdtemp(join(tmpdir(), "vendor-test-"));
}

describe("const:CACHE_ROOT", () => {
  it("should keep every downloaded bundle outside this repository", () => {
    // D-69 — a checkout carries no vendored copy of somebody else's minified
    // JavaScript. Two measurements rather than one guess at where the checkout
    // ends: this used to walk up to the nearest ancestor named `plugins`, and
    // a tree one level more nested than this one reported a cache sitting
    // inside the checkout as outside it. Where the bundles go is a place the
    // spec can name, and no checkout lives there
    const home = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");

    for (const cache of [CACHE_ROOT, MERMAID_CACHE, PRISM_CACHE])
      expect(relative(home, cache).startsWith(".."), cache).toBe(false);
    expect(relative(home, import.meta.dirname).startsWith("..")).toBe(true);
  });

  it("should keep both bundles under the one root", () => {
    expect(dirname(MERMAID_CACHE)).toEqual(CACHE_ROOT);
    expect(dirname(PRISM_CACHE)).toEqual(CACHE_ROOT);
  });

  it("should name the release each cached file holds", () => {
    // a filename without the version reads a bundle the pin no longer names
    expect(MERMAID_CDN_URL).toContain(`mermaid@${MERMAID_VERSION}`);
    expect(basename(MERMAID_CACHE)).toEqual(
      `mermaid-${MERMAID_VERSION}.cache.js`,
    );
    expect(basename(PRISM_CACHE)).toEqual(`prism-${PRISM_VERSION}.cache.js`);
  });
});

describe("fn:patchFffd", () => {
  it("should escape a raw replacement character", () => {
    const raw = String.fromCharCode(0xfffd);

    expect(patchFffd(`before${raw}after`)).toEqual("before\\uFFFDafter");
  });

  it("should leave text without one untouched", () => {
    expect(patchFffd("nothing to patch")).toEqual("nothing to patch");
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

  it("should name where the body came from", () => {
    expect(() => acceptMermaidRuntime("short", "cached")).toThrow(/the cached Mermaid runtime/);
  });
});

describe("fn:getVendorRuntime", () => {
  it("should return the cached copy without reaching the network", async () => {
    const cache = join(await scratch(), "runtime.cache.js");
    await writeFile(cache, "cached body", "utf8");

    expect(
      await getVendorRuntime("Test", "https://invalid.test/none.js", cache),
    ).toEqual("cached body");
  });

  it("should validate the cached copy it returns", async () => {
    const cache = join(await scratch(), "runtime.cache.js");
    await writeFile(cache, "too short to be a bundle", "utf8");

    await expect(
      getVendorRuntime(
        "Mermaid",
        "https://invalid.test/none.js",
        cache,
        acceptMermaidRuntime,
      ),
    ).rejects.toBeInstanceOf(RenderError);
  });

  // a corrupt cache is fatal rather than silently re-downloaded, so the
  // refusal has to name the file whose deletion is the whole remedy
  it("should name the cache file when the cached copy is refused", async () => {
    const cache = join(await scratch(), "runtime.cache.js");
    await writeFile(cache, "too short to be a bundle", "utf8");

    await expect(
      getVendorRuntime(
        "Mermaid",
        "https://invalid.test/none.js",
        cache,
        acceptMermaidRuntime,
      ),
    ).rejects.toThrow(`delete ${MERMAID_CACHE} so the next run downloads a fresh copy`);
  });

  it("should download only when nothing is cached", async () => {
    const cache = join(await scratch(), "nested", "runtime.cache.js");
    const url = "data:text/javascript,downloaded%20body";

    expect(await getVendorRuntime("Test", url, cache)).toEqual("downloaded body");
    expect(await readFile(cache, "utf8")).toEqual("downloaded body");
  });

  it("should name both the missing cache and the failed download", async () => {
    const cache = join(await scratch(), "absent.cache.js");

    await expect(
      getVendorRuntime("Test", "https://invalid.test/none.js", cache),
    ).rejects.toThrow(
      /no cached Test at .*absent\.cache\.js, and it could not be downloaded from https:\/\/invalid\.test\/none\.js/,
    );
  });
});

describe("fn:getVendorBytes", () => {
  it("should return the cached bytes without reaching the network", async () => {
    const cache = join(await scratch(), "font.woff2");
    await writeFile(cache, new Uint8Array([0, 255, 128]));

    expect(
      await getVendorBytes("Test", "https://invalid.test/none.woff2", cache),
    ).toEqual(new Uint8Array([0, 255, 128]));
  });

  it("should keep a download byte for byte, with no text patching", async () => {
    // a font decoded as text would turn every invalid sequence into U+FFFD
    const cache = join(await scratch(), "nested", "font.woff2");
    const url = "data:font/woff2;base64,AP+A";

    expect(await getVendorBytes("Test", url, cache)).toEqual(new Uint8Array([0, 255, 128]));
    expect(new Uint8Array(await readFile(cache))).toEqual(new Uint8Array([0, 255, 128]));
  });

  it("should validate whichever copy it returns, naming where it came from", async () => {
    const cache = join(await scratch(), "font.woff2");
    await writeFile(cache, new Uint8Array([1]));
    const origins: (string | undefined)[] = [];
    await getVendorBytes("Test", "https://invalid.test/none.woff2", cache, (_, origin) => {
      origins.push(origin);
    });

    expect(origins).toEqual(["cached"]);
  });

  it("should name both the missing cache and the failed download", async () => {
    const cache = join(await scratch(), "absent.woff2");

    await expect(
      getVendorBytes("Test", "https://invalid.test/none.woff2", cache),
    ).rejects.toThrow(/no cached Test at .*absent\.woff2, and it could not be downloaded/);
  });

  it("should name the status a CDN answered with instead of the file", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("gone", { status: 404, statusText: "Not Found" })),
    );
    const cache = join(await scratch(), "absent.woff2");

    await expect(
      getVendorBytes("Test", "https://invalid.test/none.woff2", cache),
    ).rejects.toThrow("https://invalid.test/none.woff2 answered 404 Not Found");
  });
});
