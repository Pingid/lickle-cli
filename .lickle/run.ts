import { cmd } from '@lickle/cli'

import { pth, run_pkg, run_tests } from './util'

const test = cmd(
  `# Runs tests, all of them by default

   test [area:cmd|loader|shell...]
      -w,--watch   # Start watch process`,
  (e) => run_tests(e.area ?? [''], e.watch),
)

const pkg = cmd(
  `# Build the package to publish
  
   pkg
     --dir=dist  # Output directory, relative to the workspace`,
  (e) => run_pkg(e),
)

const bump = cmd(
  `# bump package dev version
   bump`,
  async () => {
    for (const file of ['package.json', 'cli/package.json'] as const) {
      const pth_ = pth(file)
      const pkg = await Bun.file(pth_).json()
      const m = pkg.version.match(/^(.*-dev-)(\d+)$/)
      if (!m) throw new Error(`${file}: version "${pkg.version}" doesn't match "*-dev-N" pattern`)
      pkg.version = `${m[1]}${Number(m[2]) + 1}`
      await Bun.write(pth_, `${JSON.stringify(pkg, null, 2)}\n`)
      console.log(`${file}: ${m[0]} → ${pkg.version}`)
    }
  },
)

export const run = cmd('run', 'Workspace cli', [test, pkg, bump])
