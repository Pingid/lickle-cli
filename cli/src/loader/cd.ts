import fs from 'node:fs'
import path from 'node:path'
import { CliError } from '../cmd/parse/index.ts'

/**
 * Change the directory of the shell that ran this command, once the command ends. Needs `lickle hook` in that shell,
 * and throws when the command was not run directly from its prompt, such as by a script. Does not affect `task.run`.
 */
export const cd = (dir: string): void => {
  const target = path.resolve(dir)
  if (!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory()) throw new CliError(`${target} is not a directory`)

  // The hook names this file after the shell's process id. Inside a script or subshell our parent is another process.
  const file = process.env['LICKLE_CD']
  if (!file || path.basename(file) !== String(process.ppid))
    throw new CliError(
      `Cannot change directory to ${target}: only works when run directly from a shell with "lickle hook"`,
    )
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, target)
}
