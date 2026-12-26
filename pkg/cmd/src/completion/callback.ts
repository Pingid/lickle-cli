import type { CLI } from '../define/types.ts'
import { resolve } from './resolve.ts'

/** Leading dashes keep this clear of declared subcommands and hidden from help. */
export const MARKER = '__complete'

export interface CallbackOptions {
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

/**
 * Answers `lickle __complete -- <words...>` with one `value[\tdescription]` per line
 * followed by a trailing `:directive`. Always returns exit code 0 so shells do not
 * mistake a failing completion source for a missing binary.
 */
export const runCallback = async (
  root: CLI.Any,
  argv: readonly string[],
  options: CallbackOptions = {},
): Promise<number> => {
  const out = options.stdout ?? ((line: string) => console.log(line))
  const err = options.stderr ?? ((line: string) => console.error(line))

  const report = (error: unknown): void => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    err(`completion failed: ${detail}`)
  }

  try {
    const rest = argv[0] === '--' ? argv.slice(1) : argv
    const result = await resolve(root, rest.length > 0 ? rest : [''])

    for (const item of result.items) {
      out(item.description ? `${item.value}\t${item.description}` : item.value)
    }

    out(`:${result.directive}`)
    if (result.error !== undefined) report(result.error)
  } catch (error) {
    out(':default')
    report(error)
  }

  return 0
}
