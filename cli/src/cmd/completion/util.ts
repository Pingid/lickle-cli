import type { TableEntry, TableSpec } from './table.ts'

export interface ScriptOptions {
  /** Binary the script registers against. */
  name: string
  /** Base for the script's function names. Defaults to `name`. */
  id?: string
  /** Words to exec for a callback. Undefined emits a script that never calls back. */
  invoke?: string[]
}

export const words = (value: string | readonly string[]): string[] =>
  typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : [...value]

/** Collapse whitespace so descriptions never break the tab-separated wire format. */
export const clean = (value: string | undefined): string | undefined => {
  const text = value?.replace(/\s+/g, ' ').trim()
  return text ? text : undefined
}

/** Shell-safe function identifier: `my-app` -> `my_app`. */
export const slug = (name: string): string => name.replace(/[^A-Za-z0-9_]/g, '_')

/** POSIX/bash/zsh single-quote escaping. */
export const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

/** Fish only honours `\\` and `\'` inside single quotes. */
export const escape = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

export const key = (path: string[]): string => path.join(' ')

/** Flags whose next token is a value. */
export const takes = (entry: TableEntry): string[] =>
  entry.flags.filter((flag) => flag.takes).flatMap((flag) => flag.names)

/** Every flag spelling, long forms first. */
export const names = (entry: TableEntry): string[] => entry.flags.flatMap((flag) => flag.names)

/** Value specs keyed by flag spelling or `@<slot>` positional index. */
export const specs = (entry: TableEntry): [keys: string[], spec: TableSpec][] => {
  const out: [string[], TableSpec][] = []

  for (const flag of entry.flags) {
    if (flag.takes && flag.spec !== undefined) out.push([flag.names, flag.spec])
  }
  for (const [index, spec] of entry.positionals.entries()) {
    if (spec !== undefined) out.push([[`@${index}`], spec])
  }

  return out
}
