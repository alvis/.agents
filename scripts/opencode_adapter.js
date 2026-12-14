import { createHash, randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import { lstat, readFile, realpath } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { homedir } from "node:os"
import { fileURLToPath, pathToFileURL } from "node:url"

const adapterDirectory = dirname(fileURLToPath(import.meta.url))
const configRoot = resolve(adapterDirectory, "..")
const identifierCharacters =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"))
}

function createOpenCodePartId() {
  const time = (BigInt(Date.now()) * 0x1000n + 1n)
    .toString(16)
    .padStart(12, "0")
    .slice(-12)
  const entropy = Array.from(
    randomBytes(14),
    (byte) => identifierCharacters[byte % identifierCharacters.length],
  ).join("")
  return `prt_${time}${entropy}`
}

// per-server environment the OpenCode projection sets over a plugin's own, such as the state server's mode where OpenCode runs no guard
function validMcpEnvironment(environments) {
  if (environments === undefined) return true
  if (typeof environments !== "object" || environments === null || Array.isArray(environments)) return false
  return Object.values(environments).every(
    (environment) =>
      typeof environment === "object" &&
      environment !== null &&
      !Array.isArray(environment) &&
      Object.values(environment).every((value) => typeof value === "string"),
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
    typeof contract?.opencode_hooks !== "object" ||
    contract?.opencode_hooks === null ||
    Array.isArray(contract?.opencode_hooks) ||
    !validMcpEnvironment(contract?.opencode_mcp_environment)
  ) {
    throw new Error("invalid Alvis OpenCode projection contract")
  }
}

function validateHookReceipt(receipt, plugin, manifest) {
  const audiences = receipt?.audiences
  const aliases = receipt?.tool_aliases
  const requirements = receipt?.requirements
  if (
    !Array.isArray(audiences) ||
    audiences.length === 0 ||
    audiences.some((audience) => !["root", "child"].includes(audience)) ||
    new Set(audiences).size !== audiences.length ||
    !["advisory", "after", "before", "context", "domain", "prompt", "unavailable"].includes(
      receipt?.enforcement_mode,
    ) ||
    typeof receipt?.managed_resource !== "string" ||
    !receipt.managed_resource.startsWith(`${plugin.bundle_path}/`) ||
    typeof receipt?.requirements !== "object" ||
    receipt.requirements === null ||
    Array.isArray(receipt.requirements) ||
    Object.entries(requirements).some(([key, value]) =>
      key === "supporting_resources"
        ? !Array.isArray(value) ||
          value.length === 0 ||
          value.some((entry) => typeof entry !== "string")
        : typeof value !== "string") ||
    !["PostToolUse", "PreToolUse", "SessionStart", "Stop", "SubagentStart", "UserPromptSubmit"].includes(
      receipt?.source_event,
    ) ||
    !Number.isInteger(receipt?.source_order) ||
    receipt.source_order < 0 ||
    receipt?.source_plugin !== plugin.name ||
    typeof receipt?.source_scope !== "string" ||
    !Array.isArray(aliases) ||
    aliases.some((alias) => typeof alias !== "string" || alias === "") ||
    new Set(aliases).size !== aliases.length ||
    !Object.hasOwn(manifest.file_digests, receipt.managed_resource)
  ) {
    throw new Error("invalid Alvis OpenCode hook receipt")
  }
  const supportingResource = requirements.supporting_resource
  if (
    supportingResource !== undefined &&
    (typeof supportingResource !== "string" ||
      !supportingResource.startsWith(`${plugin.bundle_path}/`) ||
      !Object.hasOwn(manifest.file_digests, supportingResource))
  ) {
    throw new Error("invalid Alvis OpenCode hook receipt")
  }
  const runtimeResource = requirements.runtime_resource
  if (runtimeResource !== undefined && (!Object.hasOwn(manifest.file_digests, runtimeResource)
    || (receipt.enforcement_mode !== "domain" && !runtimeResource.startsWith(`${plugin.bundle_path}/`)))) {
    throw new Error("invalid Alvis OpenCode hook receipt")
  }
  const supportingResources = requirements.supporting_resources ?? []
  if (supportingResources.some(
    (resource) =>
      !resource.startsWith(`${plugin.bundle_path}/`) ||
      !Object.hasOwn(manifest.file_digests, resource),
  )) {
    throw new Error("invalid Alvis OpenCode hook receipt")
  }
}

function validateManifest(manifest, contract) {
  if (
    manifest?.manager !== contract.manager ||
    manifest?.schema_version !== contract.schema_version ||
    !["project", "user"].includes(manifest?.scope) ||
    !Array.isArray(manifest?.plugins) ||
    typeof manifest?.file_digests !== "object" ||
    Array.isArray(manifest?.file_digests) ||
    manifest?.file_digests === null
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
    for (const receipt of plugin.hooks) {
      validateHookReceipt(receipt, plugin, manifest)
    }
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
  const [resolvedRoot, resolvedFile] = await Promise.all([
    realpath(root),
    realpath(current),
  ])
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

async function logWarning(client, service, message, extra = {}) {
  try {
    await client.app.log({
      body: {
        service,
        level: "warn",
        message,
        extra,
      },
    })
  } catch {
    // logging must never disable the adapter
  }
}

function openCodeChildEnvironment(pluginRoot) {
  const environment = { ...process.env }
  delete environment.CLAUDE_PLUGIN_ROOT
  delete environment.GROK_PLUGIN_ROOT
  delete environment.PLUGIN_ROOT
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
        const detail =
          standardError.trim() || standardOutput.trim() || `exit ${status}`
        rejectProcess(new Error(`${command[0]} failed: ${detail}`))
        return
      }
      resolveProcess({ standardError, standardOutput })
    })
    childProcess.stdin.end(input)
  })
}

function parseHookOutput(result, tool) {
  const standardOutput = result.standardOutput.trim()
  const diagnostics = result.standardError.trim()
  if (standardOutput === "") {
    return { advice: diagnostics, context: "" }
  }
  let parsed
  try {
    parsed = JSON.parse(standardOutput)
  } catch {
    throw new Error(`${tool} hook emitted invalid JSON`)
  }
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
    context:
      typeof hookOutput?.additionalContext === "string"
        ? hookOutput.additionalContext
        : "",
  }
}

async function runHookReceipt(
  projectionRoot,
  manifest,
  plugin,
  receipt,
  input,
  workingDirectory,
) {
  const resources = [
    receipt.managed_resource,
    receipt.requirements.supporting_resource,
    ...(receipt.requirements.supporting_resources ?? []),
  ].filter((value) => typeof value === "string")
  const managedFiles = await Promise.all(
    resources.map((relativePath) =>
      readManagedFile(projectionRoot, manifest, relativePath),
    ),
  )
  const executable = managedFiles[0]
  const command = executable.path.endsWith(".sh")
    ? ["bash", executable.path]
    : [executable.path]
  return runProcess({
    command,
    environment: openCodeChildEnvironment(
      join(projectionRoot, plugin.bundle_path),
    ),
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
    return {
      type: "remote",
      url: server.url,
      enabled: true,
      headers: server.headers,
    }
  }
  if (typeof server?.command === "string") {
    return {
      type: "local",
      command: [server.command, ...(Array.isArray(server.args) ? server.args : [])].map((part) =>
        expandPluginRoot(part, pluginRoot),
      ),
      enabled: true,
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

async function configureModelContextProtocol(
  config,
  projectionRoot,
  manifest,
  client,
  environments = {},
) {
  config.mcp ??= {}
  for (const plugin of manifest.plugins) {
    const relativePath = `${plugin.bundle_path}/.mcp.json`
    if (!Object.hasOwn(manifest.file_digests, relativePath)) continue
    const sourceFile = await readManagedFile(
      projectionRoot,
      manifest,
      relativePath,
    )
    const source = JSON.parse(sourceFile.text)
    for (const [name, server] of Object.entries(source.mcpServers ?? {})) {
      if (Object.hasOwn(config.mcp, name)) {
        await logWarning(client, manifest.manager, `kept existing MCP server ${name}`, {
          plugin: plugin.name,
        })
        continue
      }
      config.mcp[name] = translateModelContextProtocolServer(
        server,
        join(projectionRoot, plugin.bundle_path),
        environments[name],
      )
    }
  }
}

async function readReceiptPayload(projectionRoot, manifest, plugin, receipt) {
  const payload = await readManagedFile(
    projectionRoot,
    manifest,
    receipt.managed_resource,
  )
  return payload.text.replaceAll(
    "{{PLUGIN_DIR}}",
    join(projectionRoot, plugin.bundle_path),
  )
}

async function resolveSessionAudience(client, sessionId) {
  if (!sessionId) throw new Error("system transform has no session ID")
  const result = await client.session.get({ path: { id: sessionId } })
  if (result?.error || !result?.data || typeof result.data !== "object") {
    throw new Error("session lookup returned no session")
  }
  return result.data.parentID ? "child" : "root"
}

function buildIdentifierContext(contract) {
  return [
    "## Alvis OpenCode V1 projection",
    "",
    `- \`${contract.canonical_skill}\` and \`${contract.canonical_command}\` map to \`${contract.projected_skill}\` and \`${contract.projected_command}\`.`,
    `- \`${contract.canonical_bundle_path}\` maps to \`${contract.projected_bundle_path}\` under this OpenCode config root.`,
    "- OpenCode child sessions are task subagents; persistent teammate identities and direct peer messaging are unavailable.",
  ].join("\n")
}

async function buildSystemContext(
  projectionRoot,
  contract,
  manifest,
  client,
  sessionId,
  workingDirectory,
) {
  let sessionAudience
  try {
    sessionAudience = await resolveSessionAudience(client, sessionId)
  } catch (error) {
    const caughtError = /** @type {Error} */ (error)
    await logWarning(client, manifest.manager, "could not resolve session audience", {
      error: caughtError.message,
    })
  }

  const contextAudience = sessionAudience === "root" ? "session" : "subagent"
  const payloads = []
  if (!sessionAudience) {
    payloads.push(buildIdentifierContext(contract))
    return payloads.join("\n\n")
  }
  for (const plugin of manifest.plugins) {
    const receipts = plugin.hooks
      .filter(
        (receipt) =>
          ["advisory", "context"].includes(receipt.enforcement_mode) &&
          receipt.audiences.includes(sessionAudience),
      )
      .sort((left, right) => left.source_order - right.source_order)
    for (const receipt of receipts) {
      if (receipt.requirements.supporting_resource !== undefined) {
        await readManagedFile(
          projectionRoot,
          manifest,
          receipt.requirements.supporting_resource,
        )
      }
      if (receipt.enforcement_mode === "advisory") {
        const advisory = await readReceiptPayload(
          projectionRoot,
          manifest,
          plugin,
          receipt,
        )
        payloads.push(
          [
            "## OpenCode host limitation: Stop hook is advisory",
            "",
            advisory.trim(),
          ].join("\n"),
        )
        continue
      }
      if (receipt.managed_resource.endsWith(".md")) {
        payloads.push(
          await readReceiptPayload(
            projectionRoot,
            manifest,
            plugin,
            receipt,
          ),
        )
        continue
      }
      const result = await runHookReceipt(
        projectionRoot,
        manifest,
        plugin,
        receipt,
        receipt.source_event === "SessionStart" ? { source: "unknown" } : {},
        workingDirectory,
      )
      const context = parseHookOutput(result, contextAudience).context
      if (context) payloads.push(context)
    }
  }
  payloads.push(buildIdentifierContext(contract))
  return payloads.join("\n\n")
}

async function isSuppressedByProjectProjection(manifest, contract, worktree) {
  if (manifest.scope !== "user" || !worktree) return false
  try {
    const projectRoot = resolve(worktree, ".opencode")
    const project = await loadProjection(projectRoot, contract)
    if (project.manifest.scope !== "project") return false
    await Promise.all(
      project.manifest.plugins.flatMap((plugin) =>
        plugin.hooks.flatMap((receipt) =>
          [
            receipt.managed_resource,
            receipt.requirements.supporting_resource,
          ]
            .filter((value) => typeof value === "string")
            .map((relativePath) =>
              readManagedFile(projectRoot, project.manifest, relativePath),
            ),
        ),
      ),
    )
    return true
  } catch {
    return false
  }
}

/**
 * reads the current session plan using OpenCode's Session.plan storage contract
 * @returns {Promise<{path: string, text: string}>} the disk-backed plan presented by plan_exit
 */
async function readSessionPlan(client, sessionID, directory, worktree) {
  const [sessionResult, projectResult] = await Promise.all([
    client.session.get({ path: { id: sessionID } }),
    client.project.current({ query: { directory } }),
  ]).catch((error) => {
    throw new Error("Plan validation is unavailable: current session metadata lookup failed", {
      cause: error,
    })
  })
  const session = sessionResult.data
  const project = projectResult.data
  if (
    typeof session?.slug !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(session.slug) ||
    !Number.isSafeInteger(session?.time?.created) ||
    session.time.created < 0 ||
    typeof project !== "object" ||
    project === null
  ) {
    throw new Error("Plan validation is unavailable: invalid current session metadata")
  }
  // mirrors Session.plan in OpenCode v1; project VCS determines plan storage
  const dataHome = process.env.XDG_DATA_HOME
  const globalData = dataHome && isAbsolute(dataHome)
    ? dataHome
    : join(homedir(), ".local", "share")
  if (project.vcs && (typeof worktree !== "string" || !isAbsolute(worktree))) {
    throw new Error("Plan validation is unavailable: missing current worktree")
  }
  const planDirectory = project.vcs
    ? join(worktree, ".opencode", "plans")
    : join(globalData, "opencode", "plans")
  const planPath = join(planDirectory, `${session.time.created}-${session.slug}.md`)
  try {
    const [path, text] = await Promise.all([
      realpath(planPath),
      readFile(planPath, "utf8"),
    ])
    return { path, text }
  } catch (error) {
    throw new Error("Plan validation is unavailable: the current session plan cannot be read", {
      cause: error,
    })
  }
}

export const AlvisMarketplace = async ({ client, directory, worktree }) => {
  const { contract, manifest } = await loadProjection(configRoot)
  if (await isSuppressedByProjectProjection(manifest, contract, worktree)) return {}

  const hookBindings = manifest.plugins.flatMap((plugin) =>
    plugin.hooks.map((receipt) => ({ plugin, receipt })),
  )
  const domainRuntimeResources = new Set(hookBindings
    .filter(({ receipt }) => receipt.enforcement_mode === "domain")
    .map(({ receipt }) => receipt.requirements.runtime_resource))
  if (domainRuntimeResources.size > 1 || domainRuntimeResources.has(undefined)) {
    throw new Error("invalid Alvis OpenCode domain runtime receipt")
  }
  const domainRuntimeResource = domainRuntimeResources.values().next().value
  const pendingAdvice = new Map()
  const pendingPlans = new Map()
  const transientDomainReceipts = new Map()
  const projectionIdentity = createHash("sha256").update(JSON.stringify(manifest.file_digests)).digest("hex")
  const domainIdentity = (sessionID, audience) => ["opencode", sessionID, configRoot, directory, audience, projectionIdentity]
  const domainRuntime = async () => {
    if (domainRuntimeResource === undefined) throw new Error("Alvis domain runtime is unavailable")
    const runtime = await readManagedFile(configRoot, manifest, domainRuntimeResource)
    return import(pathToFileURL(runtime.path).href)
  }

  const domainContext = async (sessionID, evidence, reconstruct = false) => {
    const plugins = manifest.plugins.filter((plugin) => plugin.hooks.some((receipt) => receipt.enforcement_mode === "domain"))
    if (plugins.length === 0) return ""
    let audience
    try { audience = await resolveSessionAudience(client, sessionID) }
    catch { return "" }
    for (const plugin of plugins) {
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
    const params = {
      plugins: plugins.map((plugin) => ({ name: plugin.name, path: join(configRoot, plugin.bundle_path) })),
      audience: audience === "root" ? "main" : "subagent", cwd: directory, evidence,
      receipt: transientReceipt ?? readDomainReceipt(identity),
    }
    const result = resolveDomainContext({ ...params, reconstruct })
    if (!reconstruct) {
      if (writeDomainReceipt(identity, result.receipt)) transientDomainReceipts.delete(receiptKey)
      else transientDomainReceipts.set(receiptKey, result.receipt)
      return result.context
    }
    // recover already acknowledged state; reconstructed content does not advance delivery hashes
    if (transientReceipt && writeDomainReceipt(identity, transientReceipt)) transientDomainReceipts.delete(receiptKey)
    // system transforms reconstruct active context; they never acknowledge incremental delivery
    return result.context
  }

  const adviceKey = (sessionID, callID) => `${sessionID}\0${callID}`
  const clearSessionAdvice = (sessionID) => {
    const prefix = `${sessionID}\0`
    for (const key of pendingAdvice.keys()) {
      if (key.startsWith(prefix)) pendingAdvice.delete(key)
    }
    for (const key of pendingPlans.keys()) {
      if (key.startsWith(prefix)) pendingPlans.delete(key)
    }
  }

  const audienceForToolCall = async (bindings, sessionID) => {
    if (
      bindings.every(
        ({ receipt }) =>
          receipt.audiences.includes("root") &&
          receipt.audiences.includes("child"),
      )
    ) {
      return undefined
    }
    try {
      return await resolveSessionAudience(client, sessionID)
    } catch (error) {
      const exception = /** @type {Error} */ (error)
      await logWarning(client, manifest.manager, "could not resolve hook audience", {
        error: exception.message,
      })
      return null
    }
  }

  const bindingsForTool = async (enforcementMode, input) => {
    const matching = hookBindings.filter(
      ({ receipt }) =>
        receipt.enforcement_mode === enforcementMode &&
        receipt.tool_aliases.includes(input.tool),
    )
    const audience = await audienceForToolCall(matching, input.sessionID)
    return matching.filter(
      ({ receipt }) => audience === undefined || receipt.audiences.includes(audience),
    )
  }

  return {
    dispose: async () => {
      pendingAdvice.clear()
      pendingPlans.clear()
      transientDomainReceipts.clear()
    },
    event: async ({ event }) => {
      if (event.type === "session.idle") {
        clearSessionAdvice(event.properties.sessionID)
      }
      if (event.type === "session.deleted") {
        clearSessionAdvice(event.properties.info.id)
        if (manifest.plugins.some((plugin) => plugin.hooks.some((receipt) => receipt.enforcement_mode === "domain"))) {
          const { deleteDomainReceipt } = await domainRuntime()
          for (const audience of ["root", "child"]) {
            const identity = domainIdentity(event.properties.info.id, audience)
            transientDomainReceipts.delete(JSON.stringify(identity))
            deleteDomainReceipt(identity)
          }
        }
      }
    },
    config: async (config) =>
      configureModelContextProtocol(config, configRoot, manifest, client, contract.opencode_mcp_environment),
    "chat.message": async (input, output) => {
      if (typeof output.message?.id !== "string") {
        throw new Error("OpenCode chat.message output has no message ID")
      }
      const prompt = output.parts
        .filter(
          (part) =>
            part?.type === "text" &&
            part.synthetic !== true &&
            typeof part.text === "string",
        )
        .map((part) => part.text)
        .join("\n")
      await domainContext(input.sessionID, { prompt })
      for (const { plugin, receipt } of hookBindings.filter(
        ({ receipt }) => receipt.enforcement_mode === "prompt",
      )) {
        const result = await runHookReceipt(
          configRoot,
          manifest,
          plugin,
          receipt,
          {
            approval_origin: "opencode-v1",
            approval_reference: `session:${input.sessionID}:message:${output.message.id}`,
            hook_event_name: "UserPromptSubmit",
            prompt,
            session_id: input.sessionID,
          },
          directory,
        )
        const context = parseHookOutput(result, "prompt").context
        if (context) {
          output.parts.push({
            id: createOpenCodePartId(),
            messageID: output.message.id,
            sessionID: input.sessionID,
            type: "text",
            text: context,
            synthetic: true,
          })
        }
      }
    },
    "experimental.chat.system.transform": async (input, output) => {
      const context = await buildSystemContext(
        configRoot,
        contract,
        manifest,
        client,
        input.sessionID,
        directory,
      )
      output.system.push(context)
      const activeContext = await domainContext(input.sessionID, {}, true)
      if (activeContext) output.system.push(activeContext)
    },
    "tool.execute.before": async (input, output) => {
      const advice = []
      let currentPlan
      for (const { plugin, receipt } of await bindingsForTool("before", input)) {
        const toolInput = input.tool === "plan_exit"
          ? {
              ...output.args,
              plan: (currentPlan ??= await readSessionPlan(
                client,
                input.sessionID,
                directory,
                worktree,
              )).text,
            }
          : output.args
        const result = await runHookReceipt(
          configRoot,
          manifest,
          plugin,
          receipt,
          { tool_input: toolInput, tool_name: input.tool },
          directory,
        )
        const parsed = parseHookOutput(result, input.tool)
        if (parsed.advice) advice.push(parsed.advice)
      }
      const activatedContext = await domainContext(input.sessionID, { tool_name: input.tool, tool_input: output.args })
      if (activatedContext) throw new Error(`${activatedContext}\n\nRead and follow this domain context before retrying the operation.`)
      if (advice.length > 0) {
        pendingAdvice.set(adviceKey(input.sessionID, input.callID), advice)
      }
      if (input.tool === "plan_exit" && currentPlan !== undefined) {
        pendingPlans.set(adviceKey(input.sessionID, input.callID), currentPlan)
      }
    },
    "tool.execute.after": async (input, output) => {
      const key = adviceKey(input.sessionID, input.callID)
      const advice = pendingAdvice.get(key) ?? []
      pendingAdvice.delete(key)
      const approvedPlan = pendingPlans.get(key)
      pendingPlans.delete(key)
      for (const { plugin, receipt } of await bindingsForTool("after", input)) {
        const approvalReceipt = receipt.managed_resource.endsWith(
          "/hooks/scripts/approve-plan",
        )
        if (
          approvalReceipt &&
          input.tool === "plan_exit" &&
          (approvedPlan === undefined ||
            output.title !== "Switching to build agent" ||
            output.output !==
              "User approved switching to build agent. Wait for further instructions.")
        ) {
          continue
        }
        if (approvalReceipt && input.tool === "plan_exit") {
          let currentPlan
          try {
            currentPlan = await readSessionPlan(
              client,
              input.sessionID,
              directory,
              worktree,
            )
          } catch (error) {
            throw new Error(
              "Plan approval is unavailable: the approved plan cannot be verified after exit",
              { cause: error },
            )
          }
          if (
            currentPlan.path !== approvedPlan.path ||
            currentPlan.text !== approvedPlan.text
          ) {
            throw new Error(
              "Plan approval is stale: the current plan changed after validation; validate and approve the revised plan",
            )
          }
        }
        const exitCode =
          output.metadata?.exit_code ??
          output.metadata?.exitCode ??
          output.metadata?.exit ??
          output.metadata?.code
        const hookInput = approvalReceipt && input.tool === "plan_exit"
          ? {
              approval_origin: "opencode-v1",
              approval_reference: `session:${input.sessionID}:call:${input.callID}`,
              hook_event_name: "PostToolUse",
              session_id: input.sessionID,
              tool_name: "plan_exit",
              tool_response: {
                isAgent: false,
                plan: approvedPlan.text,
                plan_file_path: approvedPlan.path,
              },
            }
          : {
              exit_code: exitCode,
              tool_input: input.args,
              tool_name: input.tool,
              tool_output: {
                ...output.metadata,
                exit_code: exitCode,
                output: output.output,
              },
            }
        const result = await runHookReceipt(
          configRoot,
          manifest,
          plugin,
          receipt,
          hookInput,
          directory,
        )
        const parsed = parseHookOutput(result, input.tool)
        if (parsed.advice) advice.push(parsed.advice)
      }
      if (advice.length > 0) {
        output.output = [output.output, "Alvis hook advice:", ...advice].join(
          "\n\n",
        )
      }
    },
  }
}
