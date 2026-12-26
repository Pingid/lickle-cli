#!/usr/bin/env -S bun --config=/dev/null
// The empty config stops a project's bunfig.toml from preloading code before `lickle allow` has approved it.
import { runCli } from './loader/index.ts'

process.exit(
  await runCli(process.argv.slice(2), {
    binName: 'lickle',
    globaldts: Bun.fileURLToPath(new URL('./t.d.ts', import.meta.url)),
    modules: { '@lickle/cli': () => import('./index.ts') },
  }),
)
