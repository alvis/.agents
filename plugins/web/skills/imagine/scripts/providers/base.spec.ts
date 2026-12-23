import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  ImagineError,
  ImageProvider,
  PROVIDER_REGISTRY,
  file_part,
  get_provider,
  register_provider,
} from "./base";
import { createRoot } from "../test-support";

class TestProvider extends ImageProvider {
  readonly name = "test-provider-foundation";
  readonly env_var = "IMAGINE_TEST_KEY";
  readonly MODEL_PARAMS = {
    quality: { choices: ["standard", "high"] },
    steps: { type: "int" as const, range: [1, 10] as const },
  };

  async generate(): Promise<string[]> {
    return [];
  }
  async async_generate(): Promise<string[]> {
    return [];
  }
  dry_run_payload(): Record<string, unknown> {
    return {};
  }
}

describe("image provider registry and validation", () => {
  it("should register and resolve providers while reporting unknown names", () => {
    onTestFinished(() => {
      delete PROVIDER_REGISTRY["test-provider-foundation"];
    });

    expect(register_provider(TestProvider)).toBe(TestProvider);
    expect(get_provider("test-provider-foundation")).toBeInstanceOf(
      TestProvider,
    );
    expect(() => get_provider("missing-provider")).toThrow(
      "Unknown provider 'missing-provider'",
    );
  });

  it("should reject an inherited registry name", () => {
    expect(() => get_provider("constructor")).toThrow(
      "Unknown provider 'constructor'",
    );
  });

  it("should validate choices, integer types, and numeric ranges", () => {
    const provider = new TestProvider();

    expect(() =>
      provider.validate({ quality: "standard", steps: 5 }),
    ).not.toThrow();
    expect(() => provider.validate({ quality: "unknown" })).toThrow(
      "--quality must be one of: standard, high",
    );
    expect(() => provider.validate({ steps: 1.5 })).toThrow(
      "--steps must be an integer",
    );
    expect(() => provider.validate({ steps: 11 })).toThrow(
      "--steps must be between 1 and 10",
    );
  });

  it("should handle API-key presence and dry-run absence without provider calls", () => {
    const provider = new TestProvider();

    expect(() => provider.ensure_api_key(false)).toThrow(ImagineError);
    expect(() => provider.ensure_api_key(true)).not.toThrow();
    vi.stubEnv("IMAGINE_TEST_KEY", "opaque-key");
    expect(() => provider.ensure_api_key(false)).not.toThrow();
  });

  it("should create a file part with the basename and MIME type", async () => {
    const path = join(await createRoot(), "opaque-input.bin");
    await writeFile(path, Uint8Array.from([1, 2, 3]));

    expect(file_part(path, "application/octet-stream")).toMatchObject({
      name: "opaque-input.bin",
      type: "application/octet-stream",
      size: 3,
    });
  });
});
