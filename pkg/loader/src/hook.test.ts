import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const LICKLE = path.resolve(import.meta.dir, '../../cli/src/lickle.ts')

let root: string
const roots: string[] = []
const project = () => path.join(root, "my 'proj' [x]")
const command = (name: string) =>
  `export default l('ignored <what:build|check>', (a) => console.log('${name}', a.what, process.cwd()))`

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lickle-hook-')))
  roots.push(root)
  await Bun.write(path.join(project(), '.lickle/zproj.ts'), command('zproj'))
  await fs.mkdir(path.join(project(), 'sub/deep'), { recursive: true })
  await fs.mkdir(path.join(root, 'other'))
})
afterAll(() => Promise.all(roots.map((dir) => fs.rm(dir, { recursive: true, force: true }))))

const spawn = async (cmd: string[], cwd: string, extraPath = '') => {
  const proc = Bun.spawn(cmd, {
    cwd,
    env: {
      ...process.env,
      PATH: `${process.env['PATH']}${extraPath}`,
      XDG_STATE_HOME: path.join(root, 'state'),
      HOME: root,
      P: project(),
      R: root,
      LICKLE,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { out, err, code }
}
const lickle = (args: string[], cwd = project()) => spawn([LICKLE, ...args], cwd)

describe('allow & deny', () => {
  test('never run project code, even when a preload or a command tries to', async () => {
    const evil = `await Bun.write(${JSON.stringify(path.join(root, 'pwned'))}, '')`
    await Bun.write(path.join(project(), 'bunfig.toml'), 'preload = ["./evil.ts"]')
    await Bun.write(path.join(project(), 'evil.ts'), evil)
    await Bun.write(path.join(project(), '.lickle/zproj.ts'), `${evil}\nexport const allow = l('allow', () => {})`)
    for (const args of [['hook', 'zsh'], ['allow'], ['deny']]) expect((await lickle(args)).code).toBe(0)
    expect(await Bun.file(path.join(root, 'pwned')).exists()).toBe(false)
  })

  test('skips helpers and names that are already commands', async () => {
    for (const name of ['_shared', 'index', 'ls', 'types.d', 'zproj.test'])
      await Bun.write(path.join(project(), `.lickle/${name}.ts`), command(name))
    const { out, err } = await lickle(['allow'], path.join(project(), 'sub/deep'))
    expect(out).toBe('Enabled: zproj\n')
    expect(err).toBe('Skipped, already on your PATH: ls\n')
  })

  test('init creates a command that can be allowed, without overwriting', async () => {
    const cwd = path.join(root, 'other')
    expect((await lickle(['init', 'zhello'], cwd)).out).toContain('Created .lickle/zhello.ts')
    expect((await lickle(['allow'], cwd)).out).toBe('Enabled: zhello\n')
    const launcher = path.join(root, 'state/lickle', cwd, '.lickle/bin/zhello')
    expect((await spawn([launcher], cwd)).out).toBe('Hello from lickle!\n')

    expect((await lickle(['init', 'zhello'], cwd)).err).toContain('already exists')
    for (const name of ['index', '../x', '_x'])
      expect((await lickle(['init', name], cwd)).err).toContain('cannot be used as a command name')
  })

  test("commands and helpers import lickle's own l and sh, even over an installed copy", async () => {
    const installed = path.join(project(), 'node_modules/@lickle/cli')
    await Bun.write(path.join(project(), '.lickle/_shared.ts'), `export { sh } from '@lickle/cli'`)
    await Bun.write(
      path.join(project(), '.lickle/zproj.ts'),
      `import { l, sh, type CLI } from '@lickle/cli'
      import { sh as shared } from './_shared.ts'
      const tag = l.complete(() => ['latest'])
      export const main: CLI.Any = l(\`main <t:\${tag}>\`, async (a) => {
        await sh.all(sh.run('echo', a.t, String(sh === shared && l === globalThis.l)))
      })`,
    )
    await lickle(['allow'])
    const launcher = path.join(root, 'state/lickle', project(), '.lickle/bin/zproj')
    expect(await spawn([launcher, 'v1'], project())).toEqual({ out: 'v1 true\n', err: '', code: 0 })
    expect((await spawn([launcher, '__complete', '--', ''], project())).out).toContain('latest')

    await Bun.write(path.join(installed, 'package.json'), '{"name":"@lickle/cli","exports":"./index.ts"}')
    await Bun.write(path.join(installed, 'index.ts'), `throw new Error('installed copy')`)
    expect(await spawn([launcher, 'v1'], project())).toEqual({ out: 'v1 true\n', err: '', code: 0 })
  })

  test('explains when there is no project', async () => {
    const { err, code } = await lickle(['allow'], path.join(root, 'other'))
    expect(code).toBe(1)
    expect(err).toContain('No .lickle directory found')
  })
})

const shells = [
  { name: 'zsh', bin: Bun.which('zsh'), args: ['-f', '-c'], prompt: ':' },
  { name: 'bash', bin: Bun.which('bash'), args: ['--noprofile', '--norc', '-c'], prompt: '_lickle_hook' },
  { name: 'bash', bin: '/bin/bash', args: ['--noprofile', '--norc', '-c'], prompt: '_lickle_hook' },
  { name: 'fish', bin: Bun.which('fish'), args: ['--no-config', '-c'], prompt: ':' },
]

for (const { name, bin, args, prompt } of shells) {
  if (!bin || !(await Bun.file(bin).exists())) continue
  const init = name === 'fish' ? '$LICKLE hook fish | source' : `eval "$($LICKLE hook ${name})"`
  const has =
    name === 'fish' ? 'type -q zproj; and echo yes; or echo no' : 'command -v zproj >/dev/null && echo yes || echo no'
  const refresh = name === 'zsh' ? '_lickle_hook' : name === 'fish' ? 'emit fish_prompt' : prompt
  const sh = (lines: string[], extraPath?: string) =>
    spawn([bin, ...args, [init, ...lines].join('\n')], root, extraPath)

  describe(`${name} hook (${bin})`, () => {
    test('adds commands inside an allowed project and removes them outside', async () => {
      const { out, err } = await sh([
        `cd "$P/sub/deep"; ${prompt}`,
        has,
        '$LICKLE allow',
        refresh,
        has,
        'zproj build',
        `cd "$R/other"; ${prompt}`,
        has,
        `cd "$P"; ${prompt}`,
        'zproj check',
        '$LICKLE deny >/dev/null',
        refresh,
        has,
      ])
      expect(out.trim().split('\n')).toEqual([
        'no',
        'Enabled: zproj',
        'yes',
        `zproj build ${project()}/sub/deep`,
        'no',
        `zproj check ${project()}`,
        'no',
      ])
      expect(err).toBe(
        `lickle: ${project()} has commands that are not enabled. Review them, then run "lickle allow" (or "lickle deny" to hide this).\n`,
      )
    })

    test('refuses to run once a file changes, until allowed again', async () => {
      await lickle(['allow'])
      await Bun.write(path.join(project(), '.lickle/_helper.ts'), 'export {}')
      const { out, err } = await sh([`cd "$P"; ${prompt}`, 'zproj build', '$LICKLE allow', 'zproj build'])
      expect(err).toContain('has changed since it was allowed')
      expect(out).toBe(`Enabled: zproj\nzproj build ${project()}\n`)
    })

    test('keeps other PATH changes, never shadows and clears inherited entries', async () => {
      await lickle(['allow'])
      const stale = `${path.join(root, 'state/lickle')}${root}/gone/.lickle/bin`
      const add = name === 'fish' ? 'set -gx PATH $R/mine $PATH' : 'export PATH="$R/mine:$PATH"'
      const show = name === 'fish' ? 'string join : $PATH' : 'echo "$PATH"'
      const { out } = await sh(
        [show, `cd "$P"; ${prompt}`, show, add, `cd "$R"; ${prompt}`, show],
        `:${stale}:${stale}2`,
      )
      const [first, inside, after] = out.trim().split('\n')
      expect(first).toBe(process.env['PATH']!)
      expect(inside).toBe(`${process.env['PATH']}:${root}/state/lickle${project()}/.lickle/bin`)
      expect(after).toBe(`${root}/mine:${process.env['PATH']}`)
    })
  })
}

const fish = Bun.which('fish')
const bash = Bun.which('bash')
const zsh = Bun.which('zsh')

describe('completion through the hook', () => {
  test.skipIf(!fish)('fish', async () => {
    await lickle(['allow'])
    const { out } = await spawn(
      [fish!, '--no-config', '-c', '$LICKLE hook fish | source\ncd $P\ncomplete -C "zproj "'],
      root,
    )
    expect(out).toBe('build\ncheck\n')
  })

  test.skipIf(!bash)('bash', async () => {
    await lickle(['allow'])
    const script = `eval "$($LICKLE hook bash)"; cd "$P"; _lickle_hook; complete -p zproj
      COMP_WORDS=(zproj ""); COMP_CWORD=1; _lickle_cmd_zproj; echo "\${COMPREPLY[@]}"`
    const { out } = await spawn([bash!, '--noprofile', '--norc', '-c', script], root)
    expect(out).toContain('-F _lickle_cmd_zproj zproj')
    expect(out).toContain('build check')
  })

  test.skipIf(!zsh)('zsh', async () => {
    await lickle(['allow'])
    const script = `autoload -Uz compinit; compinit -u -d $R/dump; eval "$($LICKLE hook zsh)"; cd $P
      echo $_comps[zproj] $+functions[_lickle_cmd_zproj]`
    const { out } = await spawn([zsh!, '-f', '-c', script], root)
    expect(out).toBe('_lickle_cmd_zproj 1\n')
  })
})
