import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const LICKLE = path.resolve(import.meta.dir, '../lickle.ts')

let root: string
const roots: string[] = []
const project = () => path.join(root, "my 'proj' [x]")
const command = (name: string) =>
  `export default cmd('ignored <what:build|check>', (a) => console.log('${name}', a.what, process.cwd()))`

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
    await Bun.write(path.join(project(), '.lickle/zproj.ts'), `${evil}\nexport const allow = cmd('allow', () => {})`)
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
    expect((await spawn([launcher], cwd)).out).toBe('Hello, world!\n')
    expect((await spawn([launcher, 'Ada', '-t', '2', '--style', 'shout'], cwd)).out).toBe('HELLO, ADA!\n'.repeat(2))
    expect((await spawn([launcher, '--help'], cwd)).out).toContain('Who to greet')
    expect((await spawn([launcher, '__complete', '--', ''], cwd)).out).toContain('Grace')

    expect((await lickle(['init', 'zhello'], cwd)).err).toContain('already exists')
    for (const name of ['index', '../x', '_x'])
      expect((await lickle(['init', name], cwd)).err).toContain('cannot be used as a command name')
  })

  test("commands and helpers import lickle's own cmd and task, even over an installed copy", async () => {
    const installed = path.join(project(), 'node_modules/@lickle/cli')
    await Bun.write(path.join(project(), '.lickle/_shared.ts'), `export { task } from '@lickle/cli/util'`)
    await Bun.write(
      path.join(project(), '.lickle/zproj.ts'),
      `import { cmd, type CLI } from '@lickle/cli'
      import { task } from '@lickle/cli/util'
      import { task as shared } from './_shared.ts'
      const tag = cmd.complete(() => ['latest'])
      export const main: CLI.Any = cmd(\`main <t:\${tag}>\`, async (a) => {
        await task.all(task.run('echo', a.t, String(task === shared && cmd === globalThis.cmd)))
      })`,
    )
    await lickle(['allow'])
    const launcher = path.join(root, 'state/lickle', project(), '.lickle/bin/zproj')
    expect(await spawn([launcher, 'v1'], project())).toEqual({ out: 'v1 true\n', err: '', code: 0 })
    expect((await spawn([launcher, '__complete', '--', ''], project())).out).toContain('latest')

    await Bun.write(
      path.join(installed, 'package.json'),
      '{"name":"@lickle/cli","exports":{".":"./index.ts","./util":"./index.ts"}}',
    )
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

    test('uses every .lickle up to the project root, closest first', async () => {
      const [repo, app] = [path.join(root, 'repo'), path.join(root, 'repo/apps/my app')]
      const say = (text: string) => `export default cmd('x', () => console.log('${text}'))`
      await Bun.write(path.join(root, '.lickle/zoutside.ts'), say('outside'))
      await Bun.write(path.join(repo, '.git'), 'gitdir: elsewhere')
      await Bun.write(path.join(repo, '.lickle/zroot.ts'), say('root'))
      await Bun.write(path.join(repo, '.lickle/zboth.ts'), say('both from root'))
      await Bun.write(path.join(app, '.lickle/zboth.ts'), say('both from app'))
      await fs.mkdir(path.join(app, 'src'))
      const outside = has.replace('zproj', 'zoutside')

      const { out, err } = await sh([
        `cd "$R/repo"; ${prompt}`,
        `cd "$R/repo/apps/my app/src"; ${prompt}`,
        refresh,
        '$LICKLE allow',
        refresh,
        'zroot; zboth',
        outside,
        `cd "$R/repo/apps"; ${prompt}`,
        'zroot; zboth',
        `cd "$R/repo/apps/my app"; ${prompt}`,
        'zboth',
        '$LICKLE deny',
        refresh,
        has.replace('zproj', 'zroot'),
      ])
      expect(out.trim().split('\n')).toEqual([
        `Enabled in ${app}: zboth`,
        `Enabled in ${repo}: zboth, zroot`,
        'root',
        'both from app',
        'no',
        'root',
        'both from root',
        'both from app',
        `Disabled commands in ${app}`,
        `Disabled commands in ${repo}`,
        'no',
      ])
      // Each is mentioned once, when it first comes into use.
      expect(err.match(/lickle: .* has commands/g)).toEqual([
        `lickle: ${repo} has commands`,
        `lickle: ${app} has commands`,
      ])
    })

    test('--trust-all needs no approval, follows changes and still respects deny', async () => {
      const trusting = init.replace(`hook ${name}`, `hook ${name} --trust-all`)
      const write = (file: string, text: string) =>
        `printf '%s' "export default cmd('x', () => console.log('${text}'))" > "$P/.lickle/${file}.ts"`
      const added = has.replace('zproj', 'zadded')
      const { out, err } = await spawn(
        [
          bin,
          ...args,
          [
            trusting,
            `cd "$P/sub"; ${prompt}`,
            'zproj build',
            write('zproj', 'edited'),
            'zproj',
            write('zadded', 'added'),
            refresh,
            'zadded',
            'rm "$P/.lickle/zadded.ts"',
            refresh,
            added,
            '$LICKLE deny >/dev/null',
            refresh,
            has,
            '$LICKLE allow',
            refresh,
            'zproj',
          ].join('\n'),
        ],
        root,
      )
      expect(err).toBe('')
      expect(out.trim().split('\n')).toEqual([
        `zproj build ${project()}/sub`,
        'edited',
        'added',
        'no',
        'no',
        'Enabled: zproj',
        'edited',
      ])

      // Without the flag, nothing that was only trusted by it stays enabled.
      await lickle(['deny'])
      await fs.rm(path.join(root, `state/lickle${project()}`), { recursive: true })
      const strict = await sh([`cd "$P"; ${prompt}`, has], `:${root}/state/lickle/.trust-all${project()}/.lickle/bin`)
      expect(strict.out).toBe('no\n')
      expect(strict.err).toContain('has commands that are not enabled')
    })

    test('--global adds files and directories everywhere, after those of a project', async () => {
      const say = (text: string) => `export default cmd('x <what:one|two>', (a) => console.log('${text}', a.what))`
      const scripts = path.join(root, "my 'scripts'")
      await Bun.write(path.join(scripts, 'zone.ts'), say('one'))
      await Bun.write(path.join(scripts, '_helper.ts'), 'throw 1')
      await Bun.write(path.join(scripts, 'ls.ts'), say('ls'))
      await Bun.write(path.join(root, 'zproj.ts'), say('global'))
      await Bun.write(path.join(root, 'bad name.ts'), say('bad'))
      await lickle(['allow'])

      const globals = ["my 'scripts'", 'zproj.ts', 'gone.ts', 'bad name.ts'].map((file) => `-g "$R/${file}"`).join(' ')
      const script = [
        ...(name === 'zsh' ? ['autoload -Uz compinit; compinit -u -d $R/dump'] : []),
        name === 'fish' ? `$LICKLE hook fish ${globals} | source` : `eval "$($LICKLE hook ${name} ${globals})"`,
        `cd "$R/other"; ${refresh}`,
        'zone one; zproj two',
        `cd "$P"; ${prompt}`,
        'zone two; zproj build',
        `cd "$R/other"; ${prompt}`,
        'zproj one',
        `printf '%s' "export default cmd('x', () => console.log('edited'))" > "$R/zproj.ts"`,
        'zproj',
        {
          zsh: 'echo $_comps[zone]',
          bash: 'complete -p zone | grep -o _lickle_cmd_zone',
          fish: 'complete -C "zone t"',
        }[name]!,
      ]
      const { out, err } = await spawn([bin, ...args, script.join('\n')], root)
      expect(out.trim().split('\n')).toEqual([
        'one one',
        'global two',
        'one two',
        `zproj build ${project()}`,
        'global one',
        'edited',
        name === 'fish' ? 'two' : '_lickle_cmd_zone',
      ])
      expect(err.trim().split('\n')).toEqual([
        `lickle: skipped ${scripts}/ls.ts, as ls is already on your PATH`,
        `lickle: ${root}/gone.ts does not exist`,
        `lickle: ${root}/bad name.ts cannot be used as a command, which needs a name such as deploy.ts`,
      ])
    })

    test('cd moves the shell, but only when run directly from it', async () => {
      const go = `import { cmd, cd } from '@lickle/cli'\nexport default cmd('x <dir>', (a) => cd(a.dir))`
      await Bun.write(path.join(root, 'zgo.ts'), go)
      const target = path.join(root, `it's "a" $HOME [dir]`)
      await fs.mkdir(target)
      const at = name === 'zsh' ? '_lickle_cd; _lickle_hook' : refresh
      const { out, err } = await spawn(
        [
          bin,
          ...args,
          [
            name === 'fish' ? '$LICKLE hook fish -g $R/zgo.ts | source' : `eval "$($LICKLE hook ${name} -g $R/zgo.ts)"`,
            at,
            `zgo 'it'\\''s "a" $HOME [dir]'; pwd`,
            at,
            'pwd',
            at,
            `zgo ../other; ${at}`,
            'pwd',
            'zgo missing',
            `sh -c 'zgo ..; true'; ${at}`,
            'pwd',
            // Commands of the new directory are available straight away.
            '$LICKLE allow >/dev/null; cd "$P"; $LICKLE allow >/dev/null; cd "$R"',
            `zgo "$P"; ${at}`,
            'zproj build',
          ].join('\n'),
        ],
        root,
      )
      const other = path.join(root, 'other')
      expect(out.trim().split('\n')).toEqual([root, target, other, other, `zproj build ${project()}`])
      expect(err).toContain(`${other}/missing is not a directory`)
      expect(err).toContain(`Cannot change directory to ${root}: only works when run directly`)
      expect(await fs.readdir(path.join(root, 'state/lickle/.cd'))).toEqual([])
    })

    test('uses only the closest .lickle when there is no project root', async () => {
      await Bun.write(path.join(root, '.lickle/zproj.ts'), command('outer'))
      await Bun.write(path.join(root, '.lickle/zouter.ts'), command('outer'))
      const { out } = await sh([
        `cd "$R/other"; ${prompt}`,
        '$LICKLE allow',
        `cd "$P"; ${prompt}`,
        '$LICKLE allow',
        refresh,
        has.replace('zproj', 'zouter'),
      ])
      expect(out).toBe('Enabled: zouter, zproj\nEnabled: zproj\nno\n')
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
