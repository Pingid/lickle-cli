import { createCompleter, NAME, parseSpec } from './spec/index.ts'

import type { CLI } from './types.ts'

export const isCmd = (value: unknown): value is CLI.Any =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as CLI.Any).name === 'string' &&
  ('exec' in value || Array.isArray((value as CLI.ParentCmd).commands))

export const isParentCmd = (cmd: CLI.Any): cmd is CLI.ParentCmd => 'commands' in cmd && Array.isArray(cmd.commands)

const group = (name: string, description: string, commands: readonly CLI.Any[]): CLI.ParentCmd => {
  if (!NAME.test(name))
    throw new Error(
      `Invalid command group "${name}": the name must be a single word, to share options interpolate a string into each subcommand`,
    )

  const names = new Set<string>()
  for (const command of commands) {
    if (names.has(command.name))
      throw new Error(`Invalid command group "${name}": duplicate subcommand "${command.name}"`)
    names.add(command.name)
  }
  return { name, description, commands: [...commands] }
}

const command = (spec: string, exec: CLI.Exec): CLI.Cmd => {
  const parsed = parseSpec(spec)
  // Command files are not type-checked when they run, so catch a misplaced argument here.
  if (typeof exec !== 'function' && typeof exec !== 'string')
    throw new Error(
      `Invalid command "${parsed.name}": expected a handler or shell string, or cmd(name, description, [commands]) for a group`,
    )
  return { ...parsed, exec }
}

export const define = Object.assign(
  (spec: string, execOrDescription: CLI.Exec, commands?: readonly CLI.Any[]): CLI.Any =>
    commands ? group(spec, execOrDescription as string, commands) : command(spec, execOrDescription),
  { complete: createCompleter },
) as CLI.DefineCommand
