/** one message as `session.context` returns it; the adapter reads only identity and kind */
export interface FakeSessionMessage {
  readonly id: string;
  readonly type: string;
}

/** a synthetic message the adapter admitted through `session.synthetic` */
export interface FakeSyntheticInput {
  readonly description?: string | null;
  readonly id?: string | null;
  readonly metadata?: Record<string, unknown>;
  readonly sessionID: string;
  readonly text: string;
}

/** an MCP server entry as the host's editor holds it */
export type FakeServerConfig = Record<string, unknown>;

/** a skill as the host's skill editor holds it */
export interface FakeSkill {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly path: string;
  readonly content: string;
}

/** how a command is invoked, as the host passes it to `execute` */
export interface FakeCommandInvocation {
  readonly sessionID: string;
  readonly prompt: { readonly text: string };
  readonly delivery: "steer" | "queue";
}

/** a command as the host's command editor holds it */
export interface FakeCommandDefinition {
  readonly name: string;
  readonly description?: string;
  readonly execute: (input: FakeCommandInvocation) => Promise<void>;
}

/** a host event delivered to `event.subscribe` iterators */
export interface FakeEvent {
  readonly data: Record<string, unknown>;
  readonly type: string;
}

/** seeds the host state a fake OpenCode V2 plugin context answers from */
export interface FakeOpenCodeContextParams {
  /** the location directory the plugin was set up for */
  readonly directory: string;
  /** the location's project directory, defaulting to the directory */
  readonly projectDirectory?: string;
  /** known sessions; a child names its parent, and an unknown session fails lookup */
  readonly sessions?: Readonly<Record<string, { readonly parentID?: string }>>;
  /** each session's transcript as `session.context` returns it */
  readonly messages?: Readonly<Record<string, readonly FakeSessionMessage[]>>;
  /** MCP servers already configured by the user or project */
  readonly mcp?: Readonly<Record<string, FakeServerConfig>>;
  /** whether an admitted synthetic message appears in the transcript under the id it was admitted with, defaulting to true */
  readonly echoSynthetic?: boolean;
  /** skills already registered by the host or another plugin */
  readonly skills?: readonly FakeSkill[];
  /** commands already registered by the host or another plugin */
  readonly commands?: readonly FakeCommandDefinition[];
  /** the plugin options the host passes to setup */
  readonly options?: Readonly<Record<string, unknown>>;
}

type Callback = (input: never) => Promise<void> | void;

/** a fake OpenCode V2 plugin context and the handles a spec drives it through */
export interface FakeOpenCodeContext {
  /** the object passed to a plugin's `setup` */
  readonly context: Record<string, unknown>;
  /** every admitted synthetic message, including idempotent repeats */
  readonly synthetic: FakeSyntheticInput[];
  /** registered hook names as `<domain>:<hook>`, in registration order */
  readonly registered: () => readonly string[];
  /** runs a registered hook callback with the given input, as the host does */
  readonly invoke: (domain: string, name: string, input: unknown) => Promise<void>;
  /** runs every MCP transform over the seeded servers and returns the resulting configuration */
  readonly configureMcp: () => Record<string, FakeServerConfig>;
  /** runs every skill transform over the seeded skills, as the host does at setup and reload, and returns the result by id */
  readonly configureSkills: () => Record<string, FakeSkill>;
  /** runs every command transform over the seeded commands, as the host does at setup and reload, and returns the result by name */
  readonly configureCommands: () => Record<string, FakeCommandDefinition>;
  /** runs a configured command as the host's command endpoint does */
  readonly runCommand: (name: string, input: FakeCommandInvocation) => Promise<void>;
  /** delivers an event to every open subscription whose type filter admits it */
  readonly emit: (event: FakeEvent) => void;
  /** ends every open subscription with an error, as a failing host event stream does */
  readonly failSubscriptions: (error: Error) => void;
  /** counts the event subscriptions still open */
  readonly openSubscriptions: () => number;
  /** appends a message to a session transcript, as a new user turn or admitted input does */
  readonly appendMessage: (sessionID: string, message: FakeSessionMessage) => void;
  /** replaces a session transcript, as compaction does */
  readonly replaceMessages: (sessionID: string, messages: readonly FakeSessionMessage[]) => void;
}

/**
 * creates a fake OpenCode V2 plugin context shaped after `@opencode/plugin` 2.5.1
 *
 * hooks and transforms are captured rather than run; a spec fires them with
 * `invoke` and `configureMcp` in the order the host would
 * @param params seeded host state
 * @returns the context and its driving handles
 */
export function createFakeOpenCodeContext(params: FakeOpenCodeContextParams): FakeOpenCodeContext {
  const hooks = new Map<string, Callback>();
  const order: string[] = [];
  const transforms: ((editor: unknown) => void)[] = [];
  const transcripts = new Map(Object.entries(params.messages ?? {}).map(([id, messages]) => [id, [...messages]]));
  const synthetic: FakeSyntheticInput[] = [];
  const subscribers = new Set<{ readonly fail: (error: Error) => void; readonly push: (event: FakeEvent) => void; readonly types?: readonly string[] }>();

  const register = (domain: string) => async (name: string, callback: Callback): Promise<{ dispose: () => Promise<void> }> => {
    const key = `${domain}:${name}`;
    hooks.set(key, callback);
    order.push(key);
    return { dispose: async () => { hooks.delete(key); } };
  };
  const appendMessage = (sessionID: string, message: FakeSessionMessage): void => {
    transcripts.set(sessionID, [...(transcripts.get(sessionID) ?? []), message]);
  };

  const skillTransforms: ((editor: unknown) => void)[] = [];
  const commandTransforms: ((editor: unknown) => void)[] = [];
  // the host answers `list` from what its transforms last produced, with its own entries seeded
  let appliedSkills = new Map((params.skills ?? []).map((skill) => [skill.id, skill] as const));
  let appliedCommands = new Map((params.commands ?? []).map((command) => [command.name, command] as const));
  const location = { directory: params.directory };
  // a throw inside a transform kills the plugin's registrations in the host: its hooks and contributions are gone and its hook callbacks never run
  let failed = false;
  const failPlugin = (): void => {
    failed = true;
    hooks.clear();
    order.length = 0;
    transforms.length = 0;
    skillTransforms.length = 0;
    commandTransforms.length = 0;
    appliedSkills = new Map((params.skills ?? []).map((skill) => [skill.id, skill] as const));
    appliedCommands = new Map((params.commands ?? []).map((command) => [command.name, command] as const));
  };
  const runTransforms = (list: readonly ((editor: unknown) => void)[], editor: unknown): void => {
    try {
      for (const transform of list) transform(editor);
    } catch (error) {
      failPlugin();
      throw error;
    }
  };

  const context = {
    options: params.options ?? {},
    skill: {
      list: async () => ({ location, data: [...appliedSkills.values()] }),
      transform: async (callback: (editor: unknown) => void) => { skillTransforms.push(callback); return { dispose: async () => {} }; },
    },
    command: {
      list: async () => ({ location, data: [...appliedCommands.values()].map(({ name, description }) => ({ name, description })) }),
      transform: async (callback: (editor: unknown) => void) => { commandTransforms.push(callback); return { dispose: async () => {} }; },
    },
    location: {
      directory: params.directory,
      project: { id: "project", directory: params.projectDirectory ?? params.directory, canonical: params.projectDirectory ?? params.directory },
    },
    mcp: { transform: async (callback: (editor: unknown) => void) => { transforms.push(callback); return { dispose: async () => {} }; } },
    permission: { hook: register("permission") },
    tool: { hook: register("tool") },
    session: {
      hook: register("session"),
      get: async ({ sessionID }: { sessionID: string }) => {
        const session = params.sessions?.[sessionID];
        if (session === undefined) throw new Error(`Session not found: ${sessionID}`);
        return { id: sessionID, ...session };
      },
      context: async ({ sessionID }: { sessionID: string }) => transcripts.get(sessionID) ?? [],
      synthetic: async (input: FakeSyntheticInput) => {
        synthetic.push(input);
        const id = input.id ?? `msg_synthetic_${synthetic.length}`;
        // the host returns the original item for a repeated id instead of adding a second one
        if (params.echoSynthetic !== false && !(transcripts.get(input.sessionID) ?? []).some((message) => message.id === id)) {
          appendMessage(input.sessionID, { id, type: "synthetic" });
        }
        return { id, sessionID: input.sessionID, type: "synthetic" };
      },
    },
    event: {
      subscribe: ({ signal, types }: { signal?: AbortSignal; types?: readonly string[] }) => ({
        async *[Symbol.asyncIterator]() {
          const queue: FakeEvent[] = [];
          const failures: Error[] = [];
          let wake: (() => void) | undefined;
          const subscriber = {
            fail: (error: Error) => { failures.push(error); wake?.(); },
            push: (event: FakeEvent) => { queue.push(event); wake?.(); },
            types,
          };
          subscribers.add(subscriber);
          signal?.addEventListener("abort", () => wake?.());
          try {
            while (!signal?.aborted) {
              const failure = failures.shift();
              if (failure !== undefined) throw failure;
              const event = queue.shift();
              if (event !== undefined) {
                yield event;
                continue;
              }
              await new Promise<void>((resolve) => { wake = resolve; });
            }
          } finally {
            subscribers.delete(subscriber);
          }
        },
      }),
    },
  };

  return {
    context,
    synthetic,
    registered: () => [...order],
    invoke: async (domain, name, input) => {
      if (failed) return;
      const callback = hooks.get(`${domain}:${name}`);
      if (callback === undefined) throw new Error(`no ${domain} ${name} hook registered`);
      await callback(input as never);
    },
    configureMcp: () => {
      const servers = new Map(Object.entries(params.mcp ?? {}));
      const editor = {
        get: (name: string) => servers.get(name),
        list: () => [...servers.entries()],
        set: (name: string, config: FakeServerConfig) => { servers.set(name, config); },
      };
      runTransforms(transforms, editor);
      return Object.fromEntries(servers);
    },
    configureSkills: () => {
      const skills = new Map((params.skills ?? []).map((skill) => [skill.id, skill] as const));
      const editor = {
        list: () => [...skills.values()],
        get: (id: string) => skills.get(id),
        // the host replaces a skill added under an id it already holds, without an error
        add: (skill: FakeSkill) => { skills.set(skill.id, skill); },
        update: (id: string, update: (skill: { -readonly [Key in keyof FakeSkill]: FakeSkill[Key] }) => void) => {
          const held = skills.get(id);
          if (held === undefined) return;
          const copy = { ...held };
          update(copy);
          skills.set(id, copy);
        },
        remove: (id: string) => { skills.delete(id); },
      };
      runTransforms(skillTransforms, editor);
      appliedSkills = skills;
      return Object.fromEntries(skills);
    },
    configureCommands: () => {
      const commands = new Map((params.commands ?? []).map((command) => [command.name, command] as const));
      const editor = { add: (command: FakeCommandDefinition) => { commands.set(command.name, command); } };
      runTransforms(commandTransforms, editor);
      appliedCommands = commands;
      return Object.fromEntries(commands);
    },
    runCommand: async (name, input) => {
      const command = appliedCommands.get(name);
      if (command === undefined) throw new Error(`no command ${name} configured`);
      await command.execute(input);
    },
    emit: (event) => {
      for (const subscriber of subscribers) {
        if (subscriber.types === undefined || subscriber.types.includes(event.type)) subscriber.push(event);
      }
    },
    failSubscriptions: (error) => {
      for (const subscriber of subscribers) subscriber.fail(error);
    },
    openSubscriptions: () => subscribers.size,
    appendMessage,
    replaceMessages: (sessionID, messages) => {
      transcripts.set(sessionID, [...messages]);
    },
  };
}
