import { type CLI, CliError, execute, type ExecuteOptions, generateScript, cmd, SHELLS } from '../cmd/index.ts'
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { loadFileCommands, type Modules } from './load.ts'

/** Hidden first argument that launchers use to run a file: `lickle __exec <state> <file> [args...]`. */
export const EXEC_MARKER = '__exec'

/** Hidden first argument that `--trust-all` launchers use to run a file without checking it: `lickle __run <file>`. */
export const RUN_MARKER = '__run'

/** Hidden first argument that `--trust-all` hooks use to update a project's launchers: `lickle __sync <project>`. */
export const SYNC_MARKER = '__sync'

/** Unchecked launchers are kept apart, so that nothing stays approved once a hook stops using `--trust-all`. */
export const trustAllState = (state: string): string => path.join(state, '.trust-all')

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

/** A directory and its parents, closest first, except for the filesystem root. */
const ancestors = (dir: string): string[] => (dir === path.dirname(dir) ? [] : [dir, ...ancestors(path.dirname(dir))])

const exists = (file: string): Promise<boolean> =>
  fs.stat(file).then(
    () => true,
    () => false,
  )

/**
 * The directories containing a `.lickle` between `cwd` and the project root, which is the nearest one with a `.git`.
 * Closest first, and only the closest when there is no root. The shell hooks follow the same rules.
 */
export const findProjects = async (cwd: string): Promise<string[]> => {
  const projects: string[] = []
  for (const dir of ancestors(await fs.realpath(cwd))) {
    if (await isDirectory(path.join(dir, '.lickle'))) projects.push(dir)
    if (await exists(path.join(dir, '.git'))) return projects
  }
  return projects.slice(0, 1)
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

interface CommandFile {
  name: string
  file: string
}

const commandFilesIn = async (dir: string): Promise<CommandFile[]> =>
  (await fs.readdir(dir))
    .filter(isCommandFile)
    .map((file) => ({ name: file.slice(0, -3), file: path.join(dir, file) }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))

export const commandFiles = (project: string): Promise<CommandFile[]> => commandFilesIn(path.join(project, '.lickle'))

/** Run lickle itself. The empty config stops a project's bunfig.toml from preloading code. */
export const lickleCommand = (entry: string): string[] => ['bun', '--config=/dev/null', entry]

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

const checkProject = (project: string): void => {
  if (/[:\n]/.test(project)) throw new CliError(`Cannot add commands from ${project}: PATH entries cannot contain ":"`)
}

const requireProjects = async (cwd: string): Promise<string[]> => {
  const projects = await findProjects(cwd)
  if (projects.length === 0) throw new CliError('No .lickle directory found between here and the project root')
  projects.forEach(checkProject)
  return projects
}

export interface Allowed {
  project: string
  added: string[]
  /** Commands left out because their name is already taken. */
  skipped: string[]
}

/** Whether launchers were written since files were last added to or removed from `.lickle`, as the hooks check it. */
const isCurrent = async (record: string, project: string): Promise<boolean> => {
  const [bin, source] = await Promise.all([fs.stat(path.join(record, 'bin')), fs.stat(path.join(project, '.lickle'))])
  return bin.mtimeMs > source.mtimeMs
}

/** Move a directory into place, swapping out any existing one so that other shells hardly ever find it missing. */
const moveInto = async (from: string, to: string, keepExisting: () => Promise<boolean>): Promise<void> => {
  const old = `${from}.old`
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await fs.rename(from, to)
      } catch (err) {
        const { code } = err as NodeJS.ErrnoException
        if (attempt === 20 || (code !== 'ENOTEMPTY' && code !== 'EEXIST')) throw err
      }
      // Another shell may be swapping it at the same time, in which case it can be gone again by now.
      if (await keepExisting().catch(() => false)) return
      await fs.rm(old, { recursive: true, force: true })
      await fs.rename(to, old).catch(() => {})
    }
  } finally {
    for (const dir of [from, old]) await fs.rm(dir, { recursive: true, force: true })
  }
}

/** The PATH without our own entries. Commands on it are never replaced. */
const pathWithout = (state: string): string =>
  (process.env['PATH'] ?? '')
    .split(':')
    .filter((dir) => !dir.startsWith(`${state}/`))
    .join(':')

/** The files that make up a command in a record, by relative path: its launcher and a completion script per shell. */
const recordFiles = (name: string, command: readonly string[]): [file: string, content: string][] => [
  [path.join('bin', name), `#!/bin/sh\nexec ${command.map(shellQuote).join(' ')} "$@"\n`],
  ...SHELLS.map((shell): [string, string] => [
    path.join(shell, name),
    generateScript(shell, { name, commands: [] }, { id: `lickle_cmd_${name}` }),
  ]),
]

const writeRecordFiles = async (record: string, files: readonly [file: string, content: string][]): Promise<void> => {
  for (const dir of ['bin', ...SHELLS]) await fs.mkdir(path.join(record, dir), { recursive: true, mode: 0o700 })
  for (const [file, content] of files)
    await fs.writeFile(path.join(record, file), content, { mode: file.startsWith('bin/') ? 0o755 : 0o644 })
}

/** Write a project's launchers. They check its files against the current ones, unless told to trust everything. */
const writeRecord = async (project: string, state: string, entry: string, trustAll = false): Promise<Allowed> => {
  const target = recordDir(trustAll ? trustAllState(state) : state, project)
  // Built aside and moved into place, as several shells may do this at once.
  const record = `${target}.${process.pid}`
  const otherPaths = pathWithout(state)

  await fs.rm(record, { recursive: true, force: true })
  await writeRecordFiles(record, [])
  // Hashed before listing, so a file added in between is refused rather than silently approved.
  if (!trustAll) await fs.writeFile(path.join(record, 'hash'), await hashProject(project))

  const added: string[] = []
  const skipped: string[] = []
  for (const { name, file } of await commandFiles(project)) {
    if (Bun.which(name, { PATH: otherPaths })) {
      skipped.push(name)
      continue
    }
    const command = [...lickleCommand(entry), ...(trustAll ? [RUN_MARKER, file] : [EXEC_MARKER, state, file])]
    await writeRecordFiles(record, recordFiles(name, command))
    added.push(name)
  }

  await moveInto(record, target, async () => trustAll && (await isCurrent(target, project)))
  return { project, added, skipped }
}

/**
 * Write launchers for files that are commands everywhere, given by path or as a directory of them. They run without
 * approval, as whoever set up the hook chose them. Never runs any of their code. Problems are only reported, so that
 * one bad path does not cost a shell its hook. Returns the record for the hook to use, if there are any commands.
 */
export const writeGlobals = async (
  paths: readonly string[],
  state: string,
  entry: string,
  warn: (text: string) => void,
): Promise<string | undefined> => {
  const otherPaths = pathWithout(state)
  const found = new Map<string, string>()
  for (const target of paths) {
    if (!(await exists(target))) {
      warn(`lickle: ${target} does not exist`)
      continue
    }
    const isDir = await isDirectory(target)
    if (!isDir && !isCommandFile(path.basename(target))) {
      warn(`lickle: ${target} cannot be used as a command, which needs a name such as deploy.ts`)
      continue
    }
    const files = isDir ? await commandFilesIn(target) : [{ name: path.basename(target, '.ts'), file: target }]
    for (const { name, file } of files) {
      if (found.has(name)) warn(`lickle: skipped ${file}, as ${found.get(name)} has the same name`)
      else if (Bun.which(name, { PATH: otherPaths }))
        warn(`lickle: skipped ${file}, as ${name} is already on your PATH`)
      else found.set(name, file)
    }
  }
  if (found.size === 0) return undefined

  const files = [...found].flatMap(([name, file]) => recordFiles(name, [...lickleCommand(entry), RUN_MARKER, file]))
  // Named after its content, so shells with different commands do not affect each other and most have nothing to write.
  const id = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16)
  const target = path.join(state, '.global', id)
  if (await isDirectory(target)) return target
  const record = `${target}.${process.pid}`
  await writeRecordFiles(record, files)
  await moveInto(record, target, () => isDirectory(target))
  return target
}

/** Update a project's launchers for `--trust-all` hooks. Never runs any of its code. */
export const sync = async (project: string, state: string, entry: string): Promise<void> => {
  checkProject(project)
  await writeRecord(project, state, entry, true)
}

/** Approve the current files of every `.lickle` in use and write a launcher for each. Never runs any of their code. */
export const allow = async (cwd: string, state: string, entry: string): Promise<Allowed[]> => {
  const allowed: Allowed[] = []
  for (const project of await requireProjects(cwd)) allowed.push(await writeRecord(project, state, entry))
  return allowed
}

/** Withdraw approval of every `.lickle` in use and stop the hooks from mentioning them. */
export const deny = async (cwd: string, state: string): Promise<string[]> => {
  const projects = await requireProjects(cwd)
  for (const project of projects) {
    const record = recordDir(state, project)
    await fs.rm(record, { recursive: true, force: true })
    await fs.mkdir(record, { recursive: true, mode: 0o700 })
    await fs.writeFile(path.join(record, 'denied'), '')
  }
  return projects
}

export interface RunFileOptions extends ExecuteOptions {
  modules?: Modules
}

/** Whether a project was allowed and nothing in its `.lickle` has changed since. */
export const isApproved = async (state: string, project: string): Promise<boolean> => {
  const approved = await fs.readFile(path.join(recordDir(state, project), 'hash'), 'utf8').catch(() => undefined)
  return approved !== undefined && approved === (await hashProject(project))
}

/** Run a command file on behalf of its launcher, refusing if anything changed since it was approved. */
export const execFile = async (
  state: string,
  file: string,
  args: readonly string[],
  options: RunFileOptions = {},
): Promise<number> => {
  const stderr = options.stderr ?? ((text: string) => console.error(text))
  const project = path.dirname(path.dirname(file))
  if (!(await isApproved(state, project))) {
    stderr(`lickle: ${project}/.lickle has changed since it was allowed. Review it, then run "lickle allow".`)
    return 1
  }
  return runFile(file, args, options)
}

/** Run a command file without checking it. */
export const runFile = async (file: string, args: readonly string[], options: RunFileOptions = {}): Promise<number> => {
  const { modules, ...rest } = options
  const stderr = options.stderr ?? ((text: string) => console.error(text))
  const name = path.basename(file, '.ts')
  const [first, ...others] = await loadFileCommands(file, modules)
  if (!first) {
    stderr(`lickle: ${file} does not export any commands`)
    return 1
  }
  // A single command is the program itself, several become its subcommands.
  const root: CLI.Any = others.length === 0 ? { ...first, name } : cmd(name, '', [first, ...others])
  return execute(root, args, rest)
}
