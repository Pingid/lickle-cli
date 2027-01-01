import { type CLI, CliError, cmd } from '../cmd/index.ts'
import fs from 'node:fs/promises'
import path from 'node:path'

import { isCommandFile } from './trust.ts'

/** Runs without arguments, so that a new command can be tried straight away. */
const template = (name: string, dtspath: string): string =>
  [
    `/// <reference types="${dtspath}" />`,
    `import { cmd } from '@lickle/cli'`,
    '',
    '// Suggested when you press Tab. The function can be async, or use a plain list instead.',
    `const people = cmd.complete(() => ['Ada', 'Grace', 'Linus'])`,
    '',
    '// Comments in the usage string become the --help text, and the arguments are typed from it.',
    `// To run other programs, import { task } from '@lickle/cli/util': await task.run('git', 'status')`,
    'export default cmd(',
    '  `',
    '  # Greet someone',
    `  ${name} [who:\${people}=world]`.padEnd(34) + '  # Who to greet',
    '    -t,--times:int=1'.padEnd(34) + '  # How many times',
    '    --style:plain|shout=plain'.padEnd(34) + '  # How to say it',
    '`,',
    '  ({ who, times, style }) => {',
    '    const greeting = `Hello, ${who}!`',
    `    for (let i = 0; i < times; i++) console.log(style === 'shout' ? greeting.toUpperCase() : greeting)`,
    '  },',
    ')',
    '',
  ].join('\n')

export const init = (dtspath: string): CLI.Cmd =>
  cmd(
    `# Create a .lickle command
  init <name>  # Name of the command, and of its file`,
    async ({ name }) => {
      if (!isCommandFile(`${name}.ts`)) throw new CliError(`"${name}" cannot be used as a command name`)

      const dir = path.resolve(process.cwd(), '.lickle')
      const filePath = path.join(dir, `${name}.ts`)
      const shown = path.relative(process.cwd(), filePath)
      const content = template(name, dtspath)

      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(filePath, content, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
        throw err.code === 'EEXIST' ? new CliError(`${shown} already exists`) : err
      })
      console.log(`Created ${shown}. Run it with "lick ${name}", or enable it in your shell with "lickle allow".`)
    },
  )
