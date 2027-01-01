import path from 'node:path'
import { type CLI, completionsCmd, execute, type ExecuteOptions, cmd } from '../cmd/index.ts'
import { hookScript } from './hook.ts'
import { init } from './init.ts'
import type { Modules } from './load.ts'
import {
  allow,
  defaultState,
  deny,
  EXEC_MARKER,
  execFile,
  lickleCommand,
  RUN_MARKER,
  runFile,
  sync,
  SYNC_MARKER,
  writeGlobals,
} from './trust.ts'

export interface RunCliOptions extends ExecuteOptions {
  binName?: string
  /** Where approvals and launchers are kept. Defaults to `$XDG_STATE_HOME/lickle`. */
  state?: string
  globaldts: string
  /** Modules that command files can import without installing them. */
  modules?: Modules
}

/** Commands that decide which project commands may run. None of them loads project code. */
const trustCommands = (cwd: string, state: string, out: (text: string) => void, err: (text: string) => void) => [
  cmd(
    `# Print a shell hook that adds project commands to PATH
    hook
      <shell:zsh|bash|fish>  # Shell to print the hook for
      --trust-all            # Enable the commands of every project without asking, including ones you just cloned
      -g,--global:file...    # Command file, or directory of them, to enable everywhere without asking. Can be repeated`,
    async (a) => {
      const paths = (a.global ?? []).map((file) => path.resolve(cwd, file))
      out(
        hookScript(a.shell, state, {
          sync: a.trustAll ? [...lickleCommand(Bun.main), SYNC_MARKER] : undefined,
          globals: await writeGlobals(paths, state, Bun.main, err),
        }),
      )
    },
  ),
  cmd('allow # Enable the commands in .lickle, here and up to the project root, after reviewing them', async () => {
    const allowed = await allow(cwd, state, Bun.main)
    for (const { project, added, skipped } of allowed) {
      const where = allowed.length > 1 ? ` in ${project}` : ''
      out(added.length > 0 ? `Enabled${where}: ${added.join(', ')}` : `No commands to enable${where}`)
      if (skipped.length > 0) err(`Skipped${where}, already on your PATH: ${skipped.join(', ')}`)
    }
  }),
  cmd('deny # Disable the commands in .lickle, here and up to the project root', async () => {
    for (const project of await deny(cwd, state)) out(`Disabled commands in ${project}`)
  }),
]

/**
 * Run the lickle CLI, which sets up projects but never runs their commands itself. Those run through the
 * launchers that `allow` creates.
 */
export const runCli = async (args: readonly string[], options: RunCliOptions): Promise<number> => {
  const { binName = 'lickle', state = defaultState(), modules, ...rest } = options
  const cwd = options.cwd ?? process.cwd()
  const stdout = options.stdout ?? ((text: string) => console.log(text))
  const stderr = options.stderr ?? ((text: string) => console.error(text))

  if (args[0] === EXEC_MARKER) {
    const [, execState = '', file = '', ...fileArgs] = args
    return execFile(execState, file, fileArgs, { ...rest, modules })
  }
  if (args[0] === RUN_MARKER) return runFile(args[1] ?? '', args.slice(2), { ...rest, modules })
  if (args[0] === SYNC_MARKER) {
    await sync(args[1] ?? '', state, Bun.main)
    return 0
  }

  const root: CLI.ParentCmd = {
    name: binName,
    description: 'Turn .lickle files into commands',
    commands: [init(options.globaldts), ...trustCommands(cwd, state, stdout, stderr), completionsCmd(() => root)],
  }
  return execute(root, args, rest)
}
