import { completions } from './completion/index.ts'
import { define } from './define/index.ts'
import type { CLI } from './define/types.ts'

/** Define a command from a usage string, or a group of subcommands. */
export const cmd: CLI.Define = Object.assign(define, { completions })

export { completionsCmd, type CompletionOptions, generateScript, type Shell, SHELLS } from './completion/index.ts'
export { isCmd, isParentCmd } from './define/index.ts'
export type { CLI } from './define/types.ts'
export { CliError } from './parse/index.ts'
export { execute, run, type ExecuteOptions } from './run/index.ts'
