/** @import { PluginFileReader } from "./plugin-files.js" */
/** @import { PluginModel } from "./plugin-selection.js" */
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { isDirectoryLink } from "./plugin-files.js"
import { resolveHookReceipts } from "../opencode_hook_receipts.ts"

const skillManifestPattern = /^skills\/[^/]+\/SKILL\.md$/

/**
 * resolves each plugin's hook receipts from its own `hooks/hooks.json` and skill frontmatter
 *
 * every file the receipts module will parse is read through the contained reader first, so a link escaping `<repo>/plugins/` refuses
 * @param {object} params resolution inputs
 * @param {Record<string, any>} params.contract the OpenCode projection contract
 * @param {readonly PluginModel[]} params.plugins the selected plugins in load order
 * @param {PluginFileReader} params.reader contained plugin file reader
 * @returns {Promise<PluginModel[]>} the same plugins with their receipts
 */
export async function resolvePluginHooks({ contract, plugins, reader }) {
  const entries = await Promise.all(plugins.map(async (plugin) => [plugin.name, await listPluginFiles(plugin.root)]))
  const pluginFilesByName = Object.fromEntries(entries)
  return Promise.all(plugins.map(async (plugin) => {
    const pluginFiles = pluginFilesByName[plugin.name]
    const sources = pluginFiles.filter((path) => path === "hooks/hooks.json" || skillManifestPattern.test(path))
    await Promise.all(sources.map((path) => reader.read(`${plugin.name}/${path}`)))
    const hooks = resolveHookReceipts({ contract, pluginFiles, pluginFilesByName, pluginName: plugin.name, pluginRoot: plugin.root })
    return { ...plugin, hooks: [...hooks] }
  }))
}

/**
 * lists a plugin's files, file links included and not followed, as the receipts module expects
 * @param {string} root the plugin directory
 * @param {string} [directory] the directory being listed
 * @returns {Promise<string[]>} slash-separated paths relative to the plugin root; a link to a directory refuses, because it would hide its files
 */
async function listPluginFiles(root, directory = root) {
  const found = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await listPluginFiles(root, path))
    else if (entry.isSymbolicLink() && await isDirectoryLink(path)) throw new Error(`plugin contains a link to a directory: ${path}`)
    else found.push(path.slice(root.length + 1).split("\\").join("/"))
  }
  return found
}
