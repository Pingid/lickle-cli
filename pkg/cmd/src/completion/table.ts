import type { CLI } from '../define/types.ts'
import { isParentCmd } from '../define/index.ts'
import { clean } from './util.ts'

export type TableSpec = CLI.CompleteSource | 'call' | readonly string[]

export interface TableFlag {
  /** Long form first, then short alias if declared. */
  names: string[]
  description?: string
  /** Consumes a following token. False for boolean flags. */
  takes: boolean
  spec?: TableSpec
}

export interface TableEntry {
  /** Subcommand chain below the root. Empty at the root. */
  path: string[]
  commands: CLI.CompleteItem[]
  flags: TableFlag[]
  /** Per positional slot in `cmd.positional` order. */
  positionals: (TableSpec | undefined)[]
}

export const effectiveComplete = (def: CLI.Arg | undefined): CLI.Complete | undefined => {
  if (!def) return undefined
  if (def.complete !== undefined) return def.complete
  if (def.type === 'enum') return def.values
  if (def.type === 'array') return effectiveComplete(def.item)
  return undefined
}

const flatten = (value: CLI.Complete | undefined): TableSpec | undefined => (typeof value === 'function' ? 'call' : value)

export const flagEntries = (cmd: CLI.Any): TableFlag[] => {
  const defs: CLI.Args = cmd.args ?? {}
  const declared: TableFlag[] = Object.entries(defs).map(([key, def]) => {
    const names = [`--${def.long ?? key}`]
    if (def.short) names.push(`-${def.short}`)
    return {
      names,
      description: clean(def.help),
      takes: def.type !== 'flag',
      spec: flatten(effectiveComplete(def)),
    }
  })

  const helpDesc = 'Show help'
  const synthetic: TableFlag[] = []
  const usedNames = new Set(declared.flatMap((f) => f.names))
  if (!usedNames.has('--help')) synthetic.push({ names: ['--help'], description: helpDesc, takes: false })
  if (!usedNames.has('-h')) synthetic.push({ names: ['-h'], description: helpDesc, takes: false })

  return [...declared, ...synthetic]
}

export const buildEntry = (cmd: CLI.Any, path: string[]): TableEntry => {
  if (isParentCmd(cmd)) {
    return {
      path,
      commands: cmd.commands.map((child) => ({ value: child.name, description: clean(child.description) })),
      flags: flagEntries(cmd),
      positionals: [],
    }
  }

  const defs: CLI.Args = cmd.args ?? {}
  const positionals = (cmd.positional ?? []).map((key) => flatten(effectiveComplete(defs[key])))

  return {
    path,
    commands: [],
    flags: flagEntries(cmd),
    positionals,
  }
}

export const buildTable = (root: CLI.Any): TableEntry[] => {
  const entries: TableEntry[] = []

  const walk = (cmd: CLI.Any, path: string[]): void => {
    entries.push(buildEntry(cmd, path))
    if (!isParentCmd(cmd)) return
    for (const child of cmd.commands) walk(child, [...path, child.name])
  }

  walk(root, [])
  return entries
}
