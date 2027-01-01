import { MARKER, runCallback } from '../completion/index.ts'
import { isParentCmd } from '../define/index.ts'
import type { CLI } from '../define/types.ts'
import { formatHelp } from '../help/index.ts'
import { CliError, parseArgs, resolveCommand } from '../parse/index.ts'

export interface ExecuteOptions {
  cwd?: string
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

const toEnvKey = (key: string): string =>
  `LICKLE_ARG_${key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toUpperCase()}`

export const interpolateShell = (template: string, args: CLI.ParsedArgs): string =>
  template.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_, key: string) => {
    const val = args[key]
    if (val === undefined) return ''
    return Array.isArray(val) ? val.map((item) => shellQuote(String(item))).join(' ') : shellQuote(String(val))
  })

export const execCommand = async (
  command: CLI.Cmd,
  args: CLI.ParsedArgs,
  cwd: string = process.cwd(),
): Promise<number> => {
  if (typeof command.exec === 'function') {
    const result = await command.exec(args)
    return typeof result === 'number' ? result : 0
  }

  const env: Record<string, string | undefined> = { ...process.env }
  for (const [key, val] of Object.entries(args)) {
    env[toEnvKey(key)] = Array.isArray(val) ? val.map(String).join(',') : String(val)
  }

  const script = interpolateShell(command.exec, args)
  const proc = Bun.spawn(['sh', '-c', script], {
    cwd,
    env,
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  })
  return proc.exited
}

/** Run a command with its arguments (without the runtime and script path) and return the exit code. */
export const execute = async (
  root: CLI.Any,
  args: readonly string[],
  options: ExecuteOptions = {},
): Promise<number> => {
  const cwd = options.cwd ?? process.cwd()
  const stdout = options.stdout ?? ((text: string) => console.log(text))
  const stderr = options.stderr ?? ((text: string) => console.error(text))

  if (args[0] === MARKER) return runCallback(root, args.slice(1), { stdout, stderr })

  const { command, path, rest } = resolveCommand(root, args)
  const help = () => formatHelp(command, path)

  if (isParentCmd(command)) {
    const [first] = rest
    if (first === undefined || first === '-h' || first === '--help') {
      stdout(help())
      return 0
    }
    stderr(`Unknown command: ${[...path, first].join(' ')}\n`)
    stderr(help())
    return 1
  }

  try {
    const parsed = parseArgs(command, rest)
    if (parsed.help) {
      stdout(help())
      return 0
    }
    return await execCommand(command, parsed.args, cwd)
  } catch (err) {
    if (err instanceof CliError) {
      stderr(`Error: ${err.message}\n`)
      stderr(help())
      return 1
    }
    throw err
  }
}

/**
 * Run a command as a program. Takes `process.argv` as is, and sets `process.exitCode` so the result does
 * not need to be awaited.
 *
 * @example run(cmd('greet <name>', (a) => console.log(a.name)), process.argv)
 */
export const run = async (
  root: CLI.Any,
  argv: readonly string[] = process.argv,
  options?: ExecuteOptions,
): Promise<number> => {
  const code = await execute(root, argv.slice(2), options)
  process.exitCode = code
  return code
}
