import { commandFiles, defaultState, findProjects, isApproved, runFile, type RunFileOptions } from './trust.ts'
import { MARKER } from '../cmd/completion/callback.ts'
import { loadFileCommands } from './load.ts'

export interface RunLickOptions extends RunFileOptions {
  /** Where approvals are kept. Defaults to `$XDG_STATE_HOME/lickle`. */
  state?: string
}

interface Found {
  name: string
  file: string
  project: string
}

/** Every command in use, closest first, without the ones that a closer one of the same name replaces. */
const findCommands = async (cwd: string): Promise<Found[]> => {
  const found = new Map<string, Found>()
  for (const project of await findProjects(cwd))
    for (const command of await commandFiles(project))
      if (!found.has(command.name)) found.set(command.name, { ...command, project })
  return [...found.values()]
}

const formatCommands = (commands: readonly Found[], descriptions: ReadonlyMap<string, string>): string => {
  const projects = [...new Set(commands.map((command) => command.project))]
  const width = Math.max(...commands.map(({ name }) => name.length))
  return [
    'Usage: lick <command> [args]',
    ...projects.flatMap((project) => [
      '',
      projects.length > 1 ? `Commands in ${project}:` : 'Commands:',
      ...commands
        .filter((command) => command.project === project)
        .map(({ name }) => `  ${name.padEnd(width)}  ${descriptions.get(name) ?? ''}`.trimEnd()),
    ]),
    '',
    'Run "lick <command> --help" for more information.',
  ].join('\n')
}

/**
 * Run a project's commands by name, for where the shell hook is not in use. Naming a command is reason enough to run
 * it, so that needs no approval. Listing and completing are not, so they only load the files of approved projects.
 */
export const runLick = async (args: readonly string[], options: RunLickOptions = {}): Promise<number> => {
  const { state = defaultState(), ...rest } = options
  const stdout = options.stdout ?? ((text: string) => console.log(text))
  const stderr = options.stderr ?? ((text: string) => console.error(text))
  const [name, ...commandArgs] = args

  const commands = await findCommands(options.cwd ?? process.cwd())
  const approved = async ({ project }: Found): Promise<boolean> => isApproved(state, project)

  if (name === MARKER) {
    const [, word = '', ...words] = commandArgs
    if (words.length === 0) {
      const items = commands.filter((command) => command.name.startsWith(word)).map((command) => command.name)
      stdout([...items, ':none'].join('\n'))
      return 0
    }
    const command = commands.find((item) => item.name === word)
    if (command && (await approved(command))) return runFile(command.file, [MARKER, '--', ...words], rest)
    stdout(':none')
    return 0
  }

  if (commands.length === 0) {
    stderr('No commands found in a .lickle directory between here and the project root')
    return 1
  }

  if (name === undefined || name === '-h' || name === '--help') {
    const descriptions = new Map<string, string>()
    for (const command of commands) {
      if (!(await approved(command))) continue
      const loaded = await loadFileCommands(command.file, options.modules).catch(() => [])
      if (loaded.length === 1 && loaded[0]?.description) descriptions.set(command.name, loaded[0].description)
    }
    stdout(formatCommands(commands, descriptions))
    return 0
  }

  const command = commands.find((item) => item.name === name)
  if (!command) {
    stderr(`Unknown command: ${name}\n`)
    stderr(formatCommands(commands, new Map()))
    return 1
  }
  return runFile(command.file, commandArgs, rest)
}
