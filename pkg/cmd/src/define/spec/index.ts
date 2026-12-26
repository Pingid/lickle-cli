import type { CLI } from '../types.ts'

export const NAME: RegExp = /^[A-Za-z]\w*(?:-\w+)*$/

const hasOwn = (target: object, key: string): boolean => Object.prototype.hasOwnProperty.call(target, key)

/** Must stay in step with `SpecCamel` in types/cmd.d.ts. */
const camel = (name: string): string => name.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())

const TYPES: Record<string, CLI.ArgScalar> = {
  text: { type: 'text' },
  int: { type: 'integer' },
  num: { type: 'number' },
  file: { type: 'text', complete: 'file' },
  dir: { type: 'text', complete: 'dir' },
}

const completers = new Map<string, CLI.Complete>()

/** Register a completion source, returning a token that `parseType` resolves once interpolated into a spec. */
export const createCompleter = (complete: CLI.Complete): CLI.Completer => {
  const token = `@${completers.size + 1}`
  completers.set(token, complete)
  return token as CLI.Completer
}

const splitFirst = (text: string, sep: string): [string, string | undefined] => {
  const idx = text.indexOf(sep)
  return idx === -1 ? [text, undefined] : [text.slice(0, idx), text.slice(idx + sep.length)]
}

const parseType = (type: string, fail: (reason: string) => never): CLI.ArgScalar => {
  const complete = completers.get(type)
  if (complete !== undefined) return { type: 'text', complete }
  if (type.includes('|')) {
    const values = type.split('|')
    if (values.includes('')) fail('enum choices cannot be empty')
    return { type: 'enum', values }
  }
  const known = hasOwn(TYPES, type) ? TYPES[type] : undefined
  if (!known) return fail(`unknown type "${type}", expected ${Object.keys(TYPES).join(', ')} or a|b`)
  return { ...known }
}

const parseDefault = (def: CLI.ArgScalar, raw: string, fail: (reason: string) => never): string | number => {
  if (def.type === 'enum' && !def.values.includes(raw)) fail(`default "${raw}" is not one of the choices`)
  if (def.type !== 'number' && def.type !== 'integer') return raw
  const value = raw.trim() === '' ? NaN : Number(raw)
  const valid = def.type === 'integer' ? Number.isInteger(value) : Number.isFinite(value)
  if (!valid) fail(`default "${raw}" is not a valid ${def.type}`)
  return value
}

/** Parse `name[:type][...][=default]`, the part shared by positionals and options. */
const parseBody = (body: string, fail: (reason: string) => never) => {
  // The default is split off first so it may itself contain ":" or "...".
  const [head, rawDefault] = splitFirst(body, '=')
  const variadic = head.endsWith('...')
  const [name, type] = splitFirst(variadic ? head.slice(0, -3) : head, ':')
  if (!NAME.test(name)) fail(`invalid name "${name}"`)
  if (variadic && rawDefault !== undefined) fail('a variadic argument cannot have a default')

  const item = parseType(type ?? 'text', fail)
  const def: CLI.Arg = variadic ? { type: 'array', item } : item
  if (rawDefault !== undefined) def.default = parseDefault(item, rawDefault, fail)

  return { name, def, isBare: type === undefined && !variadic && rawDefault === undefined }
}

interface SpecToken {
  text: string
  help?: string
}

/** Split a spec into tokens, resolving `# comments` to the command description or an argument's help. */
const tokenize = (spec: string): { name: string; description?: string; tokens: SpecToken[] } => {
  let name: string | undefined
  const description: string[] = []
  const tokens: SpecToken[] = []

  for (const line of spec.split('\n')) {
    const [, code = '', comment] = /^(.*?)(?:(?:^|\s)#(.*))?$/.exec(line.trim())!
    const words = code.split(/\s+/).filter(Boolean)
    const help = comment?.trim()

    const isCommandLine = name === undefined && words.length > 0
    if (isCommandLine) name = words.shift()
    const lineTokens: SpecToken[] = words.map((text) => ({ text }))
    tokens.push(...lineTokens)
    if (!help) continue

    const [first] = lineTokens
    if (name === undefined || (isCommandLine && !first)) description.push(help)
    else if (first && lineTokens.length === 1) first.help = help
    else if (first)
      throw new Error(
        `Invalid command spec "${name}": "# ${help}" is ambiguous, put each described argument on its own line`,
      )
    // A comment on its own line below the command is just a comment.
  }

  if (name === undefined || !NAME.test(name))
    throw new Error(`Invalid command spec "${name ?? ''}": it must start with a command name`)
  return { name, description: description.length > 0 ? description.join(' ') : undefined, tokens }
}

/** Compile a usage string such as `deploy <env> -t,--tag=latest` to a command definition. */
export const parseSpec = (spec: string): Omit<CLI.Cmd, 'exec'> => {
  const { name, description, tokens } = tokenize(spec)

  const args: CLI.Args = {}
  const positional: string[] = []
  const shorts = new Set<string>()
  let previous: CLI.Arg | undefined

  for (const { text: token, help } of tokens) {
    const fail = (reason: string): never => {
      throw new Error(`Invalid command spec "${name}" at "${token}": ${reason}`)
    }

    const operand = /^(?:<(.+)>|\[(.+)\])$/.exec(token)
    const option = /^(?:-([A-Za-z]),)?--(.+)$/.exec(token)
    if (!operand && !option) fail('expected <arg>, [arg], --option or -o,--option')

    const { name: long, def, isBare } = parseBody((operand ? (operand[1] ?? operand[2]) : option![2])!, fail)
    const key = camel(long)
    if (hasOwn(args, key)) fail(`duplicate argument "${key}"`)
    if (long === 'help') fail('--help is reserved')

    if (operand) {
      const required = operand[1] !== undefined
      if (required && def.default !== undefined) fail('a required argument cannot have a default, use [arg=value]')
      if (previous?.type === 'array') fail('a variadic argument must be the last positional')
      if (required && previous && !previous.required) fail('a required argument cannot follow an optional one')
      if (required) def.required = true
      positional.push(key)
      previous = def
    }

    const arg: CLI.Arg = option && isBare ? { type: 'flag' } : def
    if (long !== key) arg.long = long
    if (help) arg.help = help

    const short = option?.[1]
    if (short) {
      if (short === 'h') fail('-h is reserved for help')
      if (shorts.has(short)) fail(`duplicate short option "-${short}"`)
      shorts.add(short)
      arg.short = short
    }

    args[key] = arg
  }

  return { name, description, args, positional }
}
