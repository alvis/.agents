import { z } from "zod@4.6.7";

import { document, entity, preamble, root } from "./definition.ts";
import { Evidence, header, traced, Validity } from "./provenance.ts";
import {
  CalendarDate,
  CapabilityId,
  DocumentLink,
  Phase,
  REF,
  Slug,
  Statement,
  TaskRef,
  Text,
  Timestamp,
  Uri,
  Url,
} from "./scalars.ts";

/** a durable `docs/` link or a capability reference in the overview */
export const DocumentationEntry = z.union([
  z.strictObject({ title: Text, path: Uri }),
  z.strictObject({
    capability: CapabilityId,
    pendingPublication: z.boolean().optional(),
  }),
]);

/** live-stream index and the user's waiting questions */
export const overview = document("state:overview", ["overview.mdcx"], {
  "state:overview": root(
    z.strictObject({
      ...header,
      updated: Timestamp,
      stateSystems: z.strictObject({
        documentation: z.literal("configured"),
        operational: z.literal("configured"),
        externalSpecification: z.enum(["configured", "none", "pending"]),
      }),
    }),
    ["state:preamble", "state:stream-row", "state:awaiting", "state:landed"],
  ),
  "state:preamble": preamble,
  "state:stream-row": entity(
    REF.stream,
    z.strictObject({
      ...traced,
      phase: Phase,
      blockedOn: Statement.optional(),
      lastProgress: CalendarDate.optional(),
      headline: Text,
      // one imperative sentence: references/overviews.md gives the 200-character budget its reason
      nextAction: Text.max(200),
      state: DocumentLink,
      location: z
        .strictObject({
          path: z.string().startsWith("/"),
          tree: z.enum(["git", "jj"]),
        })
        .optional(),
      documentations: z.array(DocumentationEntry).optional(),
    }),
  ),
  "state:awaiting": entity(
    REF.prefixed("awaiting"),
    z.strictObject({
      ...traced,
      question: DocumentLink,
      waitingSince: Timestamp,
    }),
  ),
  "state:landed": entity(
    REF.prefixed("landed"),
    z.strictObject({ ...traced, entry: DocumentLink }),
  ),
});

/** how a stream left live work: it landed, or it was parked unfinished; absent means `completed` */
const Outcome = z.enum(["completed", "parked"]);

/** complete domain-grouped history of every stream in `archive/` */
export const journals = document("state:journals", ["journals.mdcx"], {
  "state:journals": root(z.strictObject({ ...header }), [
    "state:journal-entry",
  ]),
  "state:journal-entry": entity(
    REF.journalEntry,
    z.strictObject({
      ...traced,
      domain: Slug,
      completed: Timestamp,
      outcome: Outcome.optional(),
      path: DocumentLink,
      summary: Text,
    }),
  ),
});

/** one completed or parked stream's retrospective, named `<date>-<work-id>` under its domain */
export const retrospective = document(
  "state:retrospective",
  ["journals/*/*.mdcx"],
  {
    "state:retrospective": root(
      z.strictObject({
        ...header,
        workId: Slug,
        domain: Slug,
        started: CalendarDate,
        completed: Timestamp,
        outcome: Outcome.optional(),
        summary: Text,
      }),
      [],
    ),
  },
);

/** dated, re-measurable repository claims */
export const environment = document("state:environment", ["environment.mdcx"], {
  "state:environment": root(z.strictObject({ ...header }), ["state:claim"]),
  "state:claim": entity(
    REF.prefixed("env"),
    z.strictObject({
      ...traced,
      statement: Text,
      observedAt: Timestamp,
      evidence: z.array(Evidence).nonempty(),
      validity: Validity.optional(),
    }),
  ),
});

/** symptom, cause, and what to do instead */
export const traps = document("state:traps", ["traps.mdcx"], {
  "state:traps": root(z.strictObject({ ...header }), ["state:trap"]),
  "state:trap": entity(
    REF.prefixed("trap"),
    z.strictObject({
      ...traced,
      symptom: Text,
      cause: Text,
      action: Text,
      verifiedAt: Timestamp,
      evidence: z.array(Evidence).nonempty(),
      validity: Validity.optional(),
    }),
  ),
});

/** index whose rows link to their items */
export const backlogs = document("state:backlogs", ["backlogs.mdcx"], {
  "state:backlogs": root(z.strictObject({ ...header }), ["state:backlog-row"]),
  "state:backlog-row": entity(
    REF.backlog,
    z.strictObject({ ...traced, path: DocumentLink }),
  ),
});

const backlogItem = {
  ...header,
  number: z.int().positive(),
  title: Text,
  summary: Text,
  found: Timestamp,
  source: Slug,
  owner: Statement,
};

const BacklogStatus = z.enum(["open", "filed", "adopted", "dropped"]);

/** one deferred finding and its history, named `backlog-<n>-<slug>` */
export const backlog = document("state:backlog", ["backlogs/backlog-*.mdcx"], {
  "state:backlog": root(
    z.discriminatedUnion("status", [
      z.strictObject({
        ...backlogItem,
        status: BacklogStatus.extract(["open", "dropped"]),
        tracker: Url.optional(),
      }),
      z.strictObject({
        ...backlogItem,
        status: z.literal("filed"),
        tracker: Url,
      }),
      z.strictObject({
        ...backlogItem,
        status: z.literal("adopted"),
        tracker: Url.optional(),
        adoptedBy: z.strictObject({
          workId: Slug,
          tasks: z.array(TaskRef).nonempty(),
        }),
      }),
    ]),
    ["state:backlog-event"],
  ),
  "state:backlog-event": entity(
    REF.history,
    z.strictObject({
      ...traced,
      at: Timestamp,
      status: BacklogStatus,
      reason: Text,
    }),
  ),
});

const Lesson = z.strictObject({
  ...traced,
  evidence: Text,
  lastVerified: CalendarDate,
});

/** one agent's durable, evidenced lessons */
export const memory = document("state:memory", ["memories/*/MEMORY.mdcx"], {
  "state:memory": root(z.strictObject({ ...header, agent: Slug }), [
    "state:fact",
    "state:lesson",
    "state:watchpoint",
    "state:memory-link",
  ]),
  "state:fact": entity(
    REF.prefixed("fact"),
    z.strictObject({
      ...traced,
      evidence: Text,
      lastVerified: CalendarDate,
      appliesTo: Text,
    }),
  ),
  "state:lesson": entity(REF.prefixed("lesson"), Lesson),
  "state:watchpoint": entity(REF.prefixed("watch"), Lesson),
  "state:memory-link": entity(
    REF.prefixed("link"),
    z.strictObject({
      ...traced,
      category: z.enum(["topic", "archive"]),
      path: Uri,
    }),
  ),
});
