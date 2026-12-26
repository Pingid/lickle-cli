import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runCli } from './index.ts'
import { allow, EXEC_MARKER } from './trust.ts'

let dir: string
const state = () => path.join(dir, 'state')
const write = (name: string, code: string) => Bun.write(path.join(dir, '.lickle', name), code)

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lickle-test-')))
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const cli = async (...args: string[]) => {
  const out: string[] = []
  const err: string[] = []
  const code = await runCli(args, {
    cwd: dir,
    state: state(),
    globaldts: 'unused',
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}

describe('the lickle command', () => {
  test('neither lists nor runs project commands', async () => {
    await write('zproj.ts', `throw new Error('loaded')`)
    const help = await cli('--help')
    expect(help.code).toBe(0)
    expect(help.out).toContain('allow')
    expect(help.out).not.toContain('zproj')
    expect((await cli('__complete', '--', '')).out).not.toContain('zproj')
    expect(await cli('zproj')).toMatchObject({ code: 1, err: expect.stringContaining('Unknown command: lickle zproj') })
  })

  test('completes its own commands', async () => {
    const lines = (await cli('__complete', '--', '')).out.split('\n')
    expect(lines.map((line) => line.split('\t')[0])).toEqual(['init', 'completion', 'hook', 'allow', 'deny', ':none'])
  })
})

describe('command files', () => {
  const exec = async (name: string, code: string, ...args: string[]) => {
    await write(`${name}.ts`, code)
    await allow(dir, state(), 'unused')
    return cli(EXEC_MARKER, state(), path.join(dir, '.lickle', `${name}.ts`), ...args)
  }

  test('a single export is the program, named after the file', async () => {
    const code = `const x = l('other <n:int>', (a) => a.n)\nexport { x }\nexport default x`
    expect((await exec('single', code, '3')).code).toBe(3)
    expect((await exec('single', code, '--help')).out).toContain('Usage: single <n>')
  })

  test('several exports become subcommands', async () => {
    const code = `l('hidden', () => 0)
      export const a = l('one', () => 4)
      export const rest = [l('two', () => 5)]
      export const other = { name: 'not a command' }`
    expect((await exec('several', code, 'two')).code).toBe(5)
    const { out } = await exec('several', code, '--help')
    expect(out).toContain('one')
    expect(out).not.toContain('hidden')
    expect(out).not.toContain('not a command')
  })

  test('reports a file without exported commands', async () => {
    const { code, err } = await exec('none', `l('forgotten', () => 0)`)
    expect(code).toBe(1)
    expect(err).toContain('does not export any commands')
  })
})
