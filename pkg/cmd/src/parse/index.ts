import type { CLI } from '../define/types.ts'
import { isParentCmd } from '../define/index.ts'

export class CliError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CliError'
  }
}

export interface ResolvedCommand {
  command: CLI.Any
  path: string[]
  rest: readonly string[]
}

export type ParseResult = { help: true; args?: undefined } | { help: false; args: CLI.ParsedArgs }

/** Follow subcommand names from `root`. `path` starts with the root's own name. */
export const resolveCommand = (root: CLI.Any, argv: readonly string[]): ResolvedCommand => {
  let command = root
  const path = [root.name]
  let idx = 0

  while (isParentCmd(command) && idx < argv.length) {
    const next = command.commands.find((c) => c.name === argv[idx])
    if (!next) break
    command = next
    path.push(next.name)
    idx++
  }

  return { command, path, rest: argv.slice(idx) }
}

const buildOptionMaps = (defs: CLI.Args) => {
  const byLong = new Map<string, [string, CLI.Arg]>()
  const byShort = new Map<string, [string, CLI.Arg]>()

  for (const [key, def] of Object.entries(defs)) {
    byLong.set(def.long ?? key, [key, def])
    if (def.short) byShort.set(def.short, [key, def])
  }

  return { byLong, byShort }
}

const coerceScalar = (key: string, def: CLI.ArgScalar, raw: string): string | number | boolean => {
  switch (def.type) {
    case 'text':
      return raw
    case 'flag': {
      if (raw === 'true' || raw === '1') return true
      if (raw === 'false' || raw === '0') return false
      throw new CliError(`Invalid boolean for ${key}: "${raw}"`)
    }
    case 'number': {
      const value = raw.trim() === '' ? NaN : Number(raw)
      if (!Number.isFinite(value)) throw new CliError(`Invalid number for ${key}: "${raw}"`)
      return value
    }
    case 'integer': {
      const value = raw.trim() === '' ? NaN : Number(raw)
      if (!Number.isInteger(value)) throw new CliError(`Invalid integer for ${key}: "${raw}"`)
      return value
    }
    case 'enum': {
      if (!def.values.includes(raw))
        throw new CliError(`Invalid value for ${key}: "${raw}". Expected one of: ${def.values.join(', ')}`)
      return raw
    }
  }
}

const storeValue = (key: string, def: CLI.Arg, raw: string, values: CLI.ParsedArgs): void => {
  if (def.type === 'array') {
    const coerced = coerceScalar(key, def.item, raw)
    const list = Array.isArray(values[key]) ? values[key] : []
    list.push(coerced)
    values[key] = list
    return
  }
  values[key] = coerceScalar(key, def, raw)
}

const assignOption = (
  key: string,
  def: CLI.Arg,
  raw: string | undefined,
  tokens: readonly string[],
  index: number,
  values: CLI.ParsedArgs,
): number => {
  if (def.type === 'flag') {
    values[key] = raw === undefined ? true : coerceScalar(key, def, raw)
    return index
  }

  if (raw !== undefined) {
    storeValue(key, def, raw, values)
    return index
  }

  const next = tokens[index + 1]
  if (next === undefined) {
    throw new CliError(`Missing value for option --${def.long ?? key}`)
  }
  storeValue(key, def, next, values)
  return index + 1
}

export const parseArgs = (command: CLI.Cmd, tokens: readonly string[]): ParseResult => {
  const { args: defs, positional: positionals } = command
  const { byLong, byShort } = buildOptionMaps(defs)

  const values: CLI.ParsedArgs = {}
  const positionalValues: string[] = []
  let optionsEnded = false

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!

    if (!optionsEnded && (token === '-h' || token === '--help')) {
      return { help: true }
    }

    if (!optionsEnded && token === '--') {
      optionsEnded = true
      continue
    }

    if (!optionsEnded && token.startsWith('--')) {
      const eq = token.indexOf('=')
      const rawName = eq === -1 ? token.slice(2) : token.slice(2, eq)
      const rawValue = eq === -1 ? undefined : token.slice(eq + 1)

      if (rawName.startsWith('no-') && rawValue === undefined) {
        const entry = byLong.get(rawName.slice(3))
        if (entry && entry[1].type === 'flag') {
          values[entry[0]] = false
          continue
        }
      }

      const entry = byLong.get(rawName)
      if (!entry) throw new CliError(`Unknown option --${rawName}`)
      i = assignOption(entry[0], entry[1], rawValue, tokens, i, values)
      continue
    }

    if (!optionsEnded && token.startsWith('-') && token.length > 1) {
      const shortName = token.slice(1, 2)
      const inlineValue = token.length > 2 ? token.slice(2) : undefined
      const entry = byShort.get(shortName)
      if (!entry) throw new CliError(`Unknown option -${shortName}`)
      i = assignOption(entry[0], entry[1], inlineValue, tokens, i, values)
      continue
    }

    positionalValues.push(token)
  }

  for (const [i, value] of positionalValues.entries()) {
    const key = positionals[i]
    const def = key ? defs[key] : undefined
    if (key && def?.type === 'array') {
      for (const item of positionalValues.slice(i)) storeValue(key, def, item, values)
      break
    }
    if (!key || !def) throw new CliError(`Unexpected argument: ${value}`)
    if (values[key] === undefined) storeValue(key, def, value, values)
  }

  for (const [key, def] of Object.entries(defs)) {
    if (values[key] === undefined) {
      if (def.default !== undefined) {
        values[key] = def.default
      } else if (def.type === 'flag') {
        values[key] = false
      } else if (def.required) {
        throw new CliError(`Missing required argument: ${key}`)
      }
    }
  }

  return { help: false, args: values }
}
