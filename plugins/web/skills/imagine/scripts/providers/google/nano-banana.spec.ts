import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { _generate_one_with_retries } from "../../helpers";
import { captureStderr, createRoot } from "../../test-support";
import {
  NanoBananaProvider,
  _convert_format,
  _extract_images_from_response,
} from "./nano-banana";

const { construct, generateContent, sharp } = vi.hoisted(() => ({
  construct: vi.fn(),
  generateContent: vi.fn(),
  sharp: vi.fn(),
}));

vi.mock("@google/genai@1", () => ({
  GoogleGenAI: class {
    models = { generateContent };
    constructor() {
      construct();
    }
  },
}));

vi.mock("sharp@0.34", () => ({ default: sharp }));

/** builds a response carrying one base64 image */
function createResponse(data: string): object {
  return { candidates: [{ content: { parts: [{ inlineData: { data } }] } }] };
}

describe("Google image generation", () => {
  it("should expose model defaults and map OpenAI sizes into config and dry-run payloads", () => {
    const provider = new NanoBananaProvider();

    expect(provider._build_config({ size: "1536x1024" })).toEqual({
      responseModalities: ["IMAGE"],
      imageConfig: { aspectRatio: "3:2", imageSize: "1K" },
    });
    expect(
      provider.dry_run_payload("opaque prompt", {
        size: "1024x1536",
        n: 2,
        model: null,
      }),
    ).toMatchObject({
      provider: "google",
      endpoint: "models.generate_content",
      aspect_ratio: "2:3",
      resolution: "1K",
      n: 2,
    });
  });

  it("should build ordered reference, edit, and prompt contents with file parts", async () => {
    const root = await createRoot();
    const reference = join(root, "reference.bin");
    const image = join(root, "image.bin");
    await writeFile(reference, Uint8Array.from([1, 2]));
    await writeFile(image, Uint8Array.from([3, 4, 5]));

    const provider = new NanoBananaProvider();
    const contents = await provider._build_contents("opaque prompt", {
      references: [reference],
      images: [image],
      mask: join(root, "mask.bin"),
    });

    expect(contents).toEqual([
      {
        inlineData: {
          data: Buffer.from([1, 2]).toString("base64"),
          mimeType: expect.any(String),
        },
      },
      {
        inlineData: {
          data: Buffer.from([3, 4, 5]).toString("base64"),
          mimeType: expect.any(String),
        },
      },
      { text: "opaque prompt" },
    ]);
  });

  it("should extract response images and preserve png base64 while classifying failures", async () => {
    const encoded = Buffer.from([9, 8, 7]).toString("base64");

    await expect(
      _extract_images_from_response(createResponse(encoded), "png"),
    ).resolves.toEqual([encoded]);
    await expect(_extract_images_from_response({}, "png")).rejects.toThrow(
      "No candidates in Google API response",
    );
    const cause = new Error("sharp conversion failed");
    sharp.mockImplementationOnce(() => {
      throw cause;
    });
    await expect(
      _convert_format(Uint8Array.from([1]), "jpeg"),
    ).rejects.toMatchObject({
      message: "Converting image format failed.",
      cause,
    });
  });

  it("should request the default model once per requested image", async () => {
    const encoded = Buffer.from([1]).toString("base64");
    generateContent.mockResolvedValue(createResponse(encoded));
    const provider = new NanoBananaProvider();

    await expect(
      provider.generate("opaque prompt", { n: 2 }),
    ).resolves.toEqual([encoded, encoded]);
    const request = expect.objectContaining({
      model: "gemini-3.1-flash-image-preview",
    });
    expect(generateContent.mock.calls).toEqual([[request], [request]]);
  });

  it("should warn per failed call when every concurrent call fails", async () => {
    generateContent.mockRejectedValue(new Error("provider unavailable"));
    const readStderr = captureStderr();
    const provider = new NanoBananaProvider();

    await expect(provider.generate("opaque prompt", { n: 2 })).rejects.toThrow(
      "All concurrent generation calls failed",
    );
    expect(readStderr()).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/1\/2.*provider unavailable/),
        expect.stringMatching(/2\/2.*provider unavailable/),
      ]),
    );
  });

  it("should surface the provider's own failure on the default n=1 path without wrapping", async () => {
    const failure = new Error("429 RESOURCE_EXHAUSTED: quota exceeded");
    generateContent.mockRejectedValue(failure);
    const readStderr = captureStderr();
    const provider = new NanoBananaProvider();

    await expect(provider.generate("opaque prompt", {})).rejects.toBe(failure);
    expect(readStderr()).toEqual([]);
  });

  it("should engage the shared retry helper on a rate-limited default-n call", async () => {
    const encoded = Buffer.from([3]).toString("base64");
    const failure = Object.assign(new Error("429 Too Many Requests"), {
      retry_after: 0,
    });
    generateContent
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(createResponse(encoded));
    const readStderr = captureStderr();
    const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue();
    const provider = new NanoBananaProvider();

    await expect(
      _generate_one_with_retries(
        provider,
        "opaque prompt",
        {},
        {
          attempts: 2,
          job_label: "[job 1/1]",
        },
      ),
    ).resolves.toEqual([encoded]);
    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(sleep.mock.calls).toEqual([[0]]);
    expect(readStderr()).toContainEqual(
      expect.stringContaining("[job 1/1] attempt 1/2 failed"),
    );
  });

  it("should keep partial successes across concurrent calls while warning per failure", async () => {
    const encoded = Buffer.from([5]).toString("base64");
    generateContent
      .mockRejectedValueOnce(new Error("call one failed"))
      .mockResolvedValueOnce(createResponse(encoded));
    const readStderr = captureStderr();
    const provider = new NanoBananaProvider();

    await expect(provider.generate("opaque prompt", { n: 2 })).resolves.toEqual(
      [encoded],
    );
    expect(generateContent).toHaveBeenCalledTimes(2);
    expect(readStderr()).toContainEqual(
      expect.stringMatching(/1\/2.*call one failed/),
    );
  });

  it("should propagate raw client-construction failures instead of an install diagnostic", async () => {
    const failure = new Error("constructor exploded");
    construct.mockImplementation(() => {
      throw failure;
    });

    await expect(
      new NanoBananaProvider().generate("opaque prompt", {}),
    ).rejects.toBe(failure);
  });
});
