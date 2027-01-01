import type { Modules } from './loader/load.ts'

/** What command files can import without installing it. Add any new entry point of the package here. */
export const modules: Modules = {
  '@lickle/cli': () => import('./index.ts'),
  '@lickle/cli/util': () => import('./util/index.ts'),
}
