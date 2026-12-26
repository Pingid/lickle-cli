import type { CLI } from '../define/types.ts'
import { define as l } from '../define/index.ts'
import { bash } from './bash.ts'
import { MARKER, runCallback } from './callback.ts'
import { fish } from './fish.ts'
import { resolve, site } from './resolve.ts'
import { buildTable } from './table.ts'
import { words } from './util.ts'
import { zsh } from './zsh.ts'

export type Shell = 'bash' | 'zsh' | 'fish'

export interface CompletionOptions {
  /** Binary name the script registers against. Defaults to `lickle`. */
  name?: string
  /** Base for the script's function names, to avoid clashing with existing ones. Defaults to `name`. */
  id?: string
  /** Command the script re-execs for dynamic completions. Defaults to `name`. */
  invoke?: string | readonly string[]
  /** Emit a script that never calls back. */
  static?: boolean
}

export const SHELLS = ['bash', 'zsh', 'fish'] as const

export const isShell = (value: string): value is Shell => (SHELLS as readonly string[]).includes(value)

export const generateScript = (shell: Shell, root: CLI.Any, options: CompletionOptions = {}): string => {
  const name = options.name ?? root.name
  const invoke = options.static ? undefined : words(options.invoke ?? name)
  const entries = invoke ? [] : buildTable(root)
  const emit = { name, id: options.id, invoke }

  if (shell === 'bash') return bash(entries, emit)
  return shell === 'zsh' ? zsh(entries, emit) : fish(entries, emit)
}

/** A `completion` command that prints a shell script for the CLI returned by `getRoot`. */
export const createCompletionCommand = (getRoot: () => CLI.Any | Promise<CLI.Any>): CLI.Any =>
  l(
    `# Print a shell completion script
    completion
      <shell:bash|zsh|fish>  # Target shell
      --name:text            # Binary the script registers against
      --invoke:text          # Command the script re-execs for dynamic values
      --static               # Never call back, at the cost of dynamic values`,
    async (args) => {
      const root = await getRoot()
      process.stdout.write(
        generateScript(args.shell, root, {
          name: args.name,
          invoke: args.invoke,
          static: args.static,
        }),
      )
      return 0
    },
  )

export { bash, buildTable, fish, MARKER, resolve, runCallback, site, zsh }
