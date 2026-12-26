import { type CLI, CliError, execute, type ExecuteOptions, generateScript, l, SHELLS } from '@lickle/cmd'
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadFileCommands, type Modules } from './load.ts'

/** Hidden first argument that launchers use to run a file: `lickle __exec <state> <file> [args...]`. */
export const EXEC_MARKER = '__exec'

const COMMAND_NAME = /^[A-Za-z]\w*(?:-\w+)*$/

export const defaultState = (): string => {
  const xdg = process.env['XDG_STATE_HOME']
  return path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), '.local/state'), 'lickle')
}

/**
 * Where a project's launchers, completions and approved hash live. It mirrors the project's own path so
 * that shell hooks can find it without hashing or starting a process.
 */
const recordDir = (state: string, project: string): string => path.join(state, project, '.lickle')

const isDirectory = (dir: string): Promise<boolean> =>
  fs.stat(dir).then(
    (stat) => stat.isDirectory(),
    () => false,
  )

/** The nearest directory containing `.lickle`, resolved the same way as in the shell hooks. */
export const findProject = async (cwd: string): Promise<string | undefined> => {
  for (let dir = await fs.realpath(cwd); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (await isDirectory(path.join(dir, '.lickle'))) return dir
  }
  return undefined
}

/** A link that is dangling or points to a directory is identified by its target. */
const readEntry = async (file: string, entry: Dirent): Promise<Uint8Array | string> =>
  entry.isSymbolicLink() ? fs.readFile(file).catch(() => fs.readlink(file)) : fs.readFile(file)

/** Hash the names and contents of everything in `.lickle`, so that any change needs approving again. */
export const hashProject = async (project: string): Promise<string> => {
  const root = path.join(project, '.lickle')
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true })
  const files = entries
    .filter((entry) => entry.isFile() || entry.isSymbolicLink())
    .map((entry) => ({ entry, file: path.join(entry.parentPath, entry.name) }))
    .filter(({ entry, file }) => entry.name !== '.DS_Store' && !file.split(path.sep).includes('node_modules'))
    .sort((a, b) => (a.file < b.file ? -1 : 1))

  const hash = createHash('sha256')
  for (const { entry, file } of files) {
    const content = await readEntry(file, entry)
    hash.update(`${JSON.stringify(path.relative(root, file))} ${content.length}\n`).update(content)
  }
  return hash.digest('hex')
}

/** Whether a file is a command. `index.ts` and names such as `_shared.ts` are left for helpers. */
export const isCommandFile = (file: string): boolean =>
  file.endsWith('.ts') && file !== 'index.ts' && COMMAND_NAME.test(file.slice(0, -3))

const commandFiles = async (project: string): Promise<{ name: string; file: string }[]> => {
  const root = path.join(project, '.lickle')
  return (await fs.readdir(root))
    .filter(isCommandFile)
    .map((file) => ({ name: file.slice(0, -3), file: path.join(root, file) }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

const requireProject = async (cwd: string): Promise<string> => {
  const project = await findProject(cwd)
  if (!project) throw new CliError('No .lickle directory found here or in any parent directory')
  if (/[:\n]/.test(project)) throw new CliError(`Cannot add commands from ${project}: PATH entries cannot contain ":"`)
  return project
}

/** Approve a project's current files and write a launcher for each. Never runs any of its code. */
export const allow = async (
  cwd: string,
  state: string,
  entry: string,
): Promise<{ added: string[]; skipped: string[] }> => {
  const project = await requireProject(cwd)
  const record = recordDir(state, project)
  const otherPaths = (process.env['PATH'] ?? '')
    .split(':')
    .filter((dir) => !dir.startsWith(`${state}/`))
    .join(':')

  await fs.rm(record, { recursive: true, force: true })
  for (const dir of ['bin', ...SHELLS]) await fs.mkdir(path.join(record, dir), { recursive: true, mode: 0o700 })
  // Hashed before listing, so a file added in between is refused rather than silently approved.
  await fs.writeFile(path.join(record, 'hash'), await hashProject(project))

  const added: string[] = []
  const skipped: string[] = []
  for (const { name, file } of await commandFiles(project)) {
    if (Bun.which(name, { PATH: otherPaths })) {
      skipped.push(name)
      continue
    }
    const command = ['bun', '--config=/dev/null', entry, EXEC_MARKER, state, file].map(shellQuote).join(' ')
    await fs.writeFile(path.join(record, 'bin', name), `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o755 })
    for (const shell of SHELLS) {
      const script = generateScript(shell, { name, commands: [] }, { id: `lickle_cmd_${name}` })
      await fs.writeFile(path.join(record, shell, name), script)
    }
    added.push(name)
  }
  return { added, skipped }
}

/** Withdraw approval and stop the hooks from mentioning the project. */
export const deny = async (cwd: string, state: string): Promise<string> => {
  const project = await requireProject(cwd)
  const record = recordDir(state, project)
  await fs.rm(record, { recursive: true, force: true })
  await fs.mkdir(record, { recursive: true, mode: 0o700 })
  await fs.writeFile(path.join(record, 'denied'), '')
  return project
}

/** Run a command file on behalf of its launcher, refusing if anything changed since it was approved. */
export const execFile = async (
  state: string,
  file: string,
  args: readonly string[],
  options: ExecuteOptions & { modules?: Modules } = {},
): Promise<number> => {
  const { modules, ...rest } = options
  const stderr = options.stderr ?? ((text: string) => console.error(text))
  const project = path.dirname(path.dirname(file))
  const approved = await fs.readFile(path.join(recordDir(state, project), 'hash'), 'utf8').catch(() => undefined)
  if (approved === undefined || approved !== (await hashProject(project))) {
    stderr(`lickle: ${project}/.lickle has changed since it was allowed. Review it, then run "lickle allow".`)
    return 1
  }

  const name = path.basename(file, '.ts')
  const [first, ...others] = await loadFileCommands(file, modules)
  if (!first) {
    stderr(`lickle: ${file} does not export any commands`)
    return 1
  }
  // A single command is the program itself, several become its subcommands.
  const root: CLI.Any = others.length === 0 ? { ...first, name } : l(name, '', [first, ...others])
  return execute(root, args, rest)
}
