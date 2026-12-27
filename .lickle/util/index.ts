/// <reference types="bun" />
/// <reference path="../../cli/src/t.d.ts" />

import fs from 'node:fs/promises'
import path from 'node:path'

import { task } from '@lickle/cli/util'

const root = path.join(import.meta.dirname, '../../')
export const pth = (...parts: string[]) => path.join(root, ...parts)

export const run_tests = (modules: string[], watch: boolean) =>
  task.run('bun', 'test', ...(watch ? ['--watch'] : []), ...modules.map((area) => pth('cli/src', area)))

export const run_pkg = async (e: { dir: string }) => {
  const dir = path.resolve(root, e.dir)
  const src = (name: string) => pth('cli/src', `${name}.ts`)
  const { private: _private, devDependencies: _dev, ...manifest } = await Bun.file(pth('cli/package.json')).json()

  const target = Bun.file(path.join(dir, 'package.json'))
  if ((await target.exists()) && (await target.json()).private)
    throw new Error(`${dir} holds a source package, which building there would overwrite`)

  const [code, types] = await Promise.all([
    // Split, so that the entry points share one `cmd`. Completers made with one copy are unknown to another.
    Bun.build({ entrypoints: ['index', 'util/index', 'lickle', 'lick'].map(src), target: 'bun', splitting: true }),
    Bun.build({ entrypoints: ['index', 'util/index'].map(src), target: 'bun', dts: true }),
  ])
  const files = new Map<string, Blob>([
    ['t.d.ts', Bun.file(src('t.d'))],
    ['README.md', Bun.file(pth('README.md'))],
  ])
  for (const output of [...code.outputs, ...types.outputs.filter((output) => output.kind === 'declaration')])
    files.set(path.normalize(output.path), output)

  for (const [file, content] of files) await Bun.write(path.join(dir, file), content)
  for (const bin of ['lickle.js', 'lick.js']) await fs.chmod(path.join(dir, bin), 0o755)

  const published = {
    ...manifest,
    // Listed one by one, so that files left over from an earlier build are not published.
    files: [...files.keys()].sort(),
    exports: {
      '.': entry('index'),
      './types': { types: './index.d.ts' },
      './util': entry('util/index'),
      './util/types': { types: './util/index.d.ts' },
    },
    bin: { lickle: './lickle.js', lick: './lick.js' },
  }
  await Bun.write(target, `${JSON.stringify(published, null, 2)}\n`)
  await fs.copyFile(pth('README.md'), path.join(dir, 'README.md'))
  console.log(`Built ${manifest.name}@${manifest.version} in ${path.relative(process.cwd(), dir) || '.'}`)
}

/** Where an entry point's code and types end up in the published package. */
const entry = (name: string) => ({ types: `./${name}.d.ts`, default: `./${name}.js` })
