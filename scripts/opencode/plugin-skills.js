/** @import { CommandDefinition, Plugin, SkillEditor } from "@opencode/plugin" */
/** @import { PluginFileReader } from "./plugin-files.js" */
/** @import { PluginModel } from "./plugin-selection.js" */
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { isDirectoryLink } from "./plugin-files.js"

// skills and commands keep their canonical `<plugin>:<skill>` name, which OpenCode 2.5.1 registers and lists; there is no dash-name fallback
const skillSeparator = ":"
// OpenCode refuses a longer skill name
const maxSkillNameLength = 64

/**
 * @typedef {object} PluginSkill one skill ready to register
 * @property {string} id host skill id, `<plugin>:<skill>`
 * @property {string} name host skill name, the same as the id so the native skill tool and the command agree
 * @property {string} description the frontmatter description on one line
 * @property {string} path real path of the SKILL.md
 * @property {string} content the SKILL.md body after its frontmatter
 */

/**
 * reads the skills of the selected plugins through the contained reader
 * @param {object} params discovery inputs
 * @param {readonly PluginModel[]} params.plugins the selected plugins
 * @param {PluginFileReader} params.reader contained plugin file reader
 * @returns {Promise<PluginSkill[]>} every skill in plugin load order, then directory name order
 */
export async function loadSkills({ plugins, reader }) {
  const skills = []
  for (const plugin of plugins) {
    for (const directory of await listSkillDirectories(plugin.root)) {
      const file = await reader.readIfPresent(`${plugin.name}/skills/${directory}/SKILL.md`)
      if (file === undefined) continue
      const name = [plugin.name, directory].join(skillSeparator)
      if (name.length > maxSkillNameLength) throw new Error(`OpenCode skill name exceeds ${maxSkillNameLength} characters: ${name}`)
      skills.push({ id: name, name, path: file.path, ...parseSkill(file.text, file.path) })
    }
  }
  return skills
}

/**
 * registers every skill and one command per skill, refusing a name the host already holds for something else
 *
 * the host replaces a duplicate silently, so a collision is found here, at setup; registering the same skill again, as a second setup at one location does, is idempotent
 * @param {object} params registration inputs
 * @param {Plugin.Context} params.context the host plugin context
 * @param {readonly PluginSkill[]} params.skills the skills to register
 * @returns {Promise<unknown[]>} the host registrations
 */
export async function registerSkills({ context, skills }) {
  const commands = skills.map((skill) => buildCommand(context, skill))
  await refuseCollisions(context, skills, commands)
  return Promise.all([
    context.skill.transform((editor) => addSkills(editor, skills)),
    context.command.transform((editor) => { for (const command of commands) editor.add(command) }),
  ])
}

async function listSkillDirectories(pluginRoot) {
  let entries
  try {
    entries = await readdir(join(pluginRoot, "skills"), { withFileTypes: true })
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return []
    throw error
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink() && await isDirectoryLink(join(pluginRoot, "skills", entry.name))) {
      throw new Error(`skills folder contains a link to a directory: ${join(pluginRoot, "skills", entry.name)}`)
    }
  }
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
}

/**
 * splits a SKILL.md into its one-line frontmatter description and the body after the frontmatter
 * @param {string} text the SKILL.md text
 * @param {string} source the file, for messages
 * @returns {{ description: string, content: string }} the description and body
 */
function parseSkill(text, source) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  if (lines[0]?.trim() !== "---") throw new Error(`skill has no YAML frontmatter: ${source}`)
  const closing = lines.findIndex((line, index) => index > 0 && line.trim() === "---")
  if (closing === -1) throw new Error(`skill frontmatter is not closed: ${source}`)
  const frontmatter = lines.slice(1, closing)
  if (frontmatter.filter((line) => /^name\s*:/.test(line)).length !== 1) {
    throw new Error(`skill requires exactly one frontmatter name: ${source}`)
  }
  const match = /^description:\s*(.+)$/m.exec(frontmatter.join(""))
  if (match === null) throw new Error(`skill description missing: ${source}`)
  // a block scalar would register as its indicator, and the model chooses a skill by this text
  if (/^[>|](?:[+-]?\d*|\d+[+-])(?:\s+#.*)?$/.test(match[1].trim())) throw new Error(`skill description must be one line: ${source}`)
  const quoted = /^(['"])(.*)\1$/.exec(match[1].trim())
  const description = (quoted?.[2] ?? match[1]).trim().split(/\s+/).filter(Boolean).join(" ")
  return { description, content: lines.slice(closing + 1).join("") }
}

/**
 * builds the command that hands one skill to the model
 * @param {Plugin.Context} context the host plugin context
 * @param {PluginSkill} skill the skill the command loads
 * @returns {CommandDefinition} the command
 */
function buildCommand(context, skill) {
  return {
    name: skill.name,
    description: `Load and run ${skill.name}: ${skill.description}`,
    // the host default for delivery is steer, so the invocation's own delivery passes through
    execute: (input) => context.session.synthetic({
      sessionID: input.sessionID,
      text: [`Load the \`${skill.name}\` skill with the native skill tool, follow it exactly, and apply it to:`, "", input.prompt.text, ""].join("\n"),
      delivery: input.delivery,
    }),
  }
}

async function refuseCollisions(context, skills, commands) {
  const [hostSkills, hostCommands] = await Promise.all([context.skill.list(), context.command.list()])
  for (const skill of skills) assertSkillFree(hostSkills.data.find((candidate) => candidate.id === skill.id), skill)
  // a command lists no owner and its description follows the SKILL.md, so a held command is ours when the skill of the same id is held from the same file
  const ownedIds = new Set(hostSkills.data.filter((held) => skills.some((skill) => skill.id === held.id && skill.path === held.path)).map((held) => held.id))
  for (const command of commands) {
    if (hostCommands.data.some((held) => held.name === command.name) && !ownedIds.has(command.name)) {
      throw new Error(`command name collision: ${command.name} is already registered`)
    }
  }
}

/**
 * adds each skill, replacing this same skill if an earlier setup added it
 * @param {SkillEditor} editor the host skill editor
 * @param {readonly PluginSkill[]} skills the skills to add
 */
function addSkills(editor, skills) {
  for (const skill of skills) {
    assertSkillFree(editor.get(skill.id), skill)
    editor.add(skill)
  }
}

/**
 * refuses a skill id held by a different SKILL.md; the same file again is this adapter's own earlier registration
 * @param {{ path: string } | undefined} held the skill the host already holds under the id
 * @param {PluginSkill} skill the skill to register
 */
function assertSkillFree(held, skill) {
  if (held !== undefined && held.path !== skill.path) throw new Error(`skill name collision: ${skill.id} is already registered from ${held.path}`)
}
