import { describe, expectTypeOf, it } from "vitest";

import { stateMdcxSchema } from "./state-model.ts";
import { parse } from "contextual-markdown@1.0.0";

import type {
  DocumentAttributes,
  DocumentAttributesInput,
  EntityAttributes,
  EntityAttributesInput,
  Phase,
  Task,
} from "./state-model.ts";

declare const source: string;

type StreamAttributes = DocumentAttributes<"stream">;
type TaskRefOutput = EntityAttributes<"stream", "task">["dependsOn"][number];
type TaskRefInput = EntityAttributesInput<
  "stream",
  "task"
>["dependsOn"][number];

describe("fn:stateMdcxSchema", () => {
  it("should type validated root attributes as the kind's writer input", () => {
    const attributes = parse(source)
      .validate(stateMdcxSchema("stream"))
      .json().attributes;

    expectTypeOf(attributes).toEqualTypeOf<DocumentAttributesInput<"stream">>();
  });
});

describe("ty:DocumentAttributes", () => {
  it("should narrow a stream to its root fields by role", () => {
    const attributes = {} as StreamAttributes;

    if (attributes.role === "root") {
      expectTypeOf(attributes.phase).toEqualTypeOf<Phase>();
    } else {
      expectTypeOf(attributes).not.toHaveProperty("phase");
    }
  });
});

describe("ty:Task", () => {
  it("should require evidence only once a task is done", () => {
    const task = {} as Task;

    if (task.status === "done") {
      expectTypeOf(task.evidence).not.toBeUndefined();
      expectTypeOf(task.evidence).toExtend<readonly unknown[]>();
    }
  });
});

describe("ty:EntityAttributes", () => {
  it("should reject a plain string where a validated task ref is required", () => {
    expectTypeOf<string>().not.toExtend<TaskRefOutput>();
  });
});

describe("ty:EntityAttributesInput", () => {
  it("should accept a plain string from a writer before validation", () => {
    expectTypeOf<string>().toExtend<TaskRefInput>();
  });
});
