/** @import { PluginFileReader } from "./plugin-files.js" */
import { join } from "node:path"
import { resolvePluginHooks } from "./plugin-hooks.js"
import { MarketplaceError, readMarketplace, selectMarketplacePlugins } from "../../plugins/essential/scripts/marketplace.ts"

/**
 * @typedef {object} PluginModel one loaded marketplace plugin
 * @property {string} name marketplace plugin name
 * @property {string} root `<repo>/plugins/<name>`
 * @property {Record<string, any>[]} hooks resolved hook receipts
 */

/**
 * chooses the plugins to load and returns each with its dependencies first
 *
 * the marketplace rules, essential always included and every plugin loaded when none are requested, belong to Essential's marketplace module
 * @param {object} params selection inputs
 * @param {Record<string, any>} params.contract the OpenCode projection contract, which the hook receipts resolve against
 * @param {string} params.repoRoot marketplace checkout
 * @param {PluginFileReader} params.reader contained plugin file reader
 * @param {unknown} params.requested the `options.plugins` value
 * @returns {Promise<PluginModel[]>} the plugin models in load order
 */
export async function loadPlugins({ contract, repoRoot, reader, requested }) {
  if (requested !== undefined && (!Array.isArray(requested) || !requested.every((name) => typeof name === "string"))) {
    throw new Error("options.plugins must be an array of plugin names")
  }
  let names
  try {
    names = selectMarketplacePlugins(readMarketplace(repoRoot), requested)
  } catch (error) {
    if (error instanceof MarketplaceError) throw new Error(`Alvis marketplace refused: ${error.message}`, { cause: error })
    throw error
  }
  // the marketplace module reads each plugin manifest itself, so the contained reader checks the same files once more
  await Promise.all(names.map((name) => reader.read(`${name}/.claude-plugin/plugin.json`)))
  const plugins = names.map((name) => ({ name, root: join(repoRoot, "plugins", name), hooks: [] }))
  return resolvePluginHooks({ contract, plugins, reader })
}
