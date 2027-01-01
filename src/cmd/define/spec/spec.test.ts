import { describe, expect, test } from 'bun:test'
import { resolve } from '../../completion/index.ts'
import { formatHelp } from '../../help/index.ts'
import { parseArgs } from '../../parse/index.ts'
import { execute } from '../../run/index.ts'
import { define as cmd } from '../index.ts'
import type { CLI } from '../types.ts'
import { parseSpec } from './index.ts'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
/** Checked by tsc, a no-op at runtime. */
const typed = <T extends true>(..._: T[]) => {}

describe('usage string specs', () => {
  test('compiles to a command definition', () => {
    const complete = ['latest', 'next']
    const spec = cmd(
      `# Build artifacts
      build
        <mode:dev|prod>                              # Build mode
        [files:file...]
        -t,--tag:${cmd.complete(complete)}=latest      # Image tag
        -p,--port:int=3000 --ratio:num --dry-run`,
      'make {{mode}}',
    )
    expect(spec).toEqual({
      name: 'build',
      description: 'Build artifacts',
      args: {
        mode: { type: 'enum', values: ['dev', 'prod'], required: true, help: 'Build mode' },
        files: { type: 'array', item: { type: 'text', complete: 'file' } },
        tag: { type: 'text', default: 'latest', short: 't', help: 'Image tag', complete },
        port: { type: 'integer', default: 3000, short: 'p' },
        ratio: { type: 'number' },
        dryRun: { type: 'flag', long: 'dry-run' },
      },
      positional: ['mode', 'files'],
      exec: 'make {{mode}}',
    })
  })

  test('infers handler argument types', () => {
    cmd('build <mode:dev|prod> [files:file...] -t,--tag=latest --port:int=3000 --ratio:num --dry-run', (a) => {
      typed<
        Equal<
          typeof a,
          { mode: 'dev' | 'prod'; files?: string[]; tag: string; port: number; ratio?: number; dryRun: boolean }
        >
      >()
    })
    cmd('get [url=http://x...] --ids:int... --sep=-a,--b', (a) => {
      typed<Equal<typeof a, { url: string; ids?: number[]; sep: string }>>()
    })
    cmd('status', (a) => typed<Equal<typeof a, {}>>())
    // @ts-expect-error unknown argument
    cmd('open <project>', (a) => a.nope)
  })

  test('accepts multi-line specs', () => {
    const spec = cmd(
      `deploy <env>
        -t,--tag=latest
        --dry-run`,
      (a) => typed<Equal<typeof a, { env: string; tag: string; dryRun: boolean }>>(),
    )
    expect(parseArgs(spec, ['prod', '--dry-run'])).toEqual({
      help: false,
      args: { env: 'prod', tag: 'latest', dryRun: true },
    })
  })

  test('keeps ":", "=" and "..." inside defaults', () => {
    const { args } = parseSpec('get [url=http://x?a=b...] --sep=-a,--b')
    expect(args['url']).toEqual({ type: 'text', default: 'http://x?a=b...' })
    expect(args['sep']).toEqual({ type: 'text', default: '-a,--b' })
  })

  test('works through runCli, help and completion', async () => {
    let seen: unknown
    const open = cmd(
      `open
        <project:${cmd.complete(() => ['a', 'b'])}>  # Directory
        --dry-run`,
      (a) => {
        seen = a
      },
    )
    expect(await execute({ name: 'lickle', commands: [open] }, ['open', 'x', '--dry-run'])).toBe(0)
    expect(seen).toEqual({ project: 'x', dryRun: true })
    expect(formatHelp(open, ['lickle', 'open'])).toContain('lickle open <project> [options]')
    expect(formatHelp(open, ['lickle', 'open'])).toContain('Directory (required)')
    const { items } = await resolve({ name: 'lickle', commands: [open] }, ['open', ''])
    expect(items.map((i) => i.value)).toEqual(['a', 'b'])
  })

  test('cmd() takes help from comments and completion from interpolated completers', async () => {
    const tags = cmd.complete(() => ['latest', 'dev'])
    const build = cmd(
      `
      # Build project
      build <mode:dev|prod> [files:file...]
        -t,--tag:${tags}=latest   # Release tag, e.g. #dev
        # --old:int               a disabled option
        --also:${tags}...
        -p,--port:int=3000        # Port
        --color=#fff
        -d,--dry-run              # Dry run`,
      (a) => {
        typed<
          Equal<
            typeof a,
            {
              mode: 'dev' | 'prod'
              files?: string[]
              tag: string
              also?: string[]
              port: number
              color: string
              dryRun: boolean
            }
          >
        >()
      },
    )
    expect(build).toMatchObject({ name: 'build', description: 'Build project', positional: ['mode', 'files'] })
    expect(Object.keys(build.args)).toEqual(['mode', 'files', 'tag', 'also', 'port', 'color', 'dryRun'])
    expect(build.args['tag']).toMatchObject({ default: 'latest', short: 't', help: 'Release tag, e.g. #dev' })
    expect(build.args['color']?.default).toBe('#fff')
    expect(build.args['dryRun']?.help).toBe('Dry run')

    const root = { name: 'lickle', commands: [build] }
    for (const words of [
      ['build', '--tag', ''],
      ['build', '--also', ''],
    ]) {
      expect((await resolve(root, words)).items.map((i) => i.value)).toEqual(['latest', 'dev'])
    }
  })

  test('cmd() groups commands that share options through a string', async () => {
    const common = `
      --output:json|text=text  # Output format
      -v,--verbose`
    let seen: unknown
    const check = cmd(
      `check <feature:backend|frontend...>
        ${common}`,
      (a) => {
        typed<Equal<typeof a, { feature: ('backend' | 'frontend')[]; output: 'json' | 'text'; verbose: boolean }>>()
        seen = a
      },
    )
    const mycli = cmd('mycli', 'Workspace cli tool', [check, cmd('nested', 'More', [cmd(`lint ${common}`, () => {})])])
    expect(mycli).toMatchObject({ name: 'mycli', description: 'Workspace cli tool' })
    expect(
      await execute({ name: 'lickle', commands: [mycli] }, ['mycli', 'check', 'backend', '--output', 'json']),
    ).toBe(0)
    expect(seen).toEqual({ feature: ['backend'], output: 'json', verbose: false })
    expect(await execute({ name: 'lickle', commands: [mycli] }, ['mycli', 'nested', 'lint', '-v'])).toBe(0)
    const { items } = await resolve({ name: 'lickle', commands: [mycli] }, ['mycli', ''])
    expect(items.map((i) => i.value)).toEqual(['check', 'nested'])

    expect(() => cmd('g --output=x', 'G', [check])).toThrow('the name must be a single word')
    // @ts-expect-error missing description, also rejected at runtime
    expect(() => cmd('g', [check])).toThrow('expected a handler or shell string')
    expect(() => cmd('g', 'G', [check, check])).toThrow('duplicate subcommand "check"')
  })

  test('comments on the command line describe its only argument, or the command', () => {
    const projects = cmd.complete(['a', 'b'])
    const one = cmd(`goto [project:${projects}] # Project`, (a) => typed<Equal<typeof a, { project?: string }>>())
    expect(one.args['project']).toMatchObject({ type: 'text', complete: ['a', 'b'], help: 'Project' })
    typed<Equal<CLI.SpecArgs<'x <a:strng>'>, { a: never }>>()
    expect(cmd('status # Show status', () => {}).description).toBe('Show status')
  })

  test.each([
    ['', 'must start with a command name'],
    ['<env>', 'must start with a command name'],
    ['x env', 'expected <arg>'],
    ['x -v', 'expected <arg>'],
    ['x <a:strng>', 'unknown type "strng"'],
    ['x <a:toString>', 'unknown type "toString"'],
    ['x <a:b|>', 'enum choices cannot be empty'],
    ['x <a=1>', 'cannot have a default'],
    ['x [a...=1]', 'cannot have a default'],
    ['x --p:int=1.5', 'not a valid integer'],
    ['x --m:a|b=c', 'not one of the choices'],
    ['x [a] <b>', 'cannot follow an optional'],
    ['x <a...> [b]', 'must be the last positional'],
    ['x <a> --a', 'duplicate argument "a"'],
    ['x -a,--aa -a,--ab', 'duplicate short option "-a"'],
    ['x -h,--host', '-h is reserved'],
    ['x <a> <b> # which', 'is ambiguous'],
    ['# only a comment', 'must start with a command name'],
    ['x --help', '--help is reserved'],
  ])('rejects %p', (spec, message) => {
    expect(() => parseSpec(spec)).toThrow(message)
  })
})
