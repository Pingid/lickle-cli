#!/usr/bin/env -S bun --config=/dev/null
// The empty config stops a project's bunfig.toml from preloading code before `lickle allow` has approved it.
import { runCli } from './loader/index.ts'
import { modules } from './modules.ts'

import path from 'path'

/** @ts-ignore */
const currentDir = typeof __dirname !== 'undefined' ? __dirname : path.dirname(new URL(import.meta['url']).pathname)

runCli(process.argv.slice(2), {
  binName: 'lickle',
  globaldts: path.join(currentDir, '../t.d.ts'),
  modules,
}).then((exitCode) => process.exit(exitCode))
