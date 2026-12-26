/// <reference types="bun" />
/// <reference path="../pkg/cli/src/t.d.ts" />

import fs from 'node:fs/promises'
import path from 'node:path'

import { l, sh } from '@lickle/cli'

const root = path.join(import.meta.dirname, '../')
const pth = (...parts: string[]) => path.join(root, ...parts)

const test = l(
  `
  # Runs tests
  test <pkg:cli|cmd|loader...>
    -w,--watch                    # Start watch process
`,
  async (e) => {
    await sh.all(...e.pkg.map((p) => sh.run('bun', 'test', pth('pkg', p), ...(e.watch ? ['--watch'] : []))))
  },
)

/** A package's declarations, kept under `types` as its own name will not exist once published. */
const bundleTypes = async (name: string): Promise<[file: string, content: Blob][]> => {
  const { outputs } = await Bun.build({ entrypoints: [pth('pkg', name, 'src/index.ts')], target: 'bun', dts: true })
  return outputs
    .filter((output) => output.kind === 'declaration')
    .map((output) => [path.join('types', name, output.path), output])
}

const pkg = l(
  `
  # Bundle everything into a single publishable package
  pkg
    --dir=dist  # Output directory, relative to the workspace
`,
  async (e) => {
    const dir = path.resolve(root, e.dir)
    const source = await Bun.file(pth('pkg/cli/package.json')).json()
    const { private: _private, devDependencies: _dev, dependencies = {}, ...manifest } = source

    // Never write over a source package.
    const target = Bun.file(path.join(dir, 'package.json'))
    if ((await target.exists()) && ((await target.json()).private || (await target.json()).name !== manifest.name))
      throw new Error(`${dir} already contains a different package`)

    const { outputs } = await Bun.build({
      entrypoints: ['index.ts', 'shell.ts', 'lickle.ts'].map((file) => pth('pkg/cli/src', file)),
      target: 'bun',
      // The entry points must share one copy of `l`, or completers made with one are unknown to the other.
      splitting: true,
    })

    const publicNames = (code: string) => code.replace(/@lickle\/(cmd|shell)\b/g, `${manifest.name}/types/$1`)
    const files: [file: string, content: Blob | string][] = [
      ...outputs.map((output): [string, Blob] => [path.normalize(output.path), output]),
      ...(await Promise.all(['cmd', 'shell'].map(bundleTypes))).flat(),
      ['index.d.ts', publicNames(`export * as sh from '@lickle/shell'\nexport * from '@lickle/cmd'\n`)],
      ['shell.d.ts', publicNames(`export * from '@lickle/shell'\n`)],
      ['t.d.ts', publicNames(await Bun.file(pth('pkg/cli/src/t.d.ts')).text())],
    ]

    const external = Object.entries<string>(dependencies).filter(([, version]) => !version.startsWith('workspace:'))
    const published = {
      ...manifest,
      // Listed one by one, so that files left over from an earlier build are not published.
      files: files.map(([file]) => file).sort(),
      exports: {
        '.': { types: './index.d.ts', default: './index.js' },
        './sh': { types: './shell.d.ts', default: './shell.js' },
        './types/*': { types: './types/*/index.d.ts' },
      },
      bin: { lickle: './lickle.js' },
      ...(external.length > 0 && { dependencies: Object.fromEntries(external) }),
    }

    for (const [file, content] of files) await Bun.write(path.join(dir, file), content)
    await fs.chmod(path.join(dir, 'lickle.js'), 0o755)
    await Bun.write(target, `${JSON.stringify(published, null, 2)}\n`)
    console.log(`Built ${manifest.name}@${manifest.version} in ${path.relative(process.cwd(), dir) || '.'}`)
  },
)

export const run = l('run', 'Workspace cli', [test, pkg])
