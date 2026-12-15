/** @import { Plugin } from "@opencode/plugin" */
/** @import { MCPEditor } from "@opencode/plugin/dist/promise/mcp.js" */
/** @import { PermissionEvaluation } from "@opencode/plugin/dist/promise/permission.js" */
/** @import { SessionContext, SessionIdle, SessionPrompt } from "@opencode/plugin/dist/promise/session.js" */
/** @import { ToolHooks } from "@opencode/plugin/dist/promise/tool.js" */
import { createHash } from "node:crypto"
import { spawn } from "node:child_process"
import { lstat, readFile, realpath } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const enforcementModes = ["after", "before", "context", "domain", "prompt", "stop", "unavailable"]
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
 * OpenCode V2 plugin entry for the projection this file sits in; `Plugin.define` is identity, so the plain object needs no npm import
 * @type {Plugin.Plugin}
 */
export default createPlugin(resolve(dirname(fileURLToPath(import.meta.url)), ".."))

/**
 * creates the plugin bound to one projected config root; the host loads only the default export
 * @param {string} configRoot the OpenCode config directory holding the projection
 * @returns {Plugin.Plugin} the plugin whose setup reads that projection
 */
export function createPlugin(configRoot) {
  // the host refuses a second plugin with an id already loaded, so the project copy, which the user copy defers to, needs its own
  const id = basename(configRoot) === ".opencode" ? "alvis-marketplace-project" : "alvis-marketplace"
  return { id, setup: (context) => setup(configRoot, context) }
}

/**
 * registers the projection's hooks against one OpenCode location
 * @param {string} configRoot the OpenCode config directory holding the projection
 * @param {Plugin.Context} context the host plugin context
 * @returns {Promise<Plugin.Cleanup>} cleanup ending the session-event subscription
 */
async function setup(configRoot, context) {
  const { contract, manifest } = await loadProjection(configRoot)
  const directory = context.location.directory
  const log = createLogger(manifest.manager)
  if (await isSuppressedByProjectProjection(manifest, contract, context.location.project.directory)) {
    log("info", "skipped user projection because the project has its own", { directory })
    return () => {}
  }
  const adapter = createAdapter({ configRoot, context, contract, directory, log, manifest })
  const modelContextProtocolServers = await readModelContextProtocolServers(configRoot, manifest, contract.opencode_mcp_environment)
  const registrations = await Promise.all([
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
  log("info", "registered hooks", { directory, registrations: registrations.length })
  return () => {
    subscription.abort()
    adapter.clear()
  }
}

/**
 * binds hook handlers to one loaded projection and location
 * @param {{ configRoot: string, context: Plugin.Context, contract: Record<string, any>, directory: string, log: Logger, manifest: Record<string, any> }} params adapter inputs
 * @returns the hook handlers and their state reset
 */
function createAdapter({ configRoot, context, contract, directory, log, manifest }) {
  const hookBindings = manifest.plugins.flatMap((plugin) => plugin.hooks.map((receipt) => ({ plugin, receipt })))
  const domainRuntimeResource = resolveDomainRuntimeResource(hookBindings)
  const domainPlugins = manifest.plugins.filter((plugin) => plugin.hooks.some((receipt) => receipt.enforcement_mode === "domain"))
  // one deduplicated note set per session, reset by each prompt so hook output lasts exactly one turn
  const turnNotes = new Map()
  const transientDomainReceipts = new Map()
  const permissionActions = new Set(hookBindings.flatMap(({ receipt }) => receipt.permission_actions))
  // each session's guarded calls of a permission-gated tool, by call id, until the call finishes
  const guardedCalls = new Map()
  // each session's current Stop episode, held in memory so a drifting transcript cannot admit a second correction in one turn
  const stopEpisodes = new Map()
  const projectionIdentity = createHash("sha256").update(JSON.stringify(manifest.file_digests)).digest("hex")
  const domainIdentity = (sessionID, audience) => ["opencode", sessionID, configRoot, directory, audience, projectionIdentity]
  const audienceOf = (sessionID) => resolveSessionAudience(context.session, sessionID)
  const run = (plugin, receipt, input) => runHookReceipt(configRoot, manifest, plugin, receipt, input, directory)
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
    if (domainRuntimeResource === undefined) throw new Error("Alvis domain runtime is unavailable")
    const runtime = await readManagedFile(configRoot, manifest, domainRuntimeResource)
    return import(pathToFileURL(runtime.path).href)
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
    for (const plugin of domainPlugins) {
      const resources = new Set(plugin.hooks.filter((receipt) => receipt.enforcement_mode === "domain")
        .flatMap((receipt) => [
          receipt.managed_resource,
          receipt.requirements.supporting_resource,
          ...(receipt.requirements.supporting_resources ?? []),
          receipt.requirements.runtime_resource,
        ].filter((resource) => resource !== undefined)))
      for (const resource of resources) await readManagedFile(configRoot, manifest, resource)
    }
    const { resolveDomainContext, readDomainReceipt, writeDomainReceipt } = await domainRuntime()
    const identity = domainIdentity(sessionID, audience)
    const receiptKey = JSON.stringify(identity)
    const transientReceipt = transientDomainReceipts.get(receiptKey)
    const result = resolveDomainContext({
      plugins: domainPlugins.map((plugin) => ({ name: plugin.name, path: join(configRoot, plugin.bundle_path) })),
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
    clear() {
      turnNotes.clear()
      transientDomainReceipts.clear()
      guardedCalls.clear()
      stopEpisodes.clear()
    },

    /** @param {SessionContext} request model request receiving the system context */
    async injectContext(request) {
      const system = await buildSystemContext({ audienceOf, configRoot, contract, directory, log, manifest, sessionID: request.sessionID })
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
          const { deleteDomainReceipt } = await domainRuntime()
          for (const audience of ["root", "child"]) {
            const identity = domainIdentity(sessionID, audience)
            transientDomainReceipts.delete(JSON.stringify(identity))
            deleteDomainReceipt(identity)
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

function validateContract(contract) {
  const stringKeys = [
    "manager",
    "canonical_skill",
    "canonical_command",
    "projected_skill",
    "projected_command",
    "canonical_bundle_path",
    "projected_bundle_path",
  ]
  if (
    stringKeys.some((key) => typeof contract?.[key] !== "string") ||
    !Number.isInteger(contract?.schema_version) ||
    contract?.skill_separator !== "-" ||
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

function isBundleResource(resource, plugin, manifest) {
  return typeof resource === "string" &&
    resource.startsWith(`${plugin.bundle_path}/`) &&
    Object.hasOwn(manifest.file_digests, resource)
}

function validateHookReceipt(receipt, plugin, manifest) {
  const requirements = receipt?.requirements
  if (
    !isStringSet(receipt?.audiences) ||
    receipt.audiences.length === 0 ||
    receipt.audiences.some((audience) => !["root", "child"].includes(audience)) ||
    !enforcementModes.includes(receipt?.enforcement_mode) ||
    !isBundleResource(receipt?.managed_resource, plugin, manifest) ||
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
    (requirements.supporting_resource !== undefined && !isBundleResource(requirements.supporting_resource, plugin, manifest)) ||
    (requirements.supporting_resources ?? []).some((resource) => !isBundleResource(resource, plugin, manifest))
  ) {
    throw new Error("invalid Alvis OpenCode hook receipt")
  }
  const runtimeResource = requirements.runtime_resource
  if (runtimeResource !== undefined && (!Object.hasOwn(manifest.file_digests, runtimeResource) ||
    (receipt.enforcement_mode !== "domain" && !runtimeResource.startsWith(`${plugin.bundle_path}/`)))) {
    throw new Error("invalid Alvis OpenCode hook receipt")
  }
}

function validateManifest(manifest, contract) {
  if (
    manifest?.manager !== contract.manager ||
    manifest?.schema_version !== contract.schema_version ||
    !["project", "user"].includes(manifest?.scope) ||
    !Array.isArray(manifest?.plugins) ||
    !isRecord(manifest?.file_digests)
  ) {
    throw new Error("invalid Alvis OpenCode manifest")
  }
  const names = new Set()
  for (const plugin of manifest.plugins) {
    if (
      typeof plugin?.name !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(plugin.name) ||
      plugin.bundle_path !== `alvis/plugins/${plugin.name}` ||
      !Array.isArray(plugin.hooks) ||
      names.has(plugin.name)
    ) {
      throw new Error("invalid Alvis OpenCode plugin receipt")
    }
    for (const receipt of plugin.hooks) validateHookReceipt(receipt, plugin, manifest)
    names.add(plugin.name)
  }
  if (!names.has("essential")) {
    throw new Error("Alvis OpenCode projection requires essential")
  }
}

async function readManagedFile(root, manifest, relativePath) {
  if (isAbsolute(relativePath) || relativePath.split("/").includes("..")) {
    throw new Error(`unsafe managed path ${relativePath}`)
  }
  const expectedDigest = manifest.file_digests[relativePath]
  if (!/^[0-9a-f]{64}$/.test(expectedDigest ?? "")) {
    throw new Error(`unmanaged runtime file ${relativePath}`)
  }
  let current = root
  for (const segment of relativePath.split("/")) {
    current = join(current, segment)
    const status = await lstat(current)
    if (status.isSymbolicLink()) {
      throw new Error(`symlinked runtime path ${relativePath}`)
    }
  }
  const [resolvedRoot, resolvedFile] = await Promise.all([realpath(root), realpath(current)])
  const containment = relative(resolvedRoot, resolvedFile)
  if (containment.startsWith("..") || isAbsolute(containment)) {
    throw new Error(`runtime path escapes projection ${relativePath}`)
  }
  const content = await readFile(resolvedFile)
  const digest = createHash("sha256").update(content).digest("hex")
  if (digest !== expectedDigest) {
    throw new Error(`managed runtime file was modified ${relativePath}`)
  }
  return { path: resolvedFile, text: content.toString("utf8") }
}

async function loadProjection(root, expectedContract) {
  const manifestFile = join(root, "alvis", "manifest.json")
  const manifestStatus = await lstat(manifestFile)
  if (manifestStatus.isSymbolicLink() || !manifestStatus.isFile()) {
    throw new Error("projection manifest is not a regular file")
  }
  const [contract, manifest] = await Promise.all([
    readJson(join(root, "alvis", "contract.json")),
    readJson(manifestFile),
  ])
  validateContract(contract)
  if (
    expectedContract &&
    (contract.manager !== expectedContract.manager ||
      contract.schema_version !== expectedContract.schema_version ||
      contract.skill_separator !== expectedContract.skill_separator)
  ) {
    throw new Error("project projection contract differs from user projection")
  }
  validateManifest(manifest, contract)
  await Promise.all([
    readManagedFile(root, manifest, "alvis/contract.json"),
    readManagedFile(root, manifest, "plugins/alvis-marketplace.js"),
  ])
  return { contract, manifest }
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

async function runHookReceipt(projectionRoot, manifest, plugin, receipt, input, workingDirectory) {
  const resources = [
    receipt.managed_resource,
    receipt.requirements.supporting_resource,
    ...(receipt.requirements.supporting_resources ?? []),
  ].filter((value) => typeof value === "string")
  const managedFiles = await Promise.all(
    resources.map((relativePath) => readManagedFile(projectionRoot, manifest, relativePath)),
  )
  const executable = managedFiles[0]
  return runProcess({
    command: executable.path.endsWith(".sh") ? ["bash", executable.path] : [executable.path],
    environment: openCodeChildEnvironment(join(projectionRoot, plugin.bundle_path)),
    input: JSON.stringify(input),
    workingDirectory,
  })
}

function expandPluginRoot(value, pluginRoot) {
  return typeof value === "string"
    ? value.replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot).replaceAll("${PLUGIN_ROOT}", pluginRoot)
    : value
}

// OpenCode expands no plugin root in a local MCP server's command, so the projection substitutes the projected bundle path, as Claude Code does for ${CLAUDE_PLUGIN_ROOT}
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

// the transform callback is synchronous, so every digest-checked definition is read during setup
async function readModelContextProtocolServers(projectionRoot, manifest, environments = {}) {
  const servers = []
  for (const plugin of manifest.plugins) {
    const relativePath = `${plugin.bundle_path}/.mcp.json`
    if (!Object.hasOwn(manifest.file_digests, relativePath)) continue
    const source = JSON.parse((await readManagedFile(projectionRoot, manifest, relativePath)).text)
    for (const [name, server] of Object.entries(source.mcpServers ?? {})) {
      servers.push({
        config: translateModelContextProtocolServer(server, join(projectionRoot, plugin.bundle_path), environments[name]),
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

async function readReceiptPayload(projectionRoot, manifest, plugin, receipt) {
  const payload = await readManagedFile(projectionRoot, manifest, receipt.managed_resource)
  return payload.text.replaceAll("{{PLUGIN_DIR}}", join(projectionRoot, plugin.bundle_path))
}

async function resolveSessionAudience(sessions, sessionID) {
  if (!sessionID) throw new Error("request has no session ID")
  const session = await sessions.get({ sessionID })
  if (!isRecord(session) || session.id !== sessionID) {
    throw new Error("session lookup returned no session")
  }
  return session.parentID ? "child" : "root"
}

function buildIdentifierContext(contract) {
  return [
    "## Alvis OpenCode projection",
    "",
    `- \`${contract.canonical_skill}\` and \`${contract.canonical_command}\` map to \`${contract.projected_skill}\` and \`${contract.projected_command}\`.`,
    `- \`${contract.canonical_bundle_path}\` maps to \`${contract.projected_bundle_path}\` under this OpenCode config root.`,
    "- OpenCode child sessions are subagent-tool sessions; persistent teammate identities and direct peer messaging are unavailable.",
  ].join("\n")
}

async function buildSystemContext({ audienceOf, configRoot, contract, directory, log, manifest, sessionID }) {
  let sessionAudience
  try {
    sessionAudience = await audienceOf(sessionID)
  } catch (error) {
    log("warn", "could not resolve session audience", { error: /** @type {Error} */ (error).message, sessionID })
  }
  // an unresolved session never receives root or child payloads
  if (!sessionAudience) return buildIdentifierContext(contract)
  const payloads = []
  for (const plugin of manifest.plugins) {
    const receipts = plugin.hooks
      .filter((receipt) => receipt.enforcement_mode === "context" && receipt.audiences.includes(sessionAudience))
      .sort((left, right) => left.source_order - right.source_order)
    for (const receipt of receipts) {
      if (receipt.managed_resource.endsWith(".md")) {
        payloads.push(await readReceiptPayload(configRoot, manifest, plugin, receipt))
        continue
      }
      const result = await runHookReceipt(
        configRoot,
        manifest,
        plugin,
        receipt,
        receipt.source_event === "SessionStart" ? { source: "unknown" } : {},
        directory,
      )
      const context = parseHookOutput(result, sessionAudience === "root" ? "session" : "subagent").context
      if (context) payloads.push(context)
    }
  }
  payloads.push(buildIdentifierContext(contract))
  return payloads.join("\n\n")
}

async function isSuppressedByProjectProjection(manifest, contract, projectDirectory) {
  if (manifest.scope !== "user") return false
  try {
    const projectRoot = resolve(projectDirectory, ".opencode")
    const project = await loadProjection(projectRoot, contract)
    if (project.manifest.scope !== "project") return false
    await Promise.all(
      project.manifest.plugins.flatMap((plugin) =>
        plugin.hooks.flatMap((receipt) =>
          [receipt.managed_resource, receipt.requirements.supporting_resource]
            .filter((value) => typeof value === "string")
            .map((relativePath) => readManagedFile(projectRoot, project.manifest, relativePath)),
        ),
      ),
    )
    return true
  } catch {
    // an absent or invalid project projection leaves the user projection active
    return false
  }
}
