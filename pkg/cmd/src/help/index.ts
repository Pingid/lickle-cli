import type { CLI } from '../define/types.ts'
import { isParentCmd } from '../define/index.ts'

const padRows = (rows: [string, string][]): string[] => {
  const width = rows.reduce((max, [label]) => Math.max(max, label.length), 0)
  return rows.map(([label, desc]) => (desc ? `  ${label.padEnd(width)}  ${desc}` : `  ${label}`))
}

const formatValueHint = (key: string, def: CLI.Arg): string => {
  if (def.type === 'flag') return ''
  if (def.type === 'array') return ` <${key}...>`
  if (def.type === 'enum') return ` <${def.values.join('|')}>`
  if (def.type === 'number') return ' <number>'
  if (def.type === 'integer') return ' <integer>'
  return ` <${key}>`
}

const formatOptionLabel = (key: string, def: CLI.Arg): string => {
  const short = def.short ? `-${def.short}, ` : '    '
  const long = `--${def.long ?? key}`
  return `${short}${long}${formatValueHint(key, def)}`
}

const formatArgMeta = (def: CLI.Arg): string => {
  const meta: string[] = []
  if (def.required) meta.push('required')
  if (def.default !== undefined)
    meta.push(`default: ${Array.isArray(def.default) ? def.default.join(', ') : String(def.default)}`)
  if (def.type === 'enum') meta.push(`choices: ${def.values.join(', ')}`)
  const desc = def.help ?? ''
  if (meta.length === 0) return desc
  return desc ? `${desc} (${meta.join(', ')})` : `(${meta.join(', ')})`
}

/** Format help for a command, where `path` is the full invocation including the binary name. */
export const formatHelp = (command: CLI.Any, path: readonly string[]): string => {
  const fullPath = path.join(' ')
  const lines: string[] = []

  if (isParentCmd(command)) {
    lines.push(`Usage: ${fullPath} <command> [options]`)
    if (command.description) lines.push('', command.description)
    lines.push('', 'Commands:')
    lines.push(
      ...padRows(
        command.commands.map((sub) => [sub.name, sub.description ?? (isParentCmd(sub) ? 'Subcommand group' : '')]),
      ),
    )
    lines.push('', `Run "${fullPath} <command> --help" for more information.`)
    return lines.join('\n')
  }

  const defs: CLI.Args = command.args ?? {}
  const positionals = command.positional ?? []
  const posUsage = positionals
    .map((key) => {
      const def = defs[key]
      const label = def?.type === 'array' ? `${key}...` : key
      return def?.required ? `<${label}>` : `[${label}]`
    })
    .join(' ')
  const hasOptions = Object.keys(defs).length > 0

  lines.push(`Usage: ${fullPath}${posUsage ? ` ${posUsage}` : ''}${hasOptions ? ' [options]' : ''}`)
  if (command.description) lines.push('', command.description)

  if (positionals.length > 0) {
    lines.push('', 'Arguments:')
    lines.push(...padRows(positionals.map((key) => [key, defs[key] ? formatArgMeta(defs[key]) : ''])))
  }

  const optionEntries = Object.entries(defs)
  if (optionEntries.length > 0) {
    lines.push('', 'Options:')
    lines.push(
      ...padRows([
        ...optionEntries.map(([key, def]): [string, string] => [formatOptionLabel(key, def), formatArgMeta(def)]),
        ['-h, --help', 'Show help'],
      ]),
    )
  }

  return lines.join('\n')
}
