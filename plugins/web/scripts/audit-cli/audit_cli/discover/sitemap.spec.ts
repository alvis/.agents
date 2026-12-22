import { createServer } from "node:http";

import { describe, expect, it, onTestFinished } from "vitest";

import { fetchSitemapUrls } from "./sitemap";

const URLSET =
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>';
const URLSET_END = "</loc></url></urlset>";

/** serves the body returned for each path until the test ends and returns the server's origin */
async function serveSite(
  respond: (path: string, origin: string) => string,
): Promise<string> {
  const server = createServer((request, response) =>
    response.end(respond(request.url ?? "/", `http://${request.headers.host}`)),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("server did not bind");
  return `http://127.0.0.1:${address.port}`;
}

describe("sitemap and robots discovery", () => {
  it("should return an explicit error for an invalid base URL", async () => {
    await expect(fetchSitemapUrls("not-a-url")).resolves.toEqual({
      urls: [],
      sitemaps_tried: [],
      errors: ["invalid base URL"],
    });
  });

  it("should collect same-host URLs from robots, nested sitemaps, and the default sitemap", async () => {
    const origin = await serveSite((path, self) => {
      if (path === "/robots.txt") return `Sitemap: ${self}/custom.xml\n`;
      if (path === "/custom.xml")
        return `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${self}/nested.xml</loc></sitemap></sitemapindex>`;
      if (path === "/nested.xml")
        return `${URLSET}${self}/nested/</loc></url><url><loc>https://foreign.example/nope${URLSET_END}`;
      return `<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"><sm:url><sm:loc>${self}/home</sm:loc></sm:url><sm:url><sm:loc>${self}/home</sm:loc></sm:url></sm:urlset>`;
    });

    const result = await fetchSitemapUrls(`${origin}/`);

    expect(result).toEqual({
      urls: [`${origin}/home`, `${origin}/nested/`],
      sitemaps_tried: expect.arrayContaining([
        `${origin}/sitemap.xml`,
        `${origin}/custom.xml`,
      ]),
      errors: [],
    });
  });

  it("should swallow unreachable sitemap and robots endpoints", async () => {
    const result = await fetchSitemapUrls("http://127.0.0.1:1/");

    expect(result).toEqual({
      urls: [],
      sitemaps_tried: ["http://127.0.0.1:1/sitemap.xml"],
      errors: [],
    });
  });

  it("should report malformed XML while continuing discovery", async () => {
    const origin = await serveSite(() => "<not-xml");

    const result = await fetchSitemapUrls(origin);

    expect(result).toMatchObject({
      urls: [],
      errors: [expect.stringContaining("parse error at")],
    });
  });

  it("should reject malformed inner XML under an otherwise valid sitemap root", async () => {
    const origin = await serveSite(
      () => `${URLSET}http://127.0.0.1/one</url></urlset>`,
    );

    const result = await fetchSitemapUrls(`${origin}/`);

    expect(result).toMatchObject({
      urls: [],
      errors: [expect.stringContaining("malformed XML")],
    });
  });

  it.each([
    ["decimal out of range", "&#1114112;"],
    ["hex out of range", "&#x110000;"],
    ["surrogate", "&#xD800;"],
    ["decimal zero", "&#0;"],
    ["hex zero", "&#x0;"],
    ["invalid numeric syntax", "&#xZZ;"],
  ])(
    "should return a controlled malformed result for %s XML references",
    async (_label, reference) => {
      const origin = await serveSite(
        () => `${URLSET}https://example.com/item?ref=${reference}${URLSET_END}`,
      );

      const result = await fetchSitemapUrls(`${origin}/`);

      expect(result).toMatchObject({ urls: [], errors: [expect.any(String)] });
    },
  );

  it("should reject a raw less-than character in ordinary loc text", async () => {
    const origin = await serveSite(
      () => `${URLSET}http://127.0.0.1/a?x=<&amp;${URLSET_END}`,
    );

    const result = await fetchSitemapUrls(`${origin}/`);

    expect(result).toMatchObject({ urls: [], errors: [expect.any(String)] });
  });

  it.each([
    ["&amp;#1114112;", "&#1114112;"],
    ["&amp;lt;", "&lt;"],
  ])(
    "should decode escaped XML entities exactly once (%s)",
    async (encoded, decoded) => {
      const origin = await serveSite(
        (_path, self) => `${URLSET}${self}/item?ref=${encoded}${URLSET_END}`,
      );

      const result = await fetchSitemapUrls(`${origin}/`);

      expect(result).toMatchObject({
        urls: [`${origin}/item?ref=${decoded}`],
        errors: [],
      });
    },
  );

  it.each(["a?x=&lt;", "a?x=1&y=2", "a?x=<"])(
    "should keep CDATA text as it is written (%s)",
    async (suffix) => {
      const origin = await serveSite(
        (_path, self) => `${URLSET}<![CDATA[${self}/${suffix}]]>${URLSET_END}`,
      );

      const result = await fetchSitemapUrls(`${origin}/`);

      expect(result).toMatchObject({
        urls: [`${origin}/${suffix}`],
        errors: [],
      });
    },
  );
});
