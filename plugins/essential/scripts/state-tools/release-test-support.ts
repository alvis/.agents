import { edit } from "../state-codec/test-support.ts";

const TASKS = [
  ":: state:task {status: planned, summary: Release the contract, targets: [], dependsOn: [task-LFE], required: true, acceptance: [], owner: {role: Tech lead, agent: tech-lead}} #task-REL",
  "  The release.",
  "",
  ":: state:task {status: planned, summary: Write the release notes, targets: [docs/release.md], dependsOn: [], required: true, acceptance: [goal.mdcx#sc-1], owner: {role: Writer, agent: tech-writer}} #task-REL01",
  "  Notes for the release.",
  "",
  ":: state:task {status: planned, summary: Tag the release, targets: [], dependsOn: [task-REL01], required: true, acceptance: [goal.mdcx#sc-1], owner: {role: Release manager, agent: devops}} #task-REL02",
  "  Acceptance: the tag points at the merged commit.",
  "",
  ":: state:task {status: planned, summary: Publish the changelog, targets: [CHANGELOG.md], dependsOn: [task-REL], required: true, acceptance: [], owner: {role: Tech lead, agent: tech-lead}} #task-CDR",
  "  The changelog.",
  "",
].join("\n");

/**
 * the example stream reopened at phase working, holding the release tasks
 * @returns its source
 */
export function workingStream(): string {
  return edit("stream", "phase: completed", "phase: working")
    .replace(":: state:note {topic: decision", `${TASKS}\n:: state:note {topic: decision`)
    .replace(/\n:: state:submission[\s\S]*$/, "\n");
}
