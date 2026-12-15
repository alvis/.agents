/** @import { Plugin } from "@opencode/plugin" */
/** @import { MCPEditor } from "@opencode/plugin/dist/promise/mcp.js" */
/** @import { PermissionEvaluation } from "@opencode/plugin/dist/promise/permission.js" */
/** @import { SessionContext, SessionIdle, SessionPrompt } from "@opencode/plugin/dist/promise/session.js" */
/** @import { ToolHooks } from "@opencode/plugin/dist/promise/tool.js" */
/** @import { PluginFileReader } from "./plugin-files.js" */
/** @import { PluginModel } from "./plugin-selection.js" */
import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { findCopiedOpenCodeInstalls, openCodeConfigDirectory } from "../../plugins/essential/scripts/opencode-entry.ts"
import { createPluginFileReader } from "./plugin-files.js"
import { loadPlugins } from "./plugin-selection.js"
import { loadSkills, registerSkills } from "./plugin-skills.js"

const enforcementModes = ["after", "before", "context", "domain", "prompt", "stop", "unavailable"]
// every file under a domain plugin's hooks/ that the domain runtime reads, which is the plugin's policy and the three payloads
const domainPluginFiles = ["context.json", "ALLAGENT.md", "MAINAGENT.md", "SUBAGENT.md"]
const sourceEvents = ["PostToolUse", "PreToolUse", "SessionStart", "Stop", "SubagentStart", "UserPromptSubmit"]
// OpenCode V2 renamed these tool input fields; guards read the canonical Claude-shaped names
const canonicalToolFields = {
  edit: { path: "file_path" },
  read: { path: "file_path" },
  skill: { id: "name" },
  subagent: { agent: "subagent_type", sessionID: "task_id" },
  write: { path: "file_path" },
}

/**
 * OpenCode V2 plugin entry for the marketplace checkout this file sits in; `Plugin.define` is identity, so the plain object needs no npm import
 * @type {Plugin.Plugin}
 */
export default createPlugin(resolve(dirname(fileURLToPath(import.meta.url)), "../.."))

/**
 * creates the plugin bound to one marketplace checkout; the host loads only the default export
 * @param {string} repoRoot the marketplace checkout holding `plugins/`
 * @returns {Plugin.Plugin} the plugin whose setup loads that checkout's plugins in place
 */
export function createPlugin(repoRoot) {
  return { id: "alvis-marketplace", setup: (context) => setup(repoRoot, context) }
}

/**
 * registers the selected plugins' hooks against one OpenCode location
 * @param {string} repoRoot the marketplace checkout holding `plugins/`
 * @param {Plugin.Context} context the host plugin context
 * @returns {Promise<Plugin.Cleanup>} cleanup ending the session-event subscription
 */
async function setup(repoRoot, context) {
  const contract = await readContract(repoRoot)
  const directory = context.location.directory
  const log = createLogger(contract.manager)
  // the same finder as the installer's refusal, which checks only the user config folder; the adapter also checks the project's `.opencode`
  const copies = findCopiedOpenCodeInstalls([openCodeConfigDirectory(), join(context.location.project.directory, ".opencode")])
  if (copies.length > 0) {
    // the host refuses a second plugin with this id, and a copy's own adapter would double every hook, so nothing registers beside a copy
    log("warn", "stood down because a copied Alvis OpenCode install exists; remove these paths to load from the checkout", {
      directory,
      remove: copies.flatMap(({ paths }) => paths),
      check: copies.flatMap(({ unlisted }) => unlisted),
    })
    return () => {}
  }
  const reader = createPluginFileReader(repoRoot)
  const plugins = await loadPlugins({ contract, reader, repoRoot, requested: context.options?.plugins })
  for (const plugin of plugins) for (const receipt of plugin.hooks) validateHookReceipt(receipt, plugin)
  // every file a receipt names must read now, so an unreadable or escaping one refuses setup instead of failing a later call
  const resources = new Set(plugins.flatMap((plugin) => plugin.hooks.flatMap(receiptResources)))
  await Promise.all([...resources].map((resource) => reader.read(resource)))
  const adapter = createAdapter({ context, contract, directory, log, plugins, reader, repoRoot })
  await adapter.preflightDomainResources()
  const modelContextProtocolServers = await readModelContextProtocolServers(reader, plugins, contract.opencode_mcp_environment)
  // skills and commands register first: a name collision refuses setup before any hook is live
  const skillRegistrations = await registerSkills({ context, skills: await loadSkills({ plugins, reader }) })
  const registrations = await Promise.all([
    ...skillRegistrations,
    context.mcp.transform((editor) => addModelContextProtocolServers(editor, modelContextProtocolServers, log)),
    context.session.hook("context", adapter.injectContext),
    context.session.hook("prompt", adapter.submitPrompt),
    context.tool.hook("execute.before", adapter.guardToolCall),
    context.tool.hook("execute.after", adapter.reviewToolResult),
    context.permission.hook("evaluate", adapter.evaluatePermission),
    context.session.hook("experimental.idle", adapter.enforceStop),
  ])
  const subscription = new AbortController()
  void adapter.retireDeletedSessions(subscription.signal)
  log("info", "registered hooks", { directory, plugins: plugins.map((plugin) => plugin.name), registrations: registrations.length })
  return () => {
    subscription.abort()
    adapter.clear()
  }
}

/**
 * binds hook handlers to the loaded plugins and one location
 * @param {{ context: Plugin.Context, contract: Record<string, any>, directory: string, log: Logger, plugins: PluginModel[], reader: PluginFileReader, repoRoot: string }} params adapter inputs
 * @returns the hook handlers and their state reset
 */
function createAdapter({ context, contract, directory, log, plugins, reader, repoRoot }) {
  const hookBindings = plugins.flatMap((plugin) => plugin.hooks.map((receipt) => ({ plugin, receipt })))
  const domainRuntimeResource = resolveDomainRuntimeResource(hookBindings)
  const domainPlugins = plugins.filter((plugin) => plugin.hooks.some((receipt) => receipt.enforcement_mode === "domain"))
  // one deduplicated note set per session, reset by each prompt so hook output lasts exactly one turn
  const turnNotes = new Map()
  const transientDomainReceipts = new Map()
  const permissionActions = new Set(hookBindings.flatMap(({ receipt }) => receipt.permission_actions))
  // each session's guarded calls of a permission-gated tool, by call id, until the call finishes
  const guardedCalls = new Map()
  // each session's current Stop episode, held in memory so a drifting transcript cannot admit a second correction in one turn
  const stopEpisodes = new Map()
  // the domain runtime hashes each payload and policy into the receipt it keeps under this identity, so an edit refreshes delivery
  // without the identity changing; a changing identity would discard the domains the session has already activated
  const domainIdentity = (sessionID, audience) => ["opencode", sessionID, repoRoot, directory, audience]
  const audienceOf = (sessionID) => resolveSessionAudience(context.session, sessionID)
  const run = (plugin, receipt, input) => runHookReceipt(reader, plugin, receipt, input, directory)
  // a V2 shell call may name its own working directory, which the host resolves against the location
  const workingDirectoryOf = (toolInput) => isRecord(toolInput) && typeof toolInput.cwd === "string" ? resolve(directory, toolInput.cwd) : directory

  const forgetSession = (sessionID) => {
    turnNotes.delete(sessionID)
    guardedCalls.delete(sessionID)
    stopEpisodes.delete(sessionID)
  }

  const addTurnNote = (sessionID, note) => {
    if (note === "") return
    const notes = turnNotes.get(sessionID) ?? new Set()
    notes.add(note)
    turnNotes.set(sessionID, notes)
  }

  const domainRuntime = async () => {
    const runtime = await reader.read(domainRuntimeResource)
    return import(pathToFileURL(runtime.path).href)
  }

  // the domain runtime reads each domain plugin's policy and every payload itself, with no regard for which ones a receipt names, so
  // each is read through the contained reader first and an unreadable or escaping one refuses; an absent payload is simply not delivered
  const preflightDomainResources = async () => {
    if (domainPlugins.length === 0) return
    await Promise.all([
      reader.read(domainRuntimeResource),
      ...domainPlugins.flatMap((plugin) => domainPluginFiles.map((file) => reader.readIfPresent(`${plugin.name}/hooks/${file}`))),
    ])
  }

  const domainContext = async (sessionID, evidence, reconstruct) => {
    if (domainPlugins.length === 0) return ""
    let audience
    try {
      audience = await audienceOf(sessionID)
    } catch (error) {
      log("warn", "could not resolve domain audience", { error: /** @type {Error} */ (error).message, sessionID })
      return ""
    }
    await preflightDomainResources()
    const { resolveDomainContext, readDomainReceipt, writeDomainReceipt } = await domainRuntime()
    const identity = domainIdentity(sessionID, audience)
    const receiptKey = JSON.stringify(identity)
    const transientReceipt = transientDomainReceipts.get(receiptKey)
    const result = resolveDomainContext({
      plugins: domainPlugins.map((plugin) => ({ name: plugin.name, path: plugin.root })),
      audience: audience === "root" ? "main" : "subagent",
      cwd: directory,
      evidence,
      receipt: transientReceipt ?? readDomainReceipt(identity),
      reconstruct,
    })
    if (!reconstruct) {
      if (writeDomainReceipt(identity, result.receipt)) transientDomainReceipts.delete(receiptKey)
      else transientDomainReceipts.set(receiptKey, result.receipt)
      return result.context
    }
    // recover already acknowledged state; reconstructed content does not advance delivery hashes
    if (transientReceipt && writeDomainReceipt(identity, transientReceipt)) transientDomainReceipts.delete(receiptKey)
    return result.context
  }

  const bindingsFor = async (enforcementMode, sessionID, matches) => {
    const matching = hookBindings.filter(({ receipt }) => receipt.enforcement_mode === enforcementMode && matches(receipt))
    // a receipt for both audiences needs no session lookup
    if (matching.every(({ receipt }) => receipt.audiences.length === 2)) return matching
    let audience
    try {
      audience = await audienceOf(sessionID)
    } catch (error) {
      log("warn", "could not resolve hook audience", { error: /** @type {Error} */ (error).message, sessionID })
      return matching.filter(({ receipt }) => receipt.audiences.length === 2)
    }
    return matching.filter(({ receipt }) => receipt.audiences.includes(audience))
  }

  return {
    preflightDomainResources,

    clear() {
      turnNotes.clear()
      transientDomainReceipts.clear()
      guardedCalls.clear()
      stopEpisodes.clear()
    },

    /** @param {SessionContext} request model request receiving the system context */
    async injectContext(request) {
      const system = await buildSystemContext({ audienceOf, contract, directory, log, plugins, reader, repoRoot, sessionID: request.sessionID })
      request.system.push({ type: "text", text: system })
      const activeContext = await domainContext(request.sessionID, {}, true)
      if (activeContext) request.system.push({ type: "text", text: activeContext })
      const notes = turnNotes.get(request.sessionID)
      if (notes !== undefined && notes.size > 0) {
        request.system.push({ type: "text", text: ["## Alvis hook notes for this turn", "", ...notes].join("\n\n") })
      }
    },

    /** @param {SessionPrompt} submission user prompt entering the session */
    async submitPrompt(submission) {
      const prompt = submission.prompt.text
      turnNotes.delete(submission.sessionID)
      await domainContext(submission.sessionID, { prompt }, false)
      for (const { plugin, receipt } of hookBindings.filter(({ receipt }) => receipt.enforcement_mode === "prompt")) {
        const result = await run(plugin, receipt, {
          approval_origin: "opencode",
          approval_reference: `session:${submission.sessionID}:message:${submission.messageID}`,
          hook_event_name: "UserPromptSubmit",
          prompt,
          session_id: submission.sessionID,
        })
        addTurnNote(submission.sessionID, parseHookOutput(result, "prompt").context)
      }
    },

    /** @param {ToolHooks["execute.before"]} call tool call about to execute */
    async guardToolCall(call) {
      const toolInput = canonicalToolInput(call.tool, call.input)
      const bindings = await bindingsFor("before", call.sessionID, (receipt) => receipt.tool_aliases.includes(call.tool))
      for (const { plugin, receipt } of bindings) {
        const result = await run(plugin, receipt, {
          cwd: workingDirectoryOf(toolInput),
          hook_event_name: "PreToolUse",
          session_id: call.sessionID,
          tool_input: toolInput,
          tool_name: call.tool,
        })
        addTurnNote(call.sessionID, parseHookOutput(result, call.tool).advice)
      }
      const activatedContext = await domainContext(call.sessionID, { tool_name: call.tool, tool_input: toolInput }, false)
      if (activatedContext) throw new Error(`${activatedContext}\n\nRead and follow this domain context before retrying the operation.`)
      if (permissionActions.has(call.tool)) {
        const calls = guardedCalls.get(call.sessionID) ?? new Map()
        calls.set(call.id, { tool: call.tool, toolInput })
        guardedCalls.set(call.sessionID, calls)
      }
    },

    /** @param {ToolHooks["execute.after"]} call finished tool call */
    async reviewToolResult(call) {
      guardedCalls.get(call.sessionID)?.delete(call.id)
      // native PostToolUse runs only after a successful tool call
      if (call.status !== "completed") return
      const toolOutput = isRecord(call.result.output) ? call.result.output : {}
      const exitCode = toolOutput.exitCode
      const bindings = await bindingsFor("after", call.sessionID, (receipt) => receipt.tool_aliases.includes(call.tool))
      for (const { plugin, receipt } of bindings) {
        const result = await run(plugin, receipt, {
          cwd: workingDirectoryOf(call.input),
          exit_code: exitCode,
          hook_event_name: "PostToolUse",
          session_id: call.sessionID,
          tool_input: canonicalToolInput(call.tool, call.input),
          tool_name: call.tool,
          tool_output: { ...toolOutput, exit_code: exitCode },
        })
        addTurnNote(call.sessionID, parseHookOutput(result, call.tool).advice)
      }
    },

    /** @param {PermissionEvaluation} evaluation pending allow or ask decision */
    async evaluatePermission(evaluation) {
      const bindings = await bindingsFor("before", evaluation.sessionID, (receipt) => receipt.permission_actions.includes(evaluation.action))
      const source = evaluation.source
      const call = source?.type === "tool" ? guardedCalls.get(evaluation.sessionID)?.get(source.id) : undefined
      // the host scans a command into simple commands without their `cd` or wrapper, which the gates read to judge it, so a
      // call the tool hook saw is gated whole; this point still runs every gate itself, and gates each scanned command alone
      // when no such call is known
      const guarded = call?.tool === evaluation.action ? call.toolInput : undefined
      const scanned = evaluation.resources.map((resource) => ({ command: resource }))
      const guardedCommand = isRecord(guarded) && typeof guarded.command === "string" ? guarded.command : undefined
      // a later plugin may replace the call's input after the tool hook saw it, so the whole call stands in for the
      // scanned commands only while it still contains every one of them
      const toolInputs = guarded === undefined
        ? scanned
        : evaluation.resources.every((resource) => guardedCommand?.includes(resource) === true) ? [guarded] : [guarded, ...scanned]
      for (const { plugin, receipt } of bindings) {
        for (const toolInput of toolInputs) {
          try {
            const result = await run(plugin, receipt, {
              cwd: workingDirectoryOf(toolInput),
              hook_event_name: "PreToolUse",
              session_id: evaluation.sessionID,
              tool_input: toolInput,
              tool_name: evaluation.action,
            })
            parseHookOutput(result, evaluation.action)
          } catch (error) {
            // a gate that cannot decide fails closed, as its native block failure mode does
            evaluation.effect = "deny"
            evaluation.message = /** @type {Error} */ (error).message
            return
          }
        }
      }
    },

    /** @param {SessionIdle} idle session about to go idle */
    async enforceStop(idle) {
      // the session's own background work wakes it again, and the Stop check reruns then
      if (idle.background.some((work) => work.sessionID === idle.sessionID)) return
      try {
        await continueOnceOnBlockingStop(idle.sessionID)
      } catch (error) {
        // a failed check lets the session go idle, as a failing native Stop hook does, and stays visible in the log
        log("error", "stop check failed", { error: /** @type {Error} */ (error).message, sessionID: idle.sessionID })
      }
    },

    /** @param {AbortSignal} signal ends the subscription at cleanup */
    async retireDeletedSessions(signal) {
      try {
        for await (const event of context.event.subscribe({ signal, types: ["session.deleted"] })) {
          const sessionID = event.data.sessionID
          forgetSession(sessionID)
          if (domainPlugins.length === 0) continue
          // a failed retirement is logged and the next event still runs, so one bad event never ends the subscription
          try {
            const { deleteDomainReceipt } = await domainRuntime()
            for (const audience of ["root", "child"]) {
              const identity = domainIdentity(sessionID, audience)
              transientDomainReceipts.delete(JSON.stringify(identity))
              deleteDomainReceipt(identity)
            }
          } catch (error) {
            log("error", "could not retire domain receipts", { error: /** @type {Error} */ (error).message, sessionID })
          }
        }
      } catch (error) {
        if (!signal.aborted) log("error", "session event subscription ended", { error: /** @type {Error} */ (error).message })
      }
    },
  }

  /**
   * admits one corrective message per idle episode when a Stop check blocks
   * @param {string} sessionID session about to go idle
   * @returns {Promise<void>}
   */
  async function continueOnceOnBlockingStop(sessionID) {
    const bindings = await bindingsFor("stop", sessionID, () => true)
    if (bindings.length === 0) return
    const messages = await context.session.context({ sessionID })
    const episode = currentStopEpisode(sessionID, messages)
    // a correction this adapter admitted, or one an earlier adapter left in the transcript, marks this idle as its one continuation
    const isContinuation = episode.admitted || messages.some((message) => message.id === episode.correctionID)
    const reasons = []
    for (const { plugin, receipt } of bindings) {
      const result = await run(plugin, receipt, {
        cwd: directory,
        hook_event_name: "Stop",
        session_id: sessionID,
        stop_hook_active: isContinuation,
        turn_id: episode.turnID,
      })
      const reason = parseStopOutput(result)
      if (reason !== undefined) reasons.push(reason)
    }
    if (reasons.length === 0) return
    if (isContinuation) {
      log("warn", "stop check still blocks after its one corrective continuation", { reasons, sessionID })
      return
    }
    // the admitted correction may run, and reach the next idle, before the host answers, so the episode counts it first
    episode.admitted = true
    try {
      // the host returns the original item for a repeated id, so a retried idle cannot admit a second correction
      await context.session.synthetic({
        description: "Alvis Stop check",
        id: episode.correctionID,
        metadata: { source: "alvis-stop" },
        sessionID,
        text: reasons.join("\n\n"),
      })
    } catch (error) {
      episode.admitted = false
      throw error
    }
  }

  /**
   * returns the session's Stop episode, opening a new one only for a user message the session has not shown before
   * @param {string} sessionID session about to go idle
   * @param {readonly { id: string, type: string }[]} messages the session's current transcript
   * @returns {{ admitted: boolean, correctionID: string, seen: Set<string>, turnID: string | undefined }} the episode
   */
  function currentStopEpisode(sessionID, messages) {
    const userMessageIDs = messages.filter((message) => message.type === "user").map((message) => message.id)
    const latest = userMessageIDs.at(-1)
    const episode = stopEpisodes.get(sessionID)
    // compaction can drop the turn's user message or leave only earlier ones, which must not reopen the turn
    if (episode !== undefined && (latest === undefined || episode.seen.has(latest))) return episode
    const next = {
      admitted: false,
      correctionID: stopCorrectionID(sessionID, latest),
      seen: new Set([...(episode?.seen ?? []), ...userMessageIDs]),
      turnID: latest,
    }
    stopEpisodes.set(sessionID, next)
    return next
  }
}

// receipts come from scripts/opencode_hook_receipts.ts, which another harness's work also edits, so the adapter re-checks them before it imports or spawns anything; delete this guard and its adapter.seams.spec.ts cases once that resolver's validation becomes the single authority
function resolveDomainRuntimeResource(hookBindings) {
  const resources = new Set(hookBindings
    .filter(({ receipt }) => receipt.enforcement_mode === "domain")
    .map(({ receipt }) => receipt.requirements.runtime_resource))
  if (resources.size > 1 || resources.has(undefined)) {
    throw new Error("invalid Alvis OpenCode domain runtime receipt")
  }
  return resources.values().next().value
}

function stopCorrectionID(sessionID, userMessageID) {
  const digest = createHash("sha256").update(JSON.stringify([sessionID, userMessageID ?? null])).digest("hex")
  return `msg_alvis_stop_${digest.slice(0, 32)}`
}

function canonicalToolInput(tool, input) {
  const renames = canonicalToolFields[tool]
  if (renames === undefined || !isRecord(input)) return input
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [renames[key] ?? key, value]))
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** @typedef {(level: "error" | "info" | "warn", message: string, extra?: Record<string, unknown>) => void} Logger */

/**
 * creates a structured logger; OpenCode V2 gives plugins no log API, so each JSON line goes to the server's stderr
 * @param {string} service projection manager naming the log source
 * @returns {Logger} the logger
 */
function createLogger(service) {
  return (level, message, extra) => {
    process.stderr.write(`${JSON.stringify({ service, level, message, ...extra })}\n`)
  }
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"))
}

// per-server environment the OpenCode projection sets over a plugin's own, such as the state server's mode where OpenCode runs no guard
function validMcpEnvironment(environments) {
  if (environments === undefined) return true
  if (!isRecord(environments)) return false
  return Object.values(environments).every(
    (environment) => isRecord(environment) && Object.values(environment).every((value) => typeof value === "string"),
  )
}

/**
 * reads the projection contract that sits beside the adapter in the checkout
 * @param {string} repoRoot the marketplace checkout
 * @returns {Promise<Record<string, any>>} the validated contract
 */
async function readContract(repoRoot) {
  const contract = await readJson(join(repoRoot, "scripts", "opencode_contract.json"))
  validateContract(contract)
  return contract
}

function validateContract(contract) {
  const stringKeys = ["manager", "plugin_path_notation"]
  if (
    stringKeys.some((key) => typeof contract?.[key] !== "string") ||
    !isRecord(contract?.opencode_hooks) ||
    !validMcpEnvironment(contract?.opencode_mcp_environment)
  ) {
    throw new Error("invalid Alvis OpenCode projection contract")
  }
}

function isStringSet(value) {
  return Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && entry !== "") &&
    new Set(value).size === value.length
}

// a receipt resource is relative to `<repo>/plugins/`, so it starts with the owning plugin's name
function isPluginResource(resource, plugin) {
  return typeof resource === "string" && resource.startsWith(`${plugin.name}/`)
}

// receipts come from scripts/opencode_hook_receipts.ts, which another harness's work also edits, so the adapter re-checks them before it imports or spawns anything; delete this guard and its adapter.seams.spec.ts cases once that resolver's validation becomes the single authority
function validateHookReceipt(receipt, plugin) {
  const requirements = receipt?.requirements
  if (
    !isStringSet(receipt?.audiences) ||
    receipt.audiences.length === 0 ||
    receipt.audiences.some((audience) => !["root", "child"].includes(audience)) ||
    !enforcementModes.includes(receipt?.enforcement_mode) ||
    !isPluginResource(receipt?.managed_resource, plugin) ||
    !isStringSet(receipt?.permission_actions) ||
    !isRecord(requirements) ||
    Object.entries(requirements).some(([key, value]) =>
      key === "supporting_resources"
        ? !Array.isArray(value) || value.length === 0 || value.some((entry) => typeof entry !== "string")
        : typeof value !== "string") ||
    !sourceEvents.includes(receipt?.source_event) ||
    !Number.isInteger(receipt?.source_order) ||
    receipt.source_order < 0 ||
    receipt?.source_plugin !== plugin.name ||
    typeof receipt?.source_scope !== "string" ||
    !isStringSet(receipt?.tool_aliases) ||
    (requirements.supporting_resource !== undefined && !isPluginResource(requirements.supporting_resource, plugin)) ||
    (requirements.supporting_resources ?? []).some((resource) => !isPluginResource(resource, plugin)) ||
    // only a domain receipt may name another plugin's runtime, and only Essential's, which every plugin declares as a dependency
    (requirements.runtime_resource !== undefined &&
      !(receipt.enforcement_mode === "domain" ? requirements.runtime_resource.startsWith("essential/") : isPluginResource(requirements.runtime_resource, plugin)))
  ) {
    throw new Error("invalid Alvis OpenCode hook receipt")
  }
}

function openCodeChildEnvironment(pluginRoot) {
  const environment = { ...process.env }
  delete environment.CLAUDE_PLUGIN_ROOT
  delete environment.GROK_PLUGIN_ROOT
  environment.PLUGIN_ROOT = pluginRoot
  return environment
}

async function runProcess({ command, environment, input, workingDirectory }) {
  return new Promise((resolveProcess, rejectProcess) => {
    const childProcess = spawn(command[0], command.slice(1), {
      cwd: workingDirectory,
      env: environment,
      stdio: ["pipe", "pipe", "pipe"],
    })
    let standardError = ""
    let standardOutput = ""
    childProcess.stderr.setEncoding("utf8")
    childProcess.stdout.setEncoding("utf8")
    childProcess.stderr.on("data", (chunk) => {
      standardError += chunk
    })
    childProcess.stdout.on("data", (chunk) => {
      standardOutput += chunk
    })
    childProcess.on("error", rejectProcess)
    childProcess.on("close", (status) => {
      if (status !== 0) {
        const detail = standardError.trim() || standardOutput.trim() || `exit ${status}`
        rejectProcess(new Error(`${command[0]} failed: ${detail}`))
        return
      }
      resolveProcess({ standardError, standardOutput })
    })
    childProcess.stdin.end(input)
  })
}

function parseHookJson(result, tool) {
  const standardOutput = result.standardOutput.trim()
  if (standardOutput === "") return undefined
  try {
    return JSON.parse(standardOutput)
  } catch {
    throw new Error(`${tool} hook emitted invalid JSON`)
  }
}

function parseHookOutput(result, tool) {
  const diagnostics = result.standardError.trim()
  const parsed = parseHookJson(result, tool)
  if (parsed === undefined) return { advice: diagnostics, context: "" }
  const hookOutput = parsed?.hookSpecificOutput
  const decision = hookOutput?.permissionDecision ?? parsed?.decision
  const reason = hookOutput?.permissionDecisionReason ?? parsed?.reason
  if (decision === "deny" || decision === "block") {
    throw new Error(reason || `${tool} denied`)
  }
  const advice = [
    hookOutput?.additionalContext,
    decision === "allow" ? parsed?.reason : undefined,
    diagnostics,
  ]
    .filter((value) => typeof value === "string" && value.trim() !== "")
    .join("\n\n")
  return {
    advice,
    context: typeof hookOutput?.additionalContext === "string" ? hookOutput.additionalContext : "",
  }
}

// a blocking Stop hook names its reason; any other output lets the session go idle
function parseStopOutput(result) {
  const parsed = parseHookJson(result, "Stop")
  return parsed?.decision === "block" && typeof parsed.reason === "string" && parsed.reason.trim() !== ""
    ? parsed.reason
    : undefined
}

/**
 * lists every plugin file a receipt names, with the executable or payload first
 * @param {Record<string, any>} receipt a hook receipt
 * @returns {string[]} paths relative to `<repo>/plugins/`
 */
function receiptResources(receipt) {
  return [
    receipt.managed_resource,
    receipt.requirements.supporting_resource,
    ...(receipt.requirements.supporting_resources ?? []),
    receipt.requirements.runtime_resource,
  ].filter((value) => typeof value === "string")
}

async function runHookReceipt(reader, plugin, receipt, input, workingDirectory) {
  const pluginFiles = await Promise.all(receiptResources(receipt).map((relativePath) => reader.read(relativePath)))
  const executable = pluginFiles[0]
  return runProcess({
    command: executable.path.endsWith(".sh") ? ["bash", executable.path] : [executable.path],
    environment: openCodeChildEnvironment(plugin.root),
    input: JSON.stringify(input),
    workingDirectory,
  })
}

function expandPluginRoot(value, pluginRoot) {
  return typeof value === "string"
    ? value.replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot).replaceAll("${PLUGIN_ROOT}", pluginRoot)
    : value
}

// OpenCode expands no plugin root in a local MCP server's command, so the adapter substitutes the plugin's repo path, as Claude Code does for ${CLAUDE_PLUGIN_ROOT}
function translateModelContextProtocolServer(server, pluginRoot, environment = {}) {
  if (server?.type === "http" && typeof server.url === "string") {
    // the host schema rejects an explicit undefined, so a server without headers omits the key
    return { type: "remote", url: server.url, ...(server.headers === undefined ? {} : { headers: server.headers }) }
  }
  if (typeof server?.command === "string") {
    return {
      type: "local",
      command: [server.command, ...(Array.isArray(server.args) ? server.args : [])].map((part) =>
        expandPluginRoot(part, pluginRoot),
      ),
      environment: {
        ...Object.fromEntries(
          Object.entries(server.env ?? {}).map(([key, value]) => [key, expandPluginRoot(value, pluginRoot)]),
        ),
        PLUGIN_ROOT: pluginRoot,
        ...environment,
      },
    }
  }
  throw new Error("unsupported Claude MCP server definition")
}

function parseModelContextProtocolDefinition(text, source) {
  let definition
  try {
    definition = JSON.parse(text)
  } catch (error) {
    throw new Error(`invalid MCP definition ${source}: ${/** @type {Error} */ (error).message}`, { cause: error })
  }
  if (!isRecord(definition)) throw new Error(`invalid MCP definition ${source}: not an object`)
  return definition
}

// the transform callback is synchronous, so every definition is read during setup
async function readModelContextProtocolServers(reader, plugins, environments = {}) {
  const servers = []
  for (const plugin of plugins) {
    const definition = await reader.readIfPresent(`${plugin.name}/.mcp.json`)
    if (definition === undefined) continue
    const source = parseModelContextProtocolDefinition(definition.text, `${plugin.name}/.mcp.json`)
    for (const [name, server] of Object.entries(source.mcpServers ?? {})) {
      servers.push({
        config: translateModelContextProtocolServer(server, plugin.root, environments[name]),
        name,
        plugin: plugin.name,
      })
    }
  }
  return servers
}

/**
 * adds each projected MCP server the user has not configured under the same name
 * @param {MCPEditor} editor host MCP configuration editor
 * @param {readonly { config: any, name: string, plugin: string }[]} servers translated projection servers
 * @param {Logger} log structured logger
 */
function addModelContextProtocolServers(editor, servers, log) {
  for (const { config, name, plugin } of servers) {
    if (editor.get(name) !== undefined) {
      log("warn", "kept existing MCP server", { name, plugin })
      continue
    }
    editor.set(name, config)
  }
}

async function readReceiptPayload(reader, plugin, receipt) {
  const payload = await reader.read(receipt.managed_resource)
  return payload.text.replaceAll("{{PLUGIN_DIR}}", plugin.root)
}

async function resolveSessionAudience(sessions, sessionID) {
  if (!sessionID) throw new Error("request has no session ID")
  const session = await sessions.get({ sessionID })
  if (!isRecord(session) || session.id !== sessionID) {
    throw new Error("session lookup returned no session")
  }
  return session.parentID ? "child" : "root"
}

function buildIdentifierContext(contract, repoRoot) {
  return [
    "## Alvis OpenCode projection",
    "",
    `- \`${contract.plugin_path_notation}\` maps to \`${join(repoRoot, "plugins")}/<plugin>/<path>\`.`,
    "- OpenCode child sessions are subagent-tool sessions; persistent teammate identities and direct peer messaging are unavailable.",
  ].join("\n")
}

async function buildSystemContext({ audienceOf, contract, directory, log, plugins, reader, repoRoot, sessionID }) {
  let sessionAudience
  try {
    sessionAudience = await audienceOf(sessionID)
  } catch (error) {
    log("warn", "could not resolve session audience", { error: /** @type {Error} */ (error).message, sessionID })
  }
  // an unresolved session never receives root or child payloads
  if (!sessionAudience) return buildIdentifierContext(contract, repoRoot)
  const payloads = []
  for (const plugin of plugins) {
    const receipts = plugin.hooks
      .filter((receipt) => receipt.enforcement_mode === "context" && receipt.audiences.includes(sessionAudience))
      .sort((left, right) => left.source_order - right.source_order)
    for (const receipt of receipts) {
      if (receipt.managed_resource.endsWith(".md")) {
        payloads.push(await readReceiptPayload(reader, plugin, receipt))
        continue
      }
      const result = await runHookReceipt(
        reader,
        plugin,
        receipt,
        receipt.source_event === "SessionStart" ? { source: "unknown" } : {},
        directory,
      )
      const context = parseHookOutput(result, sessionAudience === "root" ? "session" : "subagent").context
      if (context) payloads.push(context)
    }
  }
  payloads.push(buildIdentifierContext(contract, repoRoot))
  return payloads.join("\n\n")
}
