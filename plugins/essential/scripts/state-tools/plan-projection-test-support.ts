/** the sections of an approved plan, in the order `directions/plan.md` fixes, each with its emoji heading */
const SECTIONS: readonly (readonly [name: string, heading: string])[] = [
  ["goal", "### 🎯 Goal"],
  ["context", "### 🧭 Context"],
  ["requirements", "### 📋 Requirements"],
  ["boundary", "### 🚧 Boundary"],
  ["out of scope", "### ✂️ Out of Scope"],
  ["working environment", "### 📍 Working environment"],
  ["tasks", "### 🗂️ Tasks"],
  ["direction", "### 🛠️ Direction"],
];

/** what a test varies in the plan */
export interface PlanOptions {
  /** a canonical section to leave out, by lowercase name */
  readonly without?: string;
  /** the Delivery role of the new task row */
  readonly role?: string;
  /** the Status of the new task row */
  readonly status?: string;
  /** the ID cell of the new task row */
  readonly id?: string;
  /** replaces the whole Tasks section body */
  readonly tasks?: string;
  /** replaces the Working environment body */
  readonly environment?: string;
  /** swaps the named section with the one after it, so the plan is out of order */
  readonly swap?: string;
}

/**
 * an approved plan for the approved-hook stream: it keeps the fixture's criterion, scope entries, and finished task, and adds a requirement and a task
 * @param options what to vary
 * @returns the plan text
 */
export function approvedPlan(options: PlanOptions = {}): string {
  const bodies: Record<string, string> = {
    goal: "Ship the approved hook so every plan saves three valid projections.",
    context: "- **Current state** — The contract task is done; the projection task is next.\n- **Assumptions** — None.",
    requirements: "- Every document kind validates.\n- Every plan builds three valid projections.",
    boundary: "- The executable contract.",
    "out of scope": "- The codec and renderer.",
    "working environment": options.environment ?? "Working directory: /Users/example/workspace, a jj workspace.",
    tasks:
      options.tasks ??
      [
        "#### IMPLEMENTATION",
        "",
        "| ID | Description | Status | Delivery role | Agent | Model | Effort | Review | Change |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        "| LFE | Define the contract. | done | Tech lead | tech-lead | opus | high | 🐞 | unchanged |",
        `| ${options.id ?? "HKE"} | Build the projections from the plan. | ${options.status ?? "planned"} | ${options.role ?? "Generalist engineer"} | Leo | sonnet | medium | 🧪 🐞 | new |`,
        "",
        "#### Declare reviews",
        "",
        "| Code | Checks | Area |",
        "| --- | --- | --- |",
        "| 🐞 | Correctness | `correctness` |",
      ].join("\n"),
    direction: "Build HKE after LFE and verify each projection through the codec.",
  };
  const order = SECTIONS.map(([name]) => name);

  if (options.swap !== undefined) {
    const at = order.indexOf(options.swap);

    [order[at], order[at + 1]] = [order[at + 1] as string, order[at] as string];
  }

  const text = order
    .filter((name) => name !== options.without)
    .map((name) => `${SECTIONS.find(([candidate]) => candidate === name)?.[1]}\n\n${bodies[name]}`)
    .join("\n\n");

  return `# Approved hook\n\n${text}\n`;
}
