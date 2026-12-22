import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { captureStderr, createRoot } from "../../test-support";
import { RecraftProvider, V3_STYLES, _resolve_size } from "./recraft-v4";

const client = vi.hoisted(() => ({
  images: { generate: vi.fn() },
  post: vi.fn<
    (path: string, options: { body: FormData }) => Promise<unknown>
  >(),
}));

vi.mock("openai@6", () => ({
  default: class {
    images = client.images;
    post = client.post;
  },
}));

/** lists every posted form as its path and fields, with each file as its name */
function postedForms(): unknown[] {
  return client.post.mock.calls.map(([path, { body }]) => [
    path,
    [...body].map(([field, value]) => [
      field,
      value instanceof File ? value.name : value,
    ]),
  ]);
}

describe("Recraft image generation", () => {
  it("should resolve model-specific sizes and vector output defaults", () => {
    expect(_resolve_size("16:9", "recraftv4")).toBe("1344x768");
    expect(_resolve_size("1:1", "recraftv4_pro")).toBe("2048x2048");
    expect(_resolve_size("1024x1024", "recraftv3")).toBe("1024x1024");
    expect(() => _resolve_size("16:9", "recraftv3")).toThrow(
      "Aspect ratio '16:9' is not valid for V3/V2 models",
    );
    expect(() => _resolve_size("1024x1024", "recraftv4_pro")).toThrow(
      "Size '1024x1024' is not valid for V4 Pro models",
    );

    const provider = new RecraftProvider();
    expect(provider._get_output_format({ model: "recraftv4_vector" })).toBe(
      "svg",
    );
    expect(
      provider.dry_run_payload("vector prompt", {
        model: "recraftv4_vector",
      }),
    ).toMatchObject({ model: "recraftv4_vector", output_format: "svg" });
    expect(
      provider.dry_run_payload("vector prompt", {
        model: "recraftv4_vector",
        output_format: "png",
      }),
    ).toMatchObject({ model: "recraftv4_vector", output_format: "png" });
    expect(provider._get_output_format({ model: "recraftv4" })).toBe("png");
  });

  it("should validate style, style-id, negative, model, size, and count constraints", () => {
    const provider = new RecraftProvider();

    expect(() =>
      provider.validate({
        model: "recraftv3",
        recraft_style: V3_STYLES[0],
        size: "1024x1024",
      }),
    ).not.toThrow();
    expect(() =>
      provider.validate({ model: "recraftv4", recraft_style: "any" }),
    ).toThrow("only supported with V2/V3 models");
    expect(() =>
      provider.validate({ model: "recraftv4", negative_prompt: "opaque" }),
    ).toThrow("negative-prompt is only supported");
    expect(() =>
      provider.validate({
        model: "recraftv3",
        recraft_style: "any",
        style_id: "id",
      }),
    ).toThrow("mutually exclusive");
    expect(() =>
      provider.validate({
        model: "recraftv3",
        recraft_style: "digital_illustration/pixel_art",
      }),
    ).toThrow("not valid for V3 models");
    expect(() => provider.validate({ model: "recraftv4", n: 7 })).toThrow(
      "--n must be between 1 and 6",
    );
  });

  it("should filter generation payloads and emit edit/inpaint dry-run contracts", () => {
    const provider = new RecraftProvider();

    expect(
      provider._build_payload("opaque prompt", {
        model: "recraftv4",
        size: "16:9",
        n: 2,
        recraft_style: null,
        negative_prompt: "avoid",
      }),
    ).toEqual({
      model: "recraftv4",
      prompt: "opaque prompt",
      n: 2,
      size: "1344x768",
      response_format: "b64_json",
      extra_body: { negative_prompt: "avoid" },
    });
    expect(
      provider.dry_run_payload("prompt", { model: "recraftv4" }),
    ).toMatchObject({
      endpoint: "/v1/images/generations",
      output_format: "png",
    });
    expect(
      provider.dry_run_payload(
        "prompt",
        { model: "recraftv4", strength: 0.5 },
        {
          images: ["image.bin"],
        },
      ),
    ).toMatchObject({ endpoint: "/v1/images/imageToImage", strength: 0.5 });
    expect(
      provider.dry_run_payload(
        "prompt",
        { model: "recraftv4" },
        {
          images: ["image.bin"],
          mask: "mask.bin",
        },
      ),
    ).toMatchObject({
      endpoint: "/v1/images/inpaint",
      image: ["image.bin"],
      mask: "mask.bin",
    });
  });

  it("should request each generated image and post an inpainting form without strength", async () => {
    const root = await createRoot();
    const image = join(root, "image.bin");
    const mask = join(root, "mask.bin");
    await writeFile(image, Uint8Array.from([1, 2]));
    await writeFile(mask, Uint8Array.from([3]));
    client.images.generate.mockResolvedValue({
      data: [{ b64_json: "generated-1" }, { b64_json: "generated-2" }],
    });
    const provider = new RecraftProvider();

    await expect(
      provider.generate("generate", { model: "recraftv4", n: 2 }),
    ).resolves.toEqual(["generated-1", "generated-2"]);
    expect(client.images.generate).toHaveBeenCalledWith(
      expect.objectContaining({ model: "recraftv4", n: 2 }),
    );

    client.post.mockResolvedValue({ data: [{ b64_json: "edited" }] });
    await expect(
      provider.generate(
        "edit",
        { model: "recraftv4", strength: 0.4 },
        { images: [image], mask },
      ),
    ).resolves.toEqual(["edited"]);
    expect(postedForms()).toEqual([
      [
        "/images/inpaint",
        [
          ["prompt", "edit"],
          ["model", "recraftv4"],
          ["n", "1"],
          ["response_format", "b64_json"],
          ["size", "1024x1024"],
          ["image", "image.bin"],
          ["mask", "mask.bin"],
        ],
      ],
    ]);
  });

  it("should create a custom style from ordered references and use the returned style id", async () => {
    const root = await createRoot();
    const first = join(root, "first.bin");
    const second = join(root, "second.bin");
    await writeFile(first, Uint8Array.from([1]));
    await writeFile(second, Uint8Array.from([2]));
    client.images.generate.mockResolvedValue({
      data: [{ b64_json: "styled" }],
    });
    client.post.mockResolvedValue({ id: "custom-style-id" });
    const provider = new RecraftProvider();

    await expect(
      provider.generate(
        "styled prompt",
        { model: "recraftv3", recraft_style: "icon" },
        {
          references: [first, second],
        },
      ),
    ).resolves.toEqual(["styled"]);
    expect(postedForms()).toEqual([
      [
        "/styles",
        [
          ["style", "icon"],
          ["file", "first.bin"],
          ["file", "second.bin"],
        ],
      ],
    ]);
    expect(client.images.generate).toHaveBeenCalledWith(
      expect.objectContaining({ extra_body: { style_id: "custom-style-id" } }),
    );
    await expect(
      provider.generate(
        "prompt",
        { model: "recraftv4" },
        { references: [first] },
      ),
    ).rejects.toThrow(
      "Custom style references are only supported with V3 models",
    );
  });

  it.each([
    ["blank id", { id: "   " }],
    ["non-string id", { id: 42 }],
  ] as const)(
    "should reject a malformed custom-style response (%s) before generation",
    async (_label, styleResponse) => {
      const root = await createRoot();
      const reference = join(root, "reference.bin");
      await writeFile(reference, Uint8Array.from([1]));
      client.post.mockResolvedValue(styleResponse);

      await expect(
        new RecraftProvider().generate(
          "styled prompt",
          { model: "recraftv3", recraft_style: "icon" },
          { references: [reference] },
        ),
      ).rejects.toMatchObject({
        name: "ImagineError",
        message: "Invalid Recraft custom-style response.",
      });
      expect(client.post).toHaveBeenCalledTimes(1);
      expect(client.images.generate).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["non-array data", { data: {} }],
    ["empty data", { data: [] }],
    ["blank b64_json", { data: [{ b64_json: "" }] }],
    ["non-string b64_json", { data: [{ b64_json: 7 }] }],
  ] as const)(
    "should reject malformed generation responses (%s) without follow-up calls",
    async (_label, response) => {
      client.images.generate.mockResolvedValue(response);

      await expect(
        new RecraftProvider().generate("prompt", { model: "recraftv4" }),
      ).rejects.toMatchObject({
        name: "ImagineError",
        message: "Invalid Recraft generation response.",
      });
      expect(client.images.generate).toHaveBeenCalledTimes(1);
      expect(client.post).not.toHaveBeenCalled();
    },
  );

  it("should reject an empty edit response without generation calls", async () => {
    const root = await createRoot();
    const image = join(root, "image.bin");
    await writeFile(image, Uint8Array.from([1]));
    client.post.mockResolvedValue({ data: [] });

    await expect(
      new RecraftProvider().generate(
        "edit prompt",
        { model: "recraftv4" },
        { images: [image] },
      ),
    ).rejects.toMatchObject({
      name: "ImagineError",
      message: "Invalid Recraft edit response.",
    });
    expect(client.post).toHaveBeenCalledTimes(1);
    expect(client.images.generate).not.toHaveBeenCalled();
  });

  it("should propagate provider failures without fabricating output", async () => {
    client.images.generate.mockRejectedValue(new Error("service unavailable"));

    await expect(new RecraftProvider().generate("prompt", {})).rejects.toThrow(
      "service unavailable",
    );
  });

  it("should announce inpainting and image-to-image calls on stderr with timed completions", async () => {
    const root = await createRoot();
    const image = join(root, "image.bin");
    const mask = join(root, "mask.bin");
    await writeFile(image, Uint8Array.from([1]));
    await writeFile(mask, Uint8Array.from([2]));
    client.post.mockResolvedValue({ data: [{ b64_json: "edited" }] });
    const readStderr = captureStderr();
    const provider = new RecraftProvider();

    await expect(
      provider.generate(
        "edit prompt",
        { model: "recraftv4" },
        { images: [image], mask },
      ),
    ).resolves.toEqual(["edited"]);
    await expect(
      provider.generate(
        "edit prompt",
        { model: "recraftv4" },
        { images: [image] },
      ),
    ).resolves.toEqual(["edited"]);
    expect(client.post.mock.calls).toEqual([
      ["/images/inpaint", expect.anything()],
      ["/images/imageToImage", expect.anything()],
    ]);
    expect(readStderr()).toEqual([
      expect.stringMatching(/inpaint/i),
      expect.stringMatching(/\d+\.\d+s/),
      expect.stringMatching(/image-to-image/i),
      expect.stringMatching(/\d+\.\d+s/),
    ]);
  });

  it("should report custom-style creation and distinguish styled from plain generation announcements", async () => {
    const root = await createRoot();
    const reference = join(root, "reference.bin");
    await writeFile(reference, Uint8Array.from([1]));
    client.images.generate.mockResolvedValue({
      data: [{ b64_json: "generated" }],
    });
    client.post.mockResolvedValue({ id: "custom-style-id" });
    const readStderr = captureStderr();
    const provider = new RecraftProvider();

    await expect(
      provider.generate(
        "styled prompt",
        { model: "recraftv3", recraft_style: "icon" },
        { references: [reference] },
      ),
    ).resolves.toEqual(["generated"]);
    await expect(
      provider.generate("plain prompt", { model: "recraftv4" }),
    ).resolves.toEqual(["generated"]);
    expect(readStderr()).toEqual([
      expect.stringMatching(/\b1\b/),
      expect.stringContaining("custom-style-id"),
      expect.stringMatching(/custom style/i),
      expect.stringMatching(/\d+\.\d+s/),
      expect.stringMatching(/^(?!.*custom style).*generation/i),
      expect.stringMatching(/\d+\.\d+s/),
    ]);
  });
});
