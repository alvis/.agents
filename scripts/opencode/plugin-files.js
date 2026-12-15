import { lstat, readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, join, relative, sep } from "node:path"

/**
 * @typedef {object} PluginFile one plugin file as the reader returns it
 * @property {string} path real path of the file, safe to execute or import
 * @property {string} text UTF-8 content
 */

/**
 * @typedef {object} PluginFileReader
 * @property {(relativePath: string) => Promise<PluginFile>} read reads a file, refusing when it is absent
 * @property {(relativePath: string) => Promise<PluginFile | undefined>} readIfPresent reads a file that may legitimately be absent; every other failure still refuses
 */

/**
 * tells whether a link entry resolves to a directory
 *
 * a listing that does not follow links would silently skip what such a link holds, so a listing refuses it
 * @param {string} path absolute path of a link entry
 * @returns {Promise<boolean>} true when the link resolves to a directory; a dangling link and a link to a file are false
 */
export async function isDirectoryLink(path) {
  return (await stat(path).catch(() => undefined))?.isDirectory() === true
}

/**
 * creates the one reader through which every plugin file is read, so that nothing outside `<repo>/plugins/` is ever loaded
 *
 * a path is relative to `<repo>/plugins/` and its real path, after following symlinks, must stay inside the real `<repo>/plugins/`
 * @param {string} repoRoot marketplace checkout holding `plugins/`
 * @returns {PluginFileReader} the contained reader
 */
export function createPluginFileReader(repoRoot) {
  const pluginsRoot = join(repoRoot, "plugins")

  /**
   * resolves a plugin path to its contained real path
   * @param {string} relativePath path relative to `<repo>/plugins/`
   * @returns {Promise<string | undefined>} the real path, or undefined when nothing exists there
   */
  async function locate(relativePath) {
    if (typeof relativePath !== "string" || relativePath === "" || isAbsolute(relativePath) || relativePath.split(/[\\/]/).includes("..")) {
      throw new Error(`unsafe plugin path ${relativePath}`)
    }
    const target = join(pluginsRoot, relativePath)
    let resolvedFile
    try {
      resolvedFile = await realpath(target)
    } catch (error) {
      // a link whose target is missing is not an absent file: its target may lie outside plugins/, so it refuses
      const absent = /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT" && (await lstat(target).catch(() => undefined)) === undefined
      if (absent) return undefined
      throw new Error(`unreadable plugin path ${relativePath}`, { cause: error })
    }
    const containment = relative(await realpath(pluginsRoot), resolvedFile)
    // `..x` is a legal name inside the root, so only a whole `..` segment, or another volume, is an escape
    if (containment === ".." || containment.startsWith(`..${sep}`) || isAbsolute(containment)) {
      throw new Error(`plugin path escapes plugins ${relativePath}`)
    }
    return resolvedFile
  }

  /**
   * reads a located file
   * @param {string} relativePath path relative to `<repo>/plugins/`, for the refusal message
   * @param {string} resolvedFile the contained real path
   * @returns {Promise<PluginFile>} the file
   */
  async function load(relativePath, resolvedFile) {
    let content
    try {
      content = await readFile(resolvedFile)
    } catch (error) {
      throw new Error(`unreadable plugin path ${relativePath}`, { cause: error })
    }
    return { path: resolvedFile, text: content.toString("utf8") }
  }

  return {
    async read(relativePath) {
      const resolvedFile = await locate(relativePath)
      if (resolvedFile === undefined) throw new Error(`missing plugin file ${relativePath}`)
      return load(relativePath, resolvedFile)
    },
    async readIfPresent(relativePath) {
      const resolvedFile = await locate(relativePath)
      return resolvedFile === undefined ? undefined : load(relativePath, resolvedFile)
    },
  }
}
