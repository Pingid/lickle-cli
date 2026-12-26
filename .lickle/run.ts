import { cmd } from '@lickle/cli'

import { run_pkg, run_tests } from './util'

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

export const run = cmd('run', 'Workspace cli', [test, pkg])
