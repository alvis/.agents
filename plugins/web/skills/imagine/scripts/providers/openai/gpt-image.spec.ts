import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { captureStderr, createRoot } from "../../test-support";
import { ImagineError } from "../base";
import {
  GPTImageProvider,
  _normalize_output_format,
  _validate_transparency,
} from "./gpt-image";

const images = vi.hoisted(() => ({ generate: vi.fn(), edit: vi.fn() }));

vi.mock("openai@6", () => ({
  default: class {
    images = images;
  },
}));

describe("OpenAI image generation", () => {
  it("should normalize formats and enforce transparent-background compatibility", () => {
    const provider = new GPTImageProvider();

    expect(_normalize_output_format("JPG")).toBe("jpeg");
    expect(() => _normalize_output_format("bmp")).toThrow(
      "output-format must be png, jpeg, jpg, or webp",
    );
    expect(() => _validate_transparency("transparent", "jpeg")).toThrow(
      ImagineError,
    );
    expect(() => provider.validate({ output_compression: 101 })).toThrow(
      "--output-compression must be between 0 and 100",
    );
  });

  it("should filter generation payload parameters and select generation dry-run endpoint", () => {
    const provider = new GPTImageProvider();

    expect(
      provider._build_payload("opaque prompt", {
        model: null,
        n: 2,
        size: null,
        quality: "high",
        background: null,
        output_format: "jpg",
        ignored: "not forwarded",
      }),
    ).toEqual({
      model: "gpt-image-1.5",
      prompt: "opaque prompt",
      n: 2,
      size: "1024x1024",
      quality: "high",
      output_format: "jpeg",
    });
    expect(provider.dry_run_payload("opaque prompt", {})).toMatchObject({
      provider: "openai",
      endpoint: "/v1/images/generations",
    });
  });

  it("should send a prompt to generate and image, reference, and mask file parts to edit", async () => {
    const root = await createRoot();
    const image = join(root, "image.bin");
    const reference = join(root, "reference.bin");
    const mask = join(root, "mask.bin");
    await writeFile(image, Uint8Array.from([1]));
    await writeFile(reference, Uint8Array.from([2, 3]));
    await writeFile(mask, Uint8Array.from([4]));
    images.generate.mockResolvedValue({
      data: [{ b64_json: "opaque-generated" }],
    });
    images.edit.mockResolvedValue({ data: [{ b64_json: "opaque-edited" }] });
    const provider = new GPTImageProvider();

    await expect(provider.generate("generate", {})).resolves.toEqual([
      "opaque-generated",
    ]);
    expect(images.generate).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-image-1.5", prompt: "generate" }),
    );

    await expect(
      provider.generate(
        "edit",
        { input_fidelity: "high" },
        {
          images: [image],
          references: [reference],
          mask,
        },
      ),
    ).resolves.toEqual(["opaque-edited"]);
    expect(images.edit).toHaveBeenCalledWith(
      expect.objectContaining({
        input_fidelity: "high",
        image: [
          expect.objectContaining({ name: "image.bin" }),
          expect.objectContaining({ name: "reference.bin" }),
        ],
        mask: expect.objectContaining({ name: "mask.bin" }),
      }),
    );
  });

  it("should route references to edit and preserve structural dry-run paths", async () => {
    const provider = new GPTImageProvider();
    const payload = provider.dry_run_payload(
      "opaque prompt",
      { output_format: "webp" },
      {
        references: ["reference.bin"],
        mask: "mask.bin",
      },
    );

    expect(payload).toMatchObject({
      provider: "openai",
      endpoint: "/v1/images/edits",
      image: ["reference.bin"],
      references: ["reference.bin"],
      mask: "mask.bin",
    });
  });

  it("should announce the edit call on stderr with a references-only hint and timed completion", async () => {
    const root = await createRoot();
    const reference = join(root, "reference.bin");
    await writeFile(reference, Uint8Array.from([1, 2]));
    images.edit.mockResolvedValue({ data: [{ b64_json: "opaque-edited" }] });
    const readStderr = captureStderr();

    await expect(
      new GPTImageProvider().generate(
        "opaque prompt",
        {},
        {
          references: [reference],
        },
      ),
    ).resolves.toEqual(["opaque-edited"]);

    expect(readStderr()).toEqual([
      expect.stringMatching(/reference/i),
      expect.stringMatching(/\bedit\b\D*\b1\b/i),
      expect.stringMatching(/\d+\.\d+s/),
    ]);
    expect(images.generate).not.toHaveBeenCalled();
  });

  it("should count images plus references in the edit announcement without the references-only hint", async () => {
    const root = await createRoot();
    const image = join(root, "image.bin");
    const reference = join(root, "reference.bin");
    await writeFile(image, Uint8Array.from([1]));
    await writeFile(reference, Uint8Array.from([2]));
    images.edit.mockResolvedValue({ data: [{ b64_json: "edited" }] });
    const readStderr = captureStderr();

    await expect(
      new GPTImageProvider().generate(
        "opaque prompt",
        {},
        {
          images: [image],
          references: [reference],
        },
      ),
    ).resolves.toEqual(["edited"]);

    expect(readStderr()).toEqual([
      expect.stringMatching(/\bedit\b\D*\b2\b/i),
      expect.stringMatching(/\d+\.\d+s/),
    ]);
  });

  it("should announce the generation call on stderr with a timed completion", async () => {
    images.generate.mockResolvedValue({
      data: [{ b64_json: "opaque-generated" }],
    });
    const readStderr = captureStderr();

    await expect(
      new GPTImageProvider().generate("opaque prompt", {}),
    ).resolves.toEqual(["opaque-generated"]);

    expect(readStderr()).toEqual([
      expect.stringMatching(/generation/i),
      expect.stringMatching(/\d+\.\d+s/),
    ]);
    expect(images.edit).not.toHaveBeenCalled();
  });
});
