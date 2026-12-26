import { CliError, l, CLI } from '@lickle/cmd'
import fs from 'node:fs/promises'
import path from 'node:path'

import { isCommandFile } from './trust.ts'

export const init = (dtspath: string): CLI.Cmd =>
  l(
    `# Create a .lickle command
  init <name>  # Name of the command, and of its file`,
    async ({ name }) => {
      if (!isCommandFile(`${name}.ts`)) throw new CliError(`"${name}" cannot be used as a command name`)

      const dir = path.resolve(process.cwd(), '.lickle')
      const filePath = path.join(dir, `${name}.ts`)
      const shown = path.relative(process.cwd(), filePath)
      const content = [
        `/// <reference types="${dtspath}" />`,
        '',
        'export default l(',
        '  `# Example command',
        `  ${name}\`,`,
        `  () => console.log('Hello from lickle!'),`,
        ')',
        '',
      ].join('\n')

      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(filePath, content, { flag: 'wx' }).catch((err: NodeJS.ErrnoException) => {
        throw err.code === 'EEXIST' ? new CliError(`${shown} already exists`) : err
      })
      console.log(`Created ${shown}. Run "lickle allow" to enable it.`)
    },
  )
