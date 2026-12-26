import { describe, expect, test } from 'bun:test'
import { define as l } from '../define/index.ts'
import type { CLI } from '../define/types.ts'
import { buildTable, generateScript, resolve, runCallback, site } from './index.ts'

const makeRoot = (): CLI.ParentCmd => {
  const pods = l.complete(async ({ word }) =>
    [
      { value: 'api-1', description: 'Running' },
      { value: 'worker-1', description: 'Idle' },
    ].filter((item) => item.value.startsWith(word)),
  )
  const broken = l.complete(() => {
    throw new Error('boom')
  })

  const deploy = l(
    `# Deploy a service
    deploy
      <env:${l.complete(['dev', 'prod'])}>  # Target environment
      --config:file                         # Config file
      --out:dir                             # Output dir
      --pod:${pods}                         # Pod name
      --broken:${broken}                    # Always throws
      -d,--dry-run                          # Dry run`,
    () => {},
  )

  const ops = l('ops', 'Operations', [deploy])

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
    expect(envRes.items).toEqual([
      { value: '--env=dev' },
      { value: '--env=prod' },
    ])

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
