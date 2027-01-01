/// <reference path="../../t.d.ts" />

import fs from 'node:fs/promises'
import path from 'node:path'

import { task } from '@lickle/cli/util'

const root = path.join(import.meta.dirname, '../../')
export const pth = (...parts: string[]) => path.join(root, ...parts)

export const run_tests = (modules: string[], watch: boolean) =>
  task.run('bun', 'test', ...(watch ? ['--watch'] : []), ...modules.map((area) => pth('src', area)))

export const run_pkg = async () => {
  // Everything in dist is published, so nothing may be left over from an earlier build.
  await fs.rm(pth('dist'), { recursive: true, force: true })
  await task.run(pth('node_modules/.bin/tsc'), '-p', pth('tsconfig.build.json'))
  for (const bin of ['lickle.js', 'lick.js']) await fs.chmod(pth('dist', bin), 0o755)
}
