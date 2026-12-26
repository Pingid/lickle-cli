import { type CLI, createCompletionCommand, execute, type ExecuteOptions, l } from '@lickle/cmd'
import { hookScript } from './hook.ts'
import { init } from './init.ts'
import type { Modules } from './load.ts'
import { allow, defaultState, deny, EXEC_MARKER, execFile } from './trust.ts'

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
  l(
    `# Print a shell hook that adds project commands to PATH
    hook
      <shell:zsh|bash|fish>  # Shell to print the hook for`,
    (a) => out(hookScript(a.shell, state)),
  ),
  l('allow # Enable the commands in the nearest .lickle, after reviewing them', async () => {
    const { added, skipped } = await allow(cwd, state, Bun.main)
    out(added.length > 0 ? `Enabled: ${added.join(', ')}` : 'No commands to enable')
    if (skipped.length > 0) err(`Skipped, already on your PATH: ${skipped.join(', ')}`)
  }),
  l('deny # Disable the commands in the nearest .lickle', async () =>
    out(`Disabled commands in ${await deny(cwd, state)}`),
  ),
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

  const root: CLI.ParentCmd = {
    name: binName,
    description: 'Turn .lickle files into commands',
    commands: [
      init(options.globaldts),
      createCompletionCommand(() => root),
      ...trustCommands(cwd, state, stdout, stderr),
    ],
  }
  return execute(root, args, rest)
}
