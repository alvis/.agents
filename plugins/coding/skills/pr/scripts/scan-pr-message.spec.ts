import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scan } from "./scan-pr-message.ts";

const scripts = import.meta.dirname;
const scanner = join(scripts, "scan-pr-message.ts");
const template = join(scripts, "../templates/message.md");
const scannerUsage =
  "usage: scan-pr-message.ts [-h] --body-file BODY_FILE [--template TEMPLATE]\n" +
  "                          --zone {green,yellow,red,black}\n" +
  "                          --archetype {rfc,code-spec,contract,domain-model,implementation,integration,feature-flag,migration,ui,mechanical-refactor,cleanup,observability}\n" +
  "                          --head-oid HEAD_OID --base-oid BASE_OID\n" +
  "                          [--generated-file GENERATED_FILE]";
const archetypeChoices =
  "'rfc', 'code-spec', 'contract', 'domain-model', 'implementation', 'integration', 'feature-flag', 'migration', 'ui', 'mechanical-refactor', 'cleanup', 'observability'";
const headOid = "1".repeat(40),
  baseOid = "2".repeat(40);
const requiredTemplate =
  "📌\n\n{{summary}}\n\n## 🎯 Goal\n\n{{goal}}\n\n## ✅ Requirements\n\n{{requirements}}\n\n## 🧵 Context\n\n{{context}}\n\n## 📋 Additional Notes\n\n{{notes}}\n\n";
const requiredBody =
  "📌\n\nSpecific summary.\n\n## 🎯 Goal\n\nMake repository PR intent explicit.\n\n## ✅ Requirements\n\n- Readers can identify the PR's observable behavior.\n\n## 🧵 Context\n\nRepository authors need a stable contract.\n\n## 📋 Additional Notes\n\nPublish reviews separately from the PR description.\n\n";
type Result = {
  valid: boolean;
  violations: Array<{ message: string; rule_id: string }>;
};

function message(...sections: Array<[string, string]>): string {
  const rendered = [
    "📌",
    "",
    "Separate observable standards from operating directions.",
    "",
    "## 🎯 Goal",
    "",
    "Make PR intent explicit to authors and reviewers.",
    "",
    "## ✅ Requirements",
    "",
    "- Render each required PR contract section in the published message.",
    "",
    "## 🧵 Context",
    "",
    "Authors need PR messages whose intent and behavior are explicit.",
  ];
  const bundled: Record<string, string> = {
    "## Risk": "## ⚠️ Risk",
    "## Test plan": "## 🧭 Test Plan",
  };
  for (const [heading, body] of sections)
    rendered.push("", bundled[heading] ?? heading, "", body);
  if (
    !sections.some(([heading]) => heading.startsWith("## 📋 Additional Notes"))
  )
    rendered.push(
      "",
      "## 📋 Additional Notes",
      "",
      "Publish review findings and the verdict as a separate PR review or comment. Never append them to the main PR description.",
    );
  return `${rendered.join("\n")}\n`;
}
const verification = (): [string, string] => [
  "## 🧪 Verification",
  "- [x] Run the PR message scanner.",
];
async function run(
  body: string,
  options: {
    archetype?: string;
    generated?: string[];
    headOid?: string;
    environment?: NodeJS.ProcessEnv;
    templateBody?: string;
    zone?: string;
  } = {},
): Promise<{ code: number; result: Result; stderr: string }> {
  const root = await mkdtemp(join(tmpdir(), "pr-message-test-"));
  try {
    const bodyFile = join(root, "body.md");
    await writeFile(bodyFile, body);
    const templateArgs: string[] = [];
    if (options.templateBody !== undefined) {
      const path = join(root, "template.md");
      await writeFile(path, options.templateBody);
      templateArgs.push("--template", path);
    }
    const completed = spawnSync(
      "bun",
      [
        "run",
        scanner,
        "--body-file",
        bodyFile,
        "--zone",
        options.zone ?? "green",
        "--archetype",
        options.archetype ?? "mechanical-refactor",
        "--head-oid",
        options.headOid ?? headOid,
        "--base-oid",
        baseOid,
        ...templateArgs,
        ...(options.generated ?? []).flatMap((path) => [
          "--generated-file",
          path,
        ]),
      ],
      { encoding: "utf8", env: { ...process.env, ...options.environment } },
    );
    return {
      code: completed.status ?? 1,
      result: JSON.parse(completed.stdout),
      stderr: completed.stderr,
    };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

function runScannerCli(args: string[], input?: Buffer) {
  return spawnSync("bun", ["run", scanner, ...args], {
    encoding: "utf8",
    input,
  });
}

// the grammar matrices exercise the scanner's phrase matching, not its command
// line, so they call it in process; "requires a goal and behavioral
// requirements" covers the same rule through the command line
async function isProcessGate(requirement: string): Promise<boolean> {
  const violations = scan({
    body: message(verification()).replace(
      "- Render each required PR contract section in the published message.",
      requirement,
    ),
    template: await readFile(template, "utf8"),
    zone: "green",
    archetype: "mechanical-refactor",
    generatedFiles: [],
    forbidComments: true,
    headOid,
    baseOid,
  });
  return violations.some(({ message }) =>
    message.includes("generic process gates"),
  );
}

function expectMissingFileTrace(stderr: string, value: string) {
  expect(stderr).toContain(
    `ENOENT: no such file or directory, open '${value}'`,
  );
  expect(stderr).toContain(`path: "${value}"`);
  expect(stderr).toContain('code: "ENOENT"');
  expect(stderr).toMatch(/\bat readUtf8 \([^\n]+\)/);
  expect(stderr).toMatch(/\bat main \([^\n]+\)/);
}

describe("PR message scanner", () => {
  it.each([
    ["--body-file", "--help"],
    ["--template", "-h"],
    ["--zone", "-x"],
    ["--archetype", "--help"],
    ["--head-oid", "-h"],
    ["--base-oid", "-x"],
    ["--generated-file", "--help"],
  ])("should reject %s followed by %s as a missing value", (option, value) => {
    const completed = runScannerCli([option, value]);
    expect(completed.status).toBe(2);
    expect(completed.stdout).toBe("");
    expect(completed.stderr).toBe(
      `${scannerUsage}\nscan-pr-message.ts: error: argument ${option}: expected one argument\n`,
    );
  });

  it.each(["--body-file", "--template"])(
    "should accept an explicit empty %s value before failing the filesystem read",
    (option) => {
      const args = [
        `${option}=`,
        ...(option === "--body-file" ? [] : ["--body-file=-"]),
        "--zone=green",
        "--archetype=mechanical-refactor",
        `--head-oid=${headOid}`,
        `--base-oid=${baseOid}`,
      ];
      const completed = runScannerCli(
        args,
        Buffer.from(message(verification())),
      );
      expect(completed.status).toBe(1);
      expect(completed.stdout).toBe("");
      expect(completed.stderr).not.toContain("expected one argument");
    },
  );

  it.each(["body", "template"])(
    "should fail closed with empty stdout for malformed UTF-8 in the %s file",
    async (source) => {
      const root = await mkdtemp(join(tmpdir(), "pr-message-utf8-"));
      try {
        const bodyPath = join(root, "body.md");
        const templatePath = join(root, "template.md");
        await writeFile(bodyPath, message(verification()));
        await writeFile(templatePath, await readFile(template));
        await writeFile(
          source === "body" ? bodyPath : templatePath,
          Buffer.from([0x66, 0x6f, 0x80, 0x6f]),
        );
        const completed = runScannerCli([
          "--body-file",
          bodyPath,
          "--template",
          templatePath,
          "--zone",
          "green",
          "--archetype",
          "mechanical-refactor",
          "--head-oid",
          headOid,
          "--base-oid",
          baseOid,
        ]);
        expect(completed.status).toBe(1);
        expect(completed.stdout).toBe("");
        expect(completed.stderr).toContain("invalid start byte");
      } finally {
        await rm(root, { force: true, recursive: true });
      }
    },
  );

  it("should match a literal closing bracket with the valid []] glob", async () => {
    const scanned = await run(
      message(
        [
          "## 🏭 Generated Files",
          "`sdk/[]].ts` is generated from `schema/openapi.yaml`.",
        ],
        verification(),
      ),
      { generated: ["sdk/].ts"] },
    );
    expect(scanned).toMatchObject({ code: 0, result: { valid: true } });
  });

  it("should honor fnmatch character-class boundaries", async () => {
    const scanned = await run(
      message(
        [
          "## 🏭 Generated Files",
          "`sdk/file[0-2].ts` is generated from `schema/openapi.yaml`.",
        ],
        verification(),
      ),
      { generated: ["sdk/file0.ts", "sdk/file2.ts", "sdk/file3.ts"] },
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("sdk/file3.ts"),
      ),
    ).toBe(true);
    expect(
      scanned.result.violations.every(
        ({ message }) =>
          !message.includes("sdk/file0.ts") &&
          !message.includes("sdk/file2.ts"),
      ),
    ).toBe(true);
  });

  it("should accept an empty generated-file value before scanning", () => {
    const completed = runScannerCli(
      [
        "--body-file=-",
        "--zone=green",
        "--archetype=mechanical-refactor",
        `--head-oid=${headOid}`,
        `--base-oid=${baseOid}`,
        "--generated-file=",
      ],
      Buffer.from(message(verification())),
    );
    expect(completed.status).toBe(1);
    expect(completed.stderr).toBe("");
    expect(JSON.parse(completed.stdout)).toMatchObject({ valid: false });
  });

  it("should accept unambiguous long-option abbreviations", () => {
    const completed = runScannerCli(
      [
        "--body-f=-",
        `--temp=${template}`,
        "--z=green",
        "--arc=mechanical-refactor",
        `--head=${headOid}`,
        `--base=${baseOid}`,
      ],
      Buffer.from(message(verification())),
    );
    expect(completed.status, completed.stderr).toBe(0);
    expect(completed.stderr).toBe("");
    expect(JSON.parse(completed.stdout)).toMatchObject({ valid: true });
  });

  it.each([
    ["--b", "ambiguous option: --b could match --body-file, --base-oid"],
    ["--unknown", "unrecognized arguments: --unknown"],
  ])("should reject ambiguous or unknown abbreviation %s", (option, error) => {
    const completed = runScannerCli([
      "--body-file=-",
      "--zone=green",
      "--archetype=mechanical-refactor",
      `--head-oid=${headOid}`,
      `--base-oid=${baseOid}`,
      option,
    ]);
    expect(completed.status).toBe(2);
    expect(completed.stdout).toBe("");
    expect(completed.stderr).toBe(
      `${scannerUsage}\nscan-pr-message.ts: error: ${error}\n`,
    );
  });

  it("should treat a descending astral range as never matching without throwing", async () => {
    const scanned = await run(
      message(
        [
          "## 🏭 Generated Files",
          "`sdk/[🙏-😀].ts` is generated from `schema/openapi.yaml`.",
        ],
        verification(),
      ),
      { generated: ["sdk/😀.ts"] },
    );
    expect(scanned.code).toBe(1);
    expect(scanned.stderr).toBe("");
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("sdk/😀.ts"),
      ),
    ).toBe(true);
  });

  it("should match ascending astral ranges by Unicode code point at both boundaries", async () => {
    const scanned = await run(
      message(
        [
          "## 🏭 Generated Files",
          "`sdk/[😀-🙏].ts` is generated from `schema/openapi.yaml`.",
        ],
        verification(),
      ),
      { generated: ["sdk/😀.ts", "sdk/😁.ts", "sdk/🙏.ts", "sdk/🗿.ts"] },
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("sdk/🗿.ts"),
      ),
    ).toBe(true);
    expect(
      scanned.result.violations.every(
        ({ message }) =>
          !message.includes("sdk/😀.ts") &&
          !message.includes("sdk/😁.ts") &&
          !message.includes("sdk/🙏.ts"),
      ),
    ).toBe(true);
  });

  it.each([
    ["--zone", "-1"],
    ["--archetype", "-1"],
    ["--head-oid", "-1"],
    ["--base-oid", "-1"],
    ["--generated-file", "-.5"],
  ])("should accept separated negative-number-shaped %s value %s", (option, value) => {
    const values: Record<string, string> = {
      "--body-file": "-",
      "--zone": "green",
      "--archetype": "mechanical-refactor",
      "--head-oid": headOid,
      "--base-oid": baseOid,
    };
    values[option] = value;
    const args = Object.entries(values).flatMap(([name, item]) => [name, item]);
    const completed = runScannerCli(args, Buffer.from(message(verification())));
    if (option === "--zone" || option === "--archetype") {
      const choices =
        option === "--zone"
          ? "'green', 'yellow', 'red', 'black'"
          : archetypeChoices;
      expect(completed.status).toBe(2);
      expect(completed.stdout).toBe("");
      expect(completed.stderr).toBe(
        `${scannerUsage}\nscan-pr-message.ts: error: argument ${option}: invalid choice: '${value}' (choose from ${choices})\n`,
      );
    } else if (option === "--head-oid" || option === "--base-oid") {
      expect(completed.status).toBe(2);
      expect(completed.stdout).toBe("");
      expect(completed.stderr).toBe(
        `${scannerUsage}\nscan-pr-message.ts: error: argument ${option}: must be a lowercase 40-character Git OID\n`,
      );
    } else {
      expect(completed.status).toBe(1);
      expect(completed.stderr).toBe("");
      expect(completed.stdout).toBe(
        `{"template": ${JSON.stringify(template)}, "valid": false, "violations": [{"message": "missing required section: ## \\ud83c\\udfed Generated Files", "rule_id": "GIT-PR-TYPE-05"}]}\n`,
      );
    }
  });

  it("should reject near-miss negative token as a missing --body-file value", () => {
    const completed = runScannerCli(["--body-file", "-1."]);
    expect(completed.status).toBe(2);
    expect(completed.stdout).toBe("");
    expect(completed.stderr).toBe(
      `${scannerUsage}\nscan-pr-message.ts: error: argument --body-file: expected one argument\n`,
    );
  });

  it.each(["-0", "-01"])("should accept signed integer boundary %s as a body path", (value) => {
    const completed = runScannerCli([
      "--body-file",
      value,
      "--zone=green",
      "--archetype=mechanical-refactor",
      `--head-oid=${headOid}`,
      `--base-oid=${baseOid}`,
    ]);
    expect(completed.status).toBe(1);
    expect(completed.stdout).toBe("");
    expectMissingFileTrace(completed.stderr, value);
  });

  it("should match uppercase RISK independently of a Turkish locale", async () => {
    const custom =
      requiredTemplate +
      "## ⚠️ RISK [ Optional ]\n\n{{risk}}\n\n## 🧭 Test Plan [ Optional ]\n\n{{test_plan}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      requiredBody +
      "## ⚠️ RISK [ Optional ]\n\nA stale cache can survive deployment.\n\n## 🧭 Test Plan [ Optional ]\n\nExercise cache expiry.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(
      await run(body, {
        templateBody: custom,
        zone: "yellow",
        environment: { LC_ALL: "tr_TR.UTF-8", LANG: "tr_TR.UTF-8" },
      }),
    ).toMatchObject({ code: 0, result: { valid: true } });
  });

  it("should casefold long-s in the special Summary lookup", async () => {
    const custom =
      "## 📌 ſummary\n\n{{summary}}\n\n" +
      requiredTemplate +
      "## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "## 📌 ſummary\n\nConcrete repository summary.\n\n" +
      requiredBody +
      "## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(await run(body, { templateBody: custom })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });

  it("should not NFKC-normalize compatibility heading Ｓｕｍｍａｒｙ", async () => {
    const custom =
      `## 📌 Ｓｕｍｍａｒｙ\n\n{{summary}}\n\n` +
      requiredTemplate +
      "## 🧪 Verification\n\n{{verification}}\n";
    const body =
      `## 📌 Ｓｕｍｍａｒｙ\n\nCompatibility text.\n\n` +
      requiredBody +
      "## 🧪 Verification\n\n- [x] Run the scanner.\n";
    const scanned = await run(body, { templateBody: custom });
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("rendered body has no summary"),
      ),
    ).toBe(true);
  });
  it("should accept a green message conforming to the bundled template", async () => {
    const scanned = await run(message(verification()));
    expect(scanned).toMatchObject({
      code: 0,
      stderr: "",
      result: { valid: true, violations: [] },
    });
  });
  it("should accept a filled bundled-template subsection", async () => {
    const scanned = await run(
      message(
        [
          "### 💣 If this PR is not merged",
          "Each author decides whether to show the old behavior.",
        ],
        verification(),
      ),
    );
    expect(scanned).toMatchObject({ code: 0, result: { valid: true } });
  });
  it("should reject a bundled-template subsection kept without content", async () => {
    const scanned = await run(
      message(["### 💣 If this PR is not merged", ""], verification()),
    );
    expect(scanned.code).toBe(1);
    expect(scanned.result.violations).toContainEqual({
      rule_id: "GIT-PR-02",
      message:
        "included section has no specific content: ### 💣 If this PR is not merged",
    });
  });
  it("should reject a bundled-template subsection that keeps its authoring marker", async () => {
    const scanned = await run(
      message(
        [
          "### 💣 If this PR is not merged [ Optional ]",
          "Each author decides whether to show the old behavior.",
        ],
        verification(),
      ),
    );
    expect(scanned.code).toBe(1);
    expect(scanned.result.violations).toContainEqual({
      rule_id: "GIT-PR-02",
      message:
        "section is not owned by the selected template: ### 💣 If this PR is not merged [ Optional ]",
    });
  });
  it("should reject a Context whose only content is its subsection", async () => {
    const scanned = await run(
      message(
        [
          "### 💣 If this PR is not merged",
          "Each author decides whether to show the old behavior.",
        ],
        verification(),
      ).replace(
        "Authors need PR messages whose intent and behavior are explicit.\n",
        "",
      ),
    );
    expect(scanned.code).toBe(1);
    expect(scanned.result.violations).toContainEqual({
      rule_id: "GIT-PR-02",
      message: "missing specific evidence: ## 🧵 Context",
    });
  });
  it("should keep repository-template subsections inside their section", async () => {
    const custom =
      requiredTemplate +
      "### 🔎 Details\n\n{{details}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      requiredBody +
      "### 🔎 Details\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(await run(body, { templateBody: custom })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
  it("should reject generic Specification content", async () => {
    const scanned = await run(
      message(["## 📘 Specification", "None."], verification()),
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes(
          "included section has no specific content: ## 📘 Specification",
        ),
      ),
    ).toBe(true);
  });
  it("should require a goal and behavioral requirements", async () => {
    const missing = await run(
      message(verification()).replace(
        "\n## 🎯 Goal\n\nMake PR intent explicit to authors and reviewers.\n",
        "",
      ),
    );
    const generic = await run(
      message(verification()).replace(
        "- Render each required PR contract section in the published message.",
        "- Pass the tests.\n- Follow the standards.\n- Keep CI green.",
      ),
    );
    expect(
      missing.result.violations.some(({ message }) =>
        message.includes("missing required section: ## 🎯 Goal"),
      ),
    ).toBe(true);
    expect(
      generic.result.violations.some(({ message }) =>
        message.includes("generic process gates"),
      ),
    ).toBe(true);
  });
  it("should not reject mixed behavioral and process requirements as process-only", async () => {
    const scanned = await run(
      message(verification()).replace(
        "- Render each required PR contract section in the published message.",
        "- Users can view order history, and tests pass.",
      ),
    );
    expect(scanned).toMatchObject({ code: 0, result: { valid: true } });
  });
  it("should reject the full process-only requirement grammar", async () => {
    for (const subject of [
      "tests",
      "CI",
      "checks",
      "build",
      "pytest",
      "compilation",
      "pipeline",
    ])
      for (const qualifier of [
        "",
        "unit ",
        "integration ",
        "repository local ",
        "unit and integration ",
      ])
        for (const outcome of ["pass", "succeed"]) {
          const requirement = `- All ${qualifier}${subject} must ${outcome}.`;
          expect(await isProcessGate(requirement), requirement).toBe(true);
        }
  });
  it("should reject the full process-state grammar", async () => {
    const phrases = [
      ["", ["is", "stays", "remains"]],
      ["must ", ["be", "stay", "remain"]],
      ["should ", ["be", "stay", "remain"]],
      ["shall ", ["be", "stay", "remain"]],
    ] as const;
    const requirements: string[] = [];
    for (const subject of [
      "tests",
      "CI",
      "checks",
      "build",
      "pytest",
      "linting",
    ]) {
      for (const [modal, states] of phrases)
        for (const state of states)
          for (const outcome of ["green", "clean"])
            requirements.push(`- ${subject} ${modal}${state} ${outcome}.`);
      requirements.push(`- No ${subject} fail.`, `- ${subject} do not fail.`);
    }
    for (const qualifier of ["", "unit ", "integration "])
      requirements.push(`- There are no ${qualifier}test failures.`);
    for (const requirement of requirements)
      expect(await isProcessGate(requirement), requirement).toBe(true);
  });
  it("should not mistake Markdown list markers for behavioral evidence", async () => {
    for (const marker of ["-", "*", "+", "1.", "2)"]) {
      const scanned = await run(
        message(verification()).replace(
          "- Render each required PR contract section in the published message.",
          `${marker} All tests must pass.`,
        ),
      );
      expect(scanned.code, marker).toBe(1);
      expect(
        scanned.result.violations.some(({ message }) =>
          message.includes("generic process gates"),
        ),
        marker,
      ).toBe(true);
    }
  });
  it("should reject invalid final heading ## Risk", async () => {
    const scanned = await run(
      message(
        ["## Risk", "A concrete failure mode."],
        verification(),
      ).replace("## ⚠️ Risk", "## Risk"),
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("not owned by the selected template"),
      ),
    ).toBe(true);
  });
  it.each([
    ["📌\n\n{{summary_paragraph}}\n", "unresolved placeholders"],
    [
      message(["## Unknown", "extra"], verification()),
      "not owned by the selected template",
    ],
    [message(verification(), ["## Risk", "Specific risk."]), "out of order"],
  ])(
    "should report GIT-PR-02 for template-shape violation",
    async (body, fragment) => {
      const scanned = await run(body);
      expect(scanned.code).toBe(1);
      expect(
        scanned.result.violations.some(
          ({ rule_id }) => rule_id === "GIT-PR-02",
        ),
      ).toBe(true);
      expect(
        scanned.result.violations.some(({ message }) =>
          message.includes(fragment),
        ),
      ).toBe(true);
    },
  );
  it.each([
    ["yellow", [verification()], "GIT-PR-SIZE-02"],
    [
      "red",
      [
        ["## Risk", "A stale reference can bypass the standard."],
        ["## Test plan", "Run contract and path tests."],
        verification(),
      ],
      "GIT-PR-SIZE-03",
    ],
    ["black", [verification()], "GIT-PR-SIZE-04"],
  ] as const)(
    "should report owning rule for %s zone",
    async (zone, sections, rule) => {
      const scanned = await run(
        message(...(sections as Array<[string, string]>)),
        { zone },
      );
      expect(scanned.code).toBe(1);
      expect(
        scanned.result.violations.some(({ rule_id }) => rule_id === rule),
      ).toBe(true);
    },
  );
  it.each([
    ["migration", "GIT-PR-TYPE-03"],
    ["feature-flag", "GIT-PR-STACK-04"],
    ["ui", "GIT-PR-02"],
  ])("should report owning rule for %s archetype", async (archetype, rule) => {
    const scanned = await run(message(verification()), { archetype });
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ rule_id }) => rule_id === rule),
    ).toBe(true);
  });
  it("should require generated evidence to name every generated path", async () => {
    const scanned = await run(
      message(
        ["## 🏭 Generated Files", "Generated output is included."],
        verification(),
      ),
      { generated: ["sdk/generated.ts"] },
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(
        ({ rule_id }) => rule_id === "GIT-PR-TYPE-05",
      ),
    ).toBe(true);
  });
  it("should require generated globs to match every supplied path", async () => {
    const scanned = await run(
      message(
        [
          "## 🏭 Generated Files",
          "`sdk/*.ts` is generated from `schema/openapi.yaml`.",
        ],
        verification(),
      ),
      { generated: ["sdk/client.ts", "docs/client.md"] },
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("docs/client.md"),
      ),
    ).toBe(true);
    expect(
      scanned.result.violations.every(
        ({ message }) => !message.includes("sdk/client.ts"),
      ),
    ).toBe(true);
  });
  it("should require repository templates to retain bundled headings and emoji", async () => {
    const custom =
      "Repository PR\n\n{{summary}}\n\n## Risk\n\n{{risk}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const scanned = await run(
      "Repository PR\n\nSpecific summary.\n\n## Risk\n\nSpecific risk.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n",
      { templateBody: custom },
    );
    const messages = new Set(
      scanned.result.violations.map(({ message }) => message),
    );
    expect(scanned.code).toBe(1);
    expect(messages).toContain("section lacks an emoji prefix: ## Risk");
    expect(
      [...messages].filter((item) =>
        item.startsWith("missing required section:"),
      ),
    ).toHaveLength(4);
  });
  it("should allow a mandatory custom section", async () => {
    const custom =
      requiredTemplate +
      "## 🔐 Security\n\n{{security}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      requiredBody +
      "## 🔐 Security\n\nAuthorize access before returning records.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(await run(body, { templateBody: custom })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
  it("should reject every ASCII punctuation prefix as non-emoji", async () => {
    const punctuation = `!\"#$%&'()*+,-./:;<=>?@[\\]^_\`{|}~`;
    const headings = [...punctuation].map(
      (prefix, index) => `## ${prefix} Notes ${index} [ Optional ]`,
    );
    const custom =
      requiredTemplate +
      headings
        .map((heading, index) => `${heading}\n\n{{notes_${index}}}`)
        .join("\n\n") +
      "\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      requiredBody +
      headings.map((heading) => `${heading}\n\nSpecific notes.`).join("\n\n") +
      "\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    const messages = new Set(
      (await run(body, { templateBody: custom })).result.violations.map(
        ({ message }) => message,
      ),
    );
    expect(
      headings.every((heading) =>
        messages.has(`section lacks an emoji prefix: ${heading}`),
      ),
    ).toBe(true);
  });
  it.each(["⌘", "あ", "♙", "☇"])(
    "should reject non-emoji heading prefix %s through the CLI",
    async (prefix) => {
      const heading = `## ${prefix} Notes [ Optional ]`;
      const custom =
        requiredTemplate +
        `${heading}\n\n{{notes}}\n\n## 🧪 Verification\n\n{{verification}}\n`;
      const body =
        requiredBody +
        `${heading}\n\nSpecific notes.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n`;

      expect(await run(body, { templateBody: custom })).toMatchObject({
        code: 1,
        result: {
          valid: false,
          violations: [
            {
              rule_id: "GIT-PR-02",
              message: `section lacks an emoji prefix: ${heading}`,
            },
          ],
        },
      });
    },
  );
  it("should scan a keycap emoji as one prefix", async () => {
    const heading = "## 1️⃣ Steps [ Optional ]";
    const custom =
      requiredTemplate +
      `${heading}\n\n{{steps}}\n\n## 🧪 Verification\n\n{{verification}}\n`;
    const body =
      requiredBody +
      `${heading}\n\nDescribe the review sequence.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n`;
    expect(await run(body, { templateBody: custom })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
  it("should allow empty optional repository sections", async () => {
    const custom =
      "<!-- keep this comment -->\nRepository PR\n\n" +
      requiredTemplate +
      "## 📝 Optional Notes [ Optional ]\n\n{{notes}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "<!-- keep this comment -->\nRepository PR\n\n" +
      requiredBody +
      "## 📝 Optional Notes [ Optional ]\n\nNone.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(await run(body, { templateBody: custom })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
  it("should allow optional placeholders to remain verbatim", async () => {
    const custom =
      "<!-- keep this comment -->\nRepository PR\n\n" +
      requiredTemplate +
      "## 📝 Optional Notes [ Optional ]\n\n{{optional_notes}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "<!-- keep this comment -->\nRepository PR\n\n" +
      requiredBody +
      "## 📝 Optional Notes [ Optional ]\n\n{{optional_notes}}\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(await run(body, { templateBody: custom })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
  it("should not accept a bare placeholder as required risk evidence", async () => {
    const custom =
      "Repository PR\n\n" +
      requiredTemplate +
      "## ⚠️ Risk [ Optional ]\n\n{{risk}}\n\n## 🧭 Test Plan [ Optional ]\n\n{{test_plan}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "Repository PR\n\n" +
      requiredBody +
      "## ⚠️ Risk [ Optional ]\n\n{{risk}}\n\n## 🧭 Test Plan [ Optional ]\n\nSpecific test plan.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    const scanned = await run(body, { templateBody: custom, zone: "yellow" });
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("missing specific evidence: ## ⚠️ Risk [ Optional ]"),
      ),
    ).toBe(true);
  });
  it("should not accept a formatted placeholder as summary evidence", async () => {
    const custom =
      "## 📌 Summary\n\n**Summary:** {{summary}}\n\n## 🎯 Goal\n\n{{goal}}\n\n## ✅ Requirements\n\n{{requirements}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "## 📌 Summary\n\n**Summary:** {{summary}}\n\n## 🎯 Goal\n\nMake intent explicit.\n\n## ✅ Requirements\n\n- Readers can identify observable behavior.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    const scanned = await run(body, { templateBody: custom });
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("missing specific evidence: ## 📌 Summary"),
      ),
    ).toBe(true);
  });
  it("should fall back to concrete preamble when the summary section is optional", async () => {
    const custom =
      "Repository PR\n\n{{summary}}\n\n## 📌 Summary [ Optional ]\n\n{{section_summary}}\n\n" +
      requiredTemplate +
      "## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "Repository PR\n\nConcrete preamble summary.\n\n" +
      requiredBody +
      "## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(await run(body, { templateBody: custom })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
  it("should not let a preserved placeholder mask process-only requirements", async () => {
    const custom =
      "Repository PR\n\n{{summary}}\n\n## 🎯 Goal\n\n{{goal}}\n\n## ✅ Requirements\n\n{{requirements}}\n\nAll unit tests must pass.\n\n## 🧵 Context\n\n{{context}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "Repository PR\n\nConcrete summary.\n\n## 🎯 Goal\n\nKeep the repository contract explicit.\n\n## ✅ Requirements\n\n{{requirements}}\n\nAll unit tests must pass.\n\n## 🧵 Context\n\nAuthors need deterministic evidence.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    const scanned = await run(body, { templateBody: custom });
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("generic process gates"),
      ),
    ).toBe(true);
  });
  it.each([
    "**Risk:** {{risk}}\n**Mitigation:** {{mitigation}}",
    "**Risk:** {{risk}} **Mitigation:** {{mitigation}}",
  ])("should not accept compound placeholders as risk evidence: %s", async (riskEvidence) => {
    const custom =
      "Repository PR\n\n" +
      requiredTemplate +
      `## ⚠️ Risk [ Optional ]\n\n${riskEvidence}\n\n## 🧭 Test Plan [ Optional ]\n\n{{test_plan}}\n\n## 🧪 Verification\n\n{{verification}}\n`;
    const body =
      "Repository PR\n\n" +
      requiredBody +
      `## ⚠️ Risk [ Optional ]\n\n${riskEvidence}\n\n## 🧭 Test Plan [ Optional ]\n\nSpecific test plan.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n`;
    const scanned = await run(body, { templateBody: custom, zone: "yellow" });
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes(
          "missing specific evidence: ## ⚠️ Risk [ Optional ]",
        ),
      ),
    ).toBe(true);
  });
  it("should accept a placeholder accompanied by specific risk prose", async () => {
    const custom =
      "Repository PR\n\n" +
      requiredTemplate +
      "## ⚠️ Risk [ Optional ]\n\n{{risk}}\n\n## 🧭 Test Plan [ Optional ]\n\n{{test_plan}}\n\n## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "Repository PR\n\n" +
      requiredBody +
      "## ⚠️ Risk [ Optional ]\n\n{{risk}} remains until the downstream cache expires.\n\n## 🧭 Test Plan [ Optional ]\n\nExercise the cache boundary.\n\n## 🧪 Verification\n\n- [x] Run the scanner.\n";
    expect(
      await run(body, { templateBody: custom, zone: "yellow" }),
    ).toMatchObject({ code: 0, result: { valid: true } });
  });
  it("should require repository-template comments to remain verbatim", async () => {
    const custom =
      "<!-- repository guidance -->\nRepository PR\n\n" +
      requiredTemplate +
      "## 🧪 Verification\n\n{{verification}}\n";
    const body =
      "Repository PR\n\n" +
      requiredBody +
      "## 🧪 Verification\n\n- [x] Run the scanner.\n";
    const scanned = await run(body, { templateBody: custom });
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("comments verbatim"),
      ),
    ).toBe(true);
  });
  it("should accept managed reviewer task markers and reject unrelated comments in a ready body", async () => {
    const body = message([
      "## 🧪 Verification",
      [
        "- [x] Run the PR message scanner.",
        "<!-- coding:reviewer-tasks:start -->",
        `<!-- coding:reviewer-tasks:revision head=${headOid} base=${baseOid} -->`,
        `- [ ] @reviewer reviews ${headOid.slice(0, 7)}`,
        `- [ ] @author approves ${headOid.slice(0, 7)}`,
        "<!-- coding:reviewer-tasks:end -->",
      ].join("\n"),
    ]);

    expect(await run(body)).toMatchObject({
      code: 0,
      result: { valid: true, violations: [] },
    });
    expect(await run(`${body}\n<!-- author guidance -->\n`)).toMatchObject({
      code: 1,
      result: {
        valid: false,
        violations: [{
          rule_id: "GIT-PR-02",
          message: "rendered body contains template guidance comments",
        }],
      },
    });
    expect(await run(`${body}\n<!-- coding:reviewer-tasks:revision head=${headOid} base=${baseOid} -->\n`)).toMatchObject({
      code: 1,
      result: {
        valid: false,
        violations: [{
          rule_id: "GIT-PR-02",
          message: "rendered body contains template guidance comments",
        }],
      },
    });
  });
  it("should accept managed tasks after a fenced heading within Verification", async () => {
    const body = message([
      "## 🧪 Verification",
      [
        "- [x] Run the PR message scanner.",
        "```markdown",
        "## Example",
        "```",
        "<!-- coding:reviewer-tasks:start -->",
        `<!-- coding:reviewer-tasks:revision head=${headOid} base=${baseOid} -->`,
        `- [ ] @reviewer reviews ${headOid.slice(0, 7)}`,
        `- [ ] @author approves ${headOid.slice(0, 7)}`,
        "<!-- coding:reviewer-tasks:end -->",
      ].join("\n"),
    ]);

    expect(await run(body)).toMatchObject({
      code: 0,
      result: { valid: true, violations: [] },
    });
  });

  it("should reject malformed or stale managed reviewer tasks", async () => {
    const valid = message([
      "## 🧪 Verification",
      [
        "- [x] Run the PR message scanner.",
        "<!-- coding:reviewer-tasks:start -->",
        `<!-- coding:reviewer-tasks:revision head=${headOid} base=${baseOid} -->`,
        `- [ ] @reviewer reviews ${headOid.slice(0, 7)}`,
        `- [ ] @author approves ${headOid.slice(0, 7)}`,
        "<!-- coding:reviewer-tasks:end -->",
      ].join("\n"),
    ]);
    for (const corrupt of [
      valid.replace("<!-- coding:reviewer-tasks:end -->", ""),
      valid.replace("@reviewer reviews", "@reviewer approve"),
      valid.replace(`reviews ${headOid.slice(0, 7)}`, `reviews ${"f".repeat(7)}`),
      valid.replace(`base=${baseOid}`, `base=${"f".repeat(40)}`),
    ]) {
      const scanned = await run(corrupt);
      expect(scanned.code).toBe(1);
      expect(scanned.result.violations).toEqual(expect.arrayContaining([
        expect.objectContaining({ rule_id: "GIT-PR-02" }),
      ]));
    }
  });
  it("should accept a draft red-zone message without reviewer tasks", async () => {
    const verificationEvidence = "- [x] Run the PR message scanner.";
    const body = message(
      ["## Risk", "A stale consumer can retain the former authority."],
      ["## Test plan", "Run scanner, contract, and documentation tests."],
      [
        "## 📐 Why This Size",
        "Rules, consumers, and tests move together because they share one authority.",
      ],
      ["## 🧪 Verification", verificationEvidence],
    );
    const scanned = await run(body, { zone: "red" });
    expect(scanned, JSON.stringify(scanned.result.violations)).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
  it("should treat placeholders inside inline and fenced code as literal content", async () => {
    const body = message(
      [
        "## 🛠️ Implementation",
        "Use `{{inline_value}}` or:\n```yaml\nvalue: {{fenced_value}}\n```",
      ],
      verification(),
    );
    expect(await run(body)).toMatchObject({ code: 0, result: { valid: true } });
  });
  it("should reject an indented unknown heading", async () => {
    const scanned = await run(
      message(["  ## Unknown", "Extra section."], verification()),
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("not owned"),
      ),
    ).toBe(true);
  });
  it("should reject punctuated generic required evidence: N/A.", async () => {
    const verificationEvidence = "- [x] Run the PR message scanner.";
    const scanned = await run(
      message(
        ["## Risk", "N/A."],
        ["## Test plan", "Exercise the named risk."],
        ["## 🧪 Verification", verificationEvidence],
      ),
      { zone: "yellow" },
    );
    expect(scanned.code).toBe(1);
    expect(
      scanned.result.violations.some(({ message }) =>
        message.includes("missing specific evidence: ## ⚠️ Risk"),
      ),
    ).toBe(true);
  });
  it("should match supplied generated paths against unquoted globs", async () => {
    const body = message(
      [
        "## 🏭 Generated Files",
        "sdk/*.ts is generated from schema/openapi.yaml.",
      ],
      verification(),
    );
    expect(await run(body, { generated: ["sdk/client.ts"] })).toMatchObject({
      code: 0,
      result: { valid: true },
    });
  });
});
