import { describe, expect, test } from 'bun:test'
import { define as cmd } from './define/index.ts'
import type { CLI } from './define/types.ts'
import { resolve } from './completion/index.ts'
import { formatHelp } from './help/index.ts'
import { CliError, parseArgs, resolveCommand } from './parse/index.ts'
import { execute, interpolateShell, run } from './run/index.ts'

describe('parseArgs & resolveCommand', () => {
  const deploy = cmd(
    `# Deploy service
    deploy
      <env>                 # Environment
      -t,--tag=latest       # Image tag
      -d,--dry-run          # Dry run`,
    () => {},
  )

  const parent = cmd('ops', 'Operations', [deploy])

  test('resolves nested subcommands', () => {
    const resolved = resolveCommand(parent, ['deploy', 'prod', '-d'])
    expect(resolved.path).toEqual(['ops', 'deploy'])
    expect(resolved.rest).toEqual(['prod', '-d'])
  })

  test('parses positionals, options, defaults, and flags', () => {
    expect(parseArgs(deploy, ['prod', '-d'])).toEqual({
      help: false,
      args: { env: 'prod', tag: 'latest', dryRun: true },
    })

    expect(parseArgs(deploy, ['--env=staging', '--tag', 'v1.2', '--no-dry-run'])).toEqual({
      help: false,
      args: { env: 'staging', tag: 'v1.2', dryRun: false },
    })
  })

  test('returns help mode on -h/--help', () => {
    expect(parseArgs(deploy, ['--help'])).toEqual({ help: true })
    expect(parseArgs(deploy, ['prod', '-h'])).toEqual({ help: true })
  })

  test('throws CliError for missing required args and unknown flags', () => {
    expect(() => parseArgs(deploy, [])).toThrow(CliError)
    expect(() => parseArgs(deploy, ['prod', '--nope'])).toThrow(CliError)
  })
})

describe('execute & run', () => {
  const capture = () => {
    const out: string[] = []
    const err: string[] = []
    return { out, err, stdout: (t: string) => out.push(t), stderr: (t: string) => err.push(t) }
  }

  test('runs a single command as the root', async () => {
    let seen: unknown
    const greet = cmd('greet <name> --loud', (a) => {
      seen = a
    })
    expect(await execute(greet, ['bob', '--loud'])).toBe(0)
    expect(seen).toEqual({ name: 'bob', loud: true })

    const io = capture()
    expect(await execute(greet, ['--help'], io)).toBe(0)
    expect(io.out.join()).toContain('Usage: greet <name> [options]')
    expect(await execute(greet, [], io)).toBe(1)
    expect(io.err.join()).toContain('Missing required argument: name')
  })

  test('answers completion for a single command and a group', async () => {
    const one = cmd('greet <who:a|b>', () => {})
    const io = capture()
    await execute(one, ['__complete', '--', ''], io)
    await execute(cmd('cli', 'A cli', [one]), ['__complete', '--', ''], io)
    expect(io.out).toEqual(['a', 'b', ':none', 'greet', ':none'])
  })

  test('reports unknown subcommands and shows help for a bare group', async () => {
    const cli = cmd('cli', 'A cli', [cmd('sub', () => {})])
    const io = capture()
    expect(await execute(cli, [], io)).toBe(0)
    expect(io.out.join()).toContain('Usage: cli <command>')
    expect(await execute(cli, ['nope'], io)).toBe(1)
    expect(io.err[0]).toContain('Unknown command: cli nope')
  })

  test('run takes process.argv and sets the exit code', async () => {
    const before = process.exitCode
    try {
      expect(
        await run(
          cmd('fail <code:int>', (a) => a.code),
          ['bun', 'script.ts', '3'],
        ),
      ).toBe(3)
      expect(process.exitCode).toBe(3)
    } finally {
      process.exitCode = before ?? 0
    }
  })

  test('interpolates shell templates safely', () => {
    expect(interpolateShell('echo {{msg}}', { msg: "it's ok" })).toBe("echo 'it'\\''s ok'")
    expect(interpolateShell('run {{tags}}', { tags: ['a', "b'c"] })).toBe("run 'a' 'b'\\''c'")
  })
})

describe('extended argument types', () => {
  const build = cmd(
    `# Build artifacts
    build
      <mode:dev|prod>     # Build mode
      [files:file...]     # Input files
      --port:int=3000     # Port
      --ratio:num         # Sample ratio
      -t,--tags...        # Extra tags`,
    (a) => a,
  )

  test('coerces enum, integer, number, and array values (flag & variadic positional)', () => {
    expect(parseArgs(build, ['prod', 'a.ts', 'b.ts', '--ratio', '0.75', '-t', 'v1', '--tags=v2'])).toEqual({
      help: false,
      args: {
        mode: 'prod',
        port: 3000,
        ratio: 0.75,
        tags: ['v1', 'v2'],
        files: ['a.ts', 'b.ts'],
      },
    })
  })

  test('rejects invalid enum, integer, and number values', () => {
    expect(() => parseArgs(build, ['staging'])).toThrow(CliError)
    expect(() => parseArgs(build, ['dev', '--port', '3.5'])).toThrow(CliError)
    expect(() => parseArgs(build, ['dev', '--ratio', 'abc'])).toThrow(CliError)
    expect(() => parseArgs(build, ['dev', '--ratio', 'Infinity'])).toThrow(CliError)
  })

  test('formats help and infers enum & array completions', async () => {
    const help = formatHelp(build, ['lickle', 'build'])
    expect(help).toContain('lickle build <mode> [files...] [options]')
    expect(help).toContain('--mode <dev|prod>')
    expect(help).toContain('choices: dev, prod')
    expect(help).toContain('--port <integer>')
    expect(help).toContain('--ratio <number>')

    const root: CLI.ParentCmd = { name: 'lickle', commands: [build] }
    const modeRes = await resolve(root, ['build', ''])
    expect(modeRes.items).toEqual([{ value: 'dev' }, { value: 'prod' }])

    const fileRes = await resolve(root, ['build', 'dev', 'a.ts', ''])
    expect(fileRes.directive).toBe('file')
  })
})
