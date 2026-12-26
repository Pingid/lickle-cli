import type { CLI } from '../define/types.ts'
import { isParentCmd } from '../define/index.ts'
import { effectiveComplete, flagEntries } from './table.ts'
import { clean } from './util.ts'

export type CompletionKind = 'flag' | 'value' | 'operand' | 'none'
export type CompletionDirective = 'default' | 'none' | 'file' | 'dir'

export interface CompletionSite {
  cmd: CLI.Any
  kind: CompletionKind
  /** Cursor word with any `--flag=` or `-vn` prefix stripped. */
  word: string
  /** Stripped glued prefix, empty unless the word was glued. */
  prefix: string
  /** Whether subcommands should be offered at this position. */
  commands: boolean
  argKey?: string
  arg?: CLI.Arg
  spec?: CLI.Complete
  slot?: number
}

export interface ResolveResult {
  site: CompletionSite
  items: CLI.CompleteItem[]
  directive: CompletionDirective
  error?: unknown
}

const lookupArg = (cmd: CLI.Any, name: string): { key: string; arg: CLI.Arg } | undefined => {
  const defs: CLI.Args = cmd.args ?? {}
  for (const [key, arg] of Object.entries(defs)) {
    if ((arg.long ?? key) === name || arg.short === name) return { key, arg }
  }

  if (name.startsWith('no-')) {
    const base = name.slice(3)
    for (const [key, arg] of Object.entries(defs)) {
      if ((arg.long ?? key) === base && arg.type === 'flag') return { key, arg }
    }
  }

  return undefined
}

const splitOption = (token: string): { kind: 'long' | 'short'; name: string; inline?: string } => {
  const eq = token.indexOf('=')
  if (token.startsWith('--')) {
    return eq === -1
      ? { kind: 'long', name: token.slice(2) }
      : { kind: 'long', name: token.slice(2, eq), inline: token.slice(eq + 1) }
  }
  return eq === -1
    ? { kind: 'short', name: token.slice(1) }
    : { kind: 'short', name: token.slice(1, eq), inline: token.slice(eq + 1) }
}

interface WalkState {
  cmd: CLI.Any
  slot: number
  routing: boolean
  terminated: boolean
  pending?: { key: string; arg: CLI.Arg }
}

const walk = (root: CLI.Any, head: readonly string[]): WalkState => {
  const state: WalkState = { cmd: root, slot: 0, routing: true, terminated: false }

  for (const token of head) {
    if (state.pending) {
      state.pending = undefined
      continue
    }

    if (token === '--') {
      state.routing = false
      state.terminated = true
      continue
    }

    if (token === '-' || !token.startsWith('-')) {
      const next =
        state.routing && isParentCmd(state.cmd)
          ? state.cmd.commands.find((c) => c.name === token)
          : undefined

      if (next) {
        state.cmd = next
        state.slot = 0
      } else {
        state.routing = false
        state.slot += 1
      }
      continue
    }

    state.routing = false
    const opt = splitOption(token)

    if (opt.kind === 'long') {
      const found = lookupArg(state.cmd, opt.name)
      if (found && found.arg.type !== 'flag' && opt.inline === undefined) state.pending = found
      continue
    }

    for (let i = 0; i < opt.name.length; i++) {
      const found = lookupArg(state.cmd, opt.name.charAt(i))
      if (!found || found.arg.type === 'flag') continue
      const glued = i + 1 < opt.name.length || opt.inline !== undefined
      if (!glued) state.pending = found
      break
    }
  }

  return state
}

/**
 * Place the completion cursor. `words[words.length - 1]` is the word being edited;
 * callers strip the binary name before passing `words`.
 */
export const site = (root: CLI.Any, words: readonly string[]): CompletionSite => {
  const word = words[words.length - 1] ?? ''
  const state = walk(root, words.slice(0, -1))
  const { cmd } = state
  const base = { cmd, word, prefix: '', commands: false }

  if (state.pending) {
    return {
      ...base,
      kind: 'value',
      argKey: state.pending.key,
      arg: state.pending.arg,
      spec: effectiveComplete(state.pending.arg),
    }
  }

  if (!state.terminated && word === '-') return { ...base, kind: 'flag' }
  if (!state.terminated && word === '--') return { ...base, kind: 'none' }

  if (!state.terminated && word.startsWith('-')) {
    const opt = splitOption(word)

    if (opt.kind === 'long') {
      if (opt.inline === undefined) return { ...base, kind: 'flag' }
      const found = lookupArg(cmd, opt.name)
      if (!found || found.arg.type === 'flag') return { ...base, kind: 'none' }
      return {
        ...base,
        kind: 'value',
        word: opt.inline,
        prefix: `--${opt.name}=`,
        argKey: found.key,
        arg: found.arg,
        spec: effectiveComplete(found.arg),
      }
    }

    for (let i = 0; i < opt.name.length; i++) {
      const found = lookupArg(cmd, opt.name.charAt(i))
      if (!found || found.arg.type === 'flag') continue
      const tail = opt.name.slice(i + 1)
      const prefix = `-${opt.name.slice(0, i + 1)}${opt.inline === undefined ? '' : '='}`
      return {
        ...base,
        kind: 'value',
        word: opt.inline ?? tail,
        prefix,
        argKey: found.key,
        arg: found.arg,
        spec: effectiveComplete(found.arg),
      }
    }

    return { ...base, kind: 'none' }
  }

  const defs: CLI.Args = cmd.args ?? {}
  const positionals = isParentCmd(cmd) ? [] : (cmd.positional ?? [])
  const lastIndex = positionals.length - 1
  const lastKey = positionals[lastIndex]
  const isVariadic = lastKey !== undefined && defs[lastKey]?.type === 'array'
  const slot = isVariadic && state.slot > lastIndex ? lastIndex : state.slot
  const argKey = positionals[slot]
  const arg = argKey ? defs[argKey] : undefined

  return {
    ...base,
    kind: 'operand',
    slot,
    commands: state.routing && state.slot === 0 && isParentCmd(cmd),
    ...(argKey && arg ? { argKey, arg, spec: effectiveComplete(arg) } : {}),
  }
}

const normalise = (values: readonly CLI.CompleteValue[]): CLI.CompleteItem[] =>
  values
    .map((value) => (typeof value === 'string' ? { value } : value))
    .filter((item) => item.value !== '' && !/[\t\n\r]/.test(item.value))
    .map((item) => ({ value: item.value, description: clean(item.description) }))

const flagCandidates = (found: CompletionSite): CLI.CompleteItem[] => {
  const declared = flagEntries(found.cmd)
  const items = declared.flatMap((flag) => flag.names.map((value) => ({ value, description: flag.description })))

  if (!found.word.startsWith('--no')) return items

  const negated = declared
    .filter((flag) => !flag.takes)
    .map((flag) => ({ long: flag.names[0] ?? '', description: flag.description }))
    .filter(({ long }) => long.startsWith('--') && long !== '--help')
    .map(({ long, description }) => ({ value: `--no-${long.slice(2)}`, description }))

  return [...items, ...negated]
}

const sourceCandidates = async (found: CompletionSite, words: readonly string[]): Promise<CLI.CompleteItem[]> => {
  const { spec } = found
  if (spec === undefined || typeof spec === 'string') return []
  if (typeof spec !== 'function') return spec.map((value) => ({ value }))
  if (!found.arg) return []
  return normalise(await spec({ cmd: found.cmd, arg: found.arg, word: found.word, words }))
}

const directiveFor = (found: CompletionSite, items: CLI.CompleteItem[]): CompletionDirective => {
  if (found.spec === 'file' || found.spec === 'dir') {
    return found.prefix ? 'default' : found.spec
  }
  if (found.kind === 'none') return 'none'
  return items.length > 0 ? 'none' : 'default'
}

export const resolve = async (root: CLI.Any, words: readonly string[]): Promise<ResolveResult> => {
  const found = ((): CompletionSite => {
    try {
      return site(root, words)
    } catch {
      return { cmd: root, kind: 'none', word: '', prefix: '', commands: false }
    }
  })()

  try {
    let items: CLI.CompleteItem[]
    if (found.kind === 'none') {
      items = []
    } else if (found.kind === 'flag') {
      items = flagCandidates(found)
    } else {
      const values = await sourceCandidates(found, words)
      if (found.kind === 'value') {
        items = values
      } else {
        const subcommands =
          found.commands && isParentCmd(found.cmd)
            ? found.cmd.commands.map((child) => ({ value: child.name, description: clean(child.description) }))
            : []
        items = [...subcommands, ...values]
      }
    }

    const prefixed = found.prefix
      ? items.map((item) => ({ ...item, value: `${found.prefix}${item.value}` }))
      : items

    return { site: found, items: prefixed, directive: directiveFor(found, prefixed) }
  } catch (error) {
    return { site: found, items: [], directive: 'default', error }
  }
}
