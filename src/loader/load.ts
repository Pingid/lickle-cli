import { type CLI, isCmd, cmd } from '../cmd/index.ts'
import { pathToFileURL } from 'node:url'

/** Modules that command files can import without installing them, by name. Each is loaded when first used. */
export type Modules = Record<string, () => Promise<object>>

/** Takes precedence over installed copies, as commands and completers only work with the `cmd` that runs them. */
const provide = (modules: Modules): void => {
  void Bun.plugin({
    name: 'lickle',
    setup: (build) => {
      for (const [name, load] of Object.entries(modules))
        build.module(name, async () => ({ loader: 'object', exports: { ...(await load()) } }))
    },
  })
}

/** Import a file and return the distinct commands it exports, either directly or in an array. */
export const loadFileCommands = async (filePath: string, modules: Modules = {}): Promise<CLI.Any[]> => {
  // Installed here rather than on import, so that using this package as a library adds no global.
  ;(globalThis as { cmd?: CLI.Define }).cmd = cmd
  provide(modules)
  const mod = (await import(pathToFileURL(filePath).href)) as Record<string, unknown>
  return [...new Set(Object.values(mod).flat().filter(isCmd))]
}
