import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { define as cmd } from '../define/index.ts'
import type { CLI } from '../define/types.ts'
import { buildTable, generateScript, resolve, runCallback, site } from './index.ts'

const makeRoot = (): CLI.ParentCmd => {
  const pods = cmd.complete(async ({ word }) =>
    [
      { value: 'api-1', description: 'Running' },
      { value: 'worker-1', description: 'Idle' },
    ].filter((item) => item.value.startsWith(word)),
  )
  const broken = cmd.complete(() => {
    throw new Error('boom')
  })

  const deploy = cmd(
    `# Deploy a service
    deploy
      <env:${cmd.complete(['dev', 'prod'])}>  # Target environment
      --config:file                         # Config file
      --out:dir                             # Output dir
      --pod:${pods}                         # Pod name
      --broken:${broken}                    # Always throws
      -d,--dry-run                          # Dry run`,
    () => {},
  )

  const ops = cmd('ops', 'Operations', [deploy])

  return {
    name: 'lickle',
    description: 'Local project CLI',
    commands: [ops],
  }
}

describe('buildTable', () => {
  test('flattens commands, flags, positionals, and specs', () => {
    const entries = buildTable(makeRoot())
    expect(entries.map((e) => e.path)).toEqual([[], ['ops'], ['ops', 'deploy']])

    const deploy = entries[2]!
    expect(deploy.positionals).toEqual([['dev', 'prod']])
    expect(deploy.flags.find((f) => f.names[0] === '--pod')?.spec).toBe('call')
    expect(deploy.flags.find((f) => f.names[0] === '--config')?.spec).toBe('file')
    expect(deploy.flags.find((f) => f.names[0] === '--dry-run')?.takes).toBe(false)
    expect(deploy.flags.some((f) => f.names[0] === '--help')).toBe(true)
  })
})

describe('site & resolve', () => {
  const root = makeRoot()

  test('places cursor at root, subcommand, flags, and values', () => {
    expect(site(root, ['']).commands).toBe(true)
    expect(site(root, ['ops', '']).commands).toBe(true)
    expect(site(root, ['ops', 'deploy', '-']).kind).toBe('flag')
    expect(site(root, ['ops', 'deploy', '--env', '']).kind).toBe('value')
    expect(site(root, ['ops', 'deploy', '--env=d'])).toMatchObject({
      kind: 'value',
      prefix: '--env=',
      word: 'd',
    })
  })

  test('resolves static lists, file/dir directives, async callbacks, and --no- flags', async () => {
    const envRes = await resolve(root, ['ops', 'deploy', '--env=d'])
    expect(envRes.directive).toBe('none')
    expect(envRes.items).toEqual([{ value: '--env=dev' }, { value: '--env=prod' }])

    const fileRes = await resolve(root, ['ops', 'deploy', '--config', ''])
    expect(fileRes.directive).toBe('file')

    const dirRes = await resolve(root, ['ops', 'deploy', '--out', ''])
    expect(dirRes.directive).toBe('dir')

    const podRes = await resolve(root, ['ops', 'deploy', '--pod', 'a'])
    expect(podRes.directive).toBe('none')
    expect(podRes.items).toEqual([{ value: 'api-1', description: 'Running' }])

    const noFlagRes = await resolve(root, ['ops', 'deploy', '--no'])
    expect(noFlagRes.items.some((i) => i.value === '--no-dry-run')).toBe(true)
  })

  test('degrades safely when a completion callback throws', async () => {
    const res = await resolve(root, ['ops', 'deploy', '--broken', ''])
    expect(res.directive).toBe('default')
    expect(res.items).toEqual([])
    expect(res.error).toBeInstanceOf(Error)
  })
})

describe('runCallback', () => {
  test('emits value\\tdescription lines and trailing directive', async () => {
    const out: string[] = []
    const code = await runCallback(makeRoot(), ['--', 'ops', 'deploy', '--pod', ''], {
      stdout: (l) => out.push(l),
      stderr: () => {},
    })
    expect(code).toBe(0)
    expect(out).toEqual(['api-1\tRunning', 'worker-1\tIdle', ':none'])
  })
})

describe('generateScript syntax checks', () => {
  const root = makeRoot()

  for (const shell of ['bash', 'zsh', 'fish'] as const) {
    for (const isStatic of [false, true]) {
      test(`${shell} (${isStatic ? 'static' : 'dynamic'}) generates valid script`, async () => {
        const script = generateScript(shell, root, {
          name: 'lickle',
          invoke: isStatic ? undefined : ['bun', 'pkg/cli/src/index.ts'],
          static: isStatic,
        })
        expect(script.length).toBeGreaterThan(100)
        if (isStatic) {
          expect(script).not.toContain('__complete')
          expect(script).toContain('deploy')
        } else {
          expect(script).toContain('__complete')
          expect(script).not.toContain('deploy')
        }

        const which = Bun.which(shell)
        if (!which) return

        const proc = Bun.spawn([which, '-n'], {
          stdin: new Response(script),
          stdout: 'pipe',
          stderr: 'pipe',
        })
        const exitCode = await proc.exited
        const stderr = await new Response(proc.stderr).text()
        expect(stderr).toBe('')
        expect(exitCode).toBe(0)
      })
    }
  }
})

describe('suggestion order in real shells', () => {
  /** Press Tab in an interactive shell and return the suggestions in the order they are listed. */
  const press = async (shell: string, args: string[], setup: string, line: string): Promise<string[]> => {
    let out = ''
    const terminal = new Bun.Terminal({ cols: 100, rows: 40, data: (_, chunk) => (out += Buffer.from(chunk)) })
    const env = { ...process.env, TERM: 'dumb', PS1: '> ', HISTFILE: '' }
    const proc = Bun.spawn([shell, ...args], { terminal, env })
    const until = async (text: string) => {
      for (let i = 0; i < 300 && !out.includes(text); i++) await Bun.sleep(10)
    }
    terminal.write(`${setup}; echo rea''dy\r`)
    await until('ready')
    await Bun.sleep(50)
    out = ''
    terminal.write(`${line}\t\t`)
    await until('zlast')
    await Bun.sleep(50)
    proc.kill('SIGKILL')
    await proc.exited
    terminal.close()
    const words = ['prod', 'dev', 'all', 'zlast']
    return words.filter((word) => out.includes(word)).sort((a, b) => out.indexOf(a) - out.indexOf(b))
  }

  const dirs: string[] = []
  afterAll(() => Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true }))))

  const canKeepOrder = (shell: string): boolean =>
    Bun.spawnSync([shell, '-c', '(( BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1] >= 404 ))']).exitCode === 0

  for (const isStatic of [false, true]) {
    const kind = isStatic ? 'static' : 'dynamic'
    const write = async (shell: 'bash' | 'zsh' | 'fish') => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lickle-order-'))
      dirs.push(dir)
      const app = path.join(dir, 'app.ts')
      // `dev` has a description and the others do not, which must not affect the order either.
      await Bun.write(
        app,
        `import { cmd, run } from ${JSON.stringify(path.resolve(import.meta.dir, '../index.ts'))}
        const noop = () => {}
        const app = cmd('zapp', '', [cmd('prod', noop), cmd('dev # Local', noop), cmd('all', noop), cmd('zlast', noop)])
        if (process.argv[2] === 'script') cmd.completions(app, '${shell}', {
          name: 'zapp', static: ${isStatic}, invoke: [process.execPath, import.meta.path],
        })
        else run(app)`,
      )
      const script = path.join(dir, 'script')
      await Bun.write(script, Bun.spawnSync([process.execPath, app, 'script']).stdout)
      return { dir, script }
    }
    const expected = ['prod', 'dev', 'all', 'zlast']

    const zsh = Bun.which('zsh')
    test.skipIf(!zsh)(`zsh (${kind})`, async () => {
      const { dir, script } = await write('zsh')
      const setup = `autoload -Uz compinit; compinit -u -d ${dir}/dump; source ${script}`
      expect(await press(zsh!, ['-f', '-i'], setup, 'zapp ')).toEqual(expected)
    })

    const bash = Bun.which('bash')
    test.skipIf(!bash || !canKeepOrder(bash))(`bash (${kind})`, async () => {
      const { script } = await write('bash')
      expect(await press(bash!, ['--norc', '--noprofile', '-i'], `source ${script}`, 'zapp ')).toEqual(expected)
    })

    const fish = Bun.which('fish')
    test.skipIf(!fish)(`fish (${kind})`, async () => {
      const { script } = await write('fish')
      const { stdout } = Bun.spawnSync([fish!, '--no-config', '-c', `source ${script}; complete -C 'zapp '`])
      expect(stdout.toString()).toBe('prod\ndev\tLocal\nall\nzlast\n')
    })
  }
})
