import { cmd } from '@lickle/cli'

import { pth, run_pkg, run_tests } from './util'

const test = cmd(
  `# Runs tests, all of them by default

   test [area:cmd|loader|util...]
      -w,--watch   # Start watch process`,
  (e) => run_tests(e.area ?? [''], e.watch),
)

const pkg = cmd('pkg # Build the package into dist, ready to publish', run_pkg)

const bump = cmd('bump # Bump the dev version', async () => {
  const file = pth('package.json')
  const pkg = await Bun.file(file).json()
  const m = pkg.version.match(/^(.*-dev-)(\d+)$/)
  if (!m) throw new Error(`version "${pkg.version}" doesn't match "*-dev-N" pattern`)
  pkg.version = `${m[1]}${Number(m[2]) + 1}`
  await Bun.write(file, `${JSON.stringify(pkg, null, 2)}\n`)
  console.log(`${m[0]} → ${pkg.version}`)
})

export const run = cmd('run', 'Workspace cli', [test, pkg, bump])
