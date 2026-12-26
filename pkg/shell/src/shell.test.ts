import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  all,
  type Context,
  ExitError,
  type Output,
  retry,
  run,
  seq,
  type Task,
  task,
  text,
  warnUnused,
} from './index.ts'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const typed = <T extends true>(..._: T[]) => {}

let dir: string
beforeAll(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'lickle-shell-')))
})
afterAll(() => fs.rm(dir, { recursive: true, force: true }))

const sh = (script: string) => run('sh', '-c', script)
const read = (name: string) => Bun.file(path.join(dir, name)).text()
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const gone = async (pid: number) => {
  for (let i = 0; i < 50 && alive(pid); i++) await Bun.sleep(10)
  return !alive(pid)
}

/** Run with captured output, by default without a terminal. */
const capture = async (item: Task<any>, overrides: Partial<Context> = {}) => {
  const out: Record<string, string> = { stdout: '', stderr: '' }
  const output: Output = (chunk, stream) => (out[stream] += Buffer.from(chunk).toString())
  const error = await item.with({ tty: false, cwd: dir, ...overrides, output }).then(
    () => undefined,
    (e) => e,
  )
  return { stdout: out['stdout']!, stderr: out['stderr']!, error }
}

describe('tasks', () => {
  test('do nothing until awaited, and run again each time', async () => {
    let runs = 0
    const item = task(async () => ++runs)
    await Bun.sleep(1)
    expect(runs).toBe(0)
    expect([await item, await item]).toEqual([1, 2])
  })

  test('seq runs in order, stops at a failure and returns typed results', async () => {
    const { stdout, error } = await capture(seq(sh('sleep .05; echo 1'), sh('echo 2; exit 3'), sh('echo 3')))
    expect(stdout).toBe('1\n2\n')
    expect(error).toBeInstanceOf(ExitError)
    expect(error).toMatchObject({ code: 3, args: ['sh', '-c', 'echo 2; exit 3'] })

    const results = await seq(
      text(run('echo', 'a')),
      task(async () => 2),
    )
    typed<Equal<typeof results, [string, number]>>()
    expect(results).toEqual(['a', 2])
  })

  test('all stops everything, including descendants, when one fails', async () => {
    const started = performance.now()
    const { stdout, error } = await capture(
      all(sh('sleep 5 & echo $! > child; wait'), seq(sh('sleep .1; exit 4'), sh('echo never'))),
    )
    expect(error).toMatchObject({ code: 4 })
    expect(stdout).toBe('')
    expect(performance.now() - started).toBeLessThan(2000)
    expect(await gone(Number(await read('child')))).toBe(true)
  })

  test('all keeps lines whole', async () => {
    const slow = (c: string) => sh(`printf ${c}; sleep .03; printf ${c}; sleep .03; echo ${c}; printf end`)
    const { stdout } = await capture(all(slow('a'), slow('b')))
    expect(stdout.replace(/end/g, '').trim().split('\n').sort()).toEqual(['aaa', 'bbb'])
  })

  test('retry repeats until success or the limit', async () => {
    const { stdout, error } = await capture(retry(3, sh('echo x | tee -a tries; test $(wc -l < tries) -ge 2')))
    expect(stdout).toBe('x\nx\n')
    expect(error).toBeUndefined()
    expect((await capture(retry(2, sh('exit 1')))).error).toMatchObject({ code: 1 })
  })

  test('text captures stdout only', async () => {
    let captured = ''
    const { stdout, stderr } = await capture(
      task(async (context) => {
        captured = await text(sh('echo out; echo err >&2; echo')).start(context)
      }),
    )
    expect(captured).toBe('out')
    expect({ stdout, stderr }).toEqual({ stdout: '', stderr: 'err\n' })
  })

  test('with merges env, resolves cwd and adds signals', async () => {
    await fs.mkdir(path.join(dir, 'sub'), { recursive: true })
    const inner = sh('echo $A$B; pwd').with({ cwd: 'sub', env: { B: '2' } })
    const { stdout } = await capture(seq(inner), { env: { A: '1', B: '1' } })
    expect(stdout).toBe(`12\n${dir}/sub\n`)

    const timed = sh('sleep 5').with({ signal: AbortSignal.timeout(50) })
    expect((await capture(timed)).error).toMatchObject({ name: 'TimeoutError' })
    const outer = seq(sh('sleep 5').with({ signal: new AbortController().signal }))
    expect((await capture(outer, { signal: AbortSignal.timeout(50) })).error).toMatchObject({ name: 'TimeoutError' })
  })

  test('reports a missing command, with or without a terminal', async () => {
    for (const tty of [false, true])
      expect((await capture(run('no-such-command'), { tty })).error.message).toBe('Command not found: no-such-command')
  })

  test('spawn runs in the background until killed or disposed', async () => {
    const serve = (name: string) => sh(`echo $$ > ${name}; sleep 5`).with({ cwd: dir }).spawn()
    const first = serve('one')
    {
      await using _second = serve('two')
      await Bun.sleep(100)
    }
    expect(alive(Number(await read('one')))).toBe(true)
    expect(await gone(Number(await read('two')))).toBe(true)
    await first.kill(new Error('stop'))
    expect(await gone(Number(await read('one')))).toBe(true)
    expect(first.done).rejects.toThrow('stop')
  })
})

describe('terminal output', () => {
  test('commands get a terminal when output is handled, and never wait for input', async () => {
    const { stdout } = await capture(all(sh('test -t 1 && echo tty; cat; printf "\\033[31mred\\033[0m"')), {
      tty: true,
    })
    expect(stdout).toBe('tty\r\n\x1b[31mred\x1b[0m')
  })

  test('no output is lost, even in parallel', async () => {
    const parts = Array.from({ length: 6 }, () => text(run('seq', '1', '50000')))
    const viaPipes = await all(...parts)
    expect(new Set(viaPipes.map((part) => part.length))).toEqual(new Set([288893]))

    const { stdout } = await capture(all(...Array.from({ length: 6 }, () => run('seq', '1', '20000'))), { tty: true })
    const lines = stdout.replace(/\r/g, '').trimEnd().split('\n')
    expect(lines).toHaveLength(120000)
    expect(new Set(lines).size).toBe(20000)
  })
})

/** Run a script file, optionally inside a terminal that we can type into. */
const script = async (
  code: string,
  type?: (write: (keys: string) => void, seen: () => string, terminal: Bun.Terminal) => Promise<void>,
) => {
  const file = path.join(dir, `script-${Bun.randomUUIDv7()}.ts`)
  await Bun.write(
    file,
    `import * as shell from ${JSON.stringify(path.join(import.meta.dir, 'index.ts'))}\nconst { all, run, seq, text } = shell\nconst sh = (s: string) => run('sh', '-c', s)\n${code}`,
  )
  if (!type) {
    const proc = Bun.spawn([process.execPath, file], { cwd: dir, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { out, err, code: await proc.exited, signal: proc.signalCode }
  }
  let out = ''
  // Through `sh`, which makes it the controlling terminal, so that Ctrl-C is turned into a signal.
  const terminal = new Bun.Terminal({ cols: 91, rows: 31, data: (_, chunk) => (out += Buffer.from(chunk).toString()) })
  const proc = Bun.spawn(['/bin/sh', '-c', 'exec "$@"', 'sh', process.execPath, file], {
    cwd: dir,
    terminal,
    detached: true,
  })
  await type(
    (keys) => terminal.write(keys),
    () => out,
    terminal,
  )
  const code2 = await proc.exited
  await Bun.sleep(20)
  terminal.close()
  return { out: out.replace(/\r/g, ''), err: '', code: code2, signal: proc.signalCode }
}
const until = async (check: () => boolean) => {
  for (let i = 0; i < 300 && !check(); i++) await Bun.sleep(10)
  expect(check()).toBe(true)
}

describe('scripts', () => {
  test.concurrent('a lone command uses the real terminal and can prompt', async () => {
    const { out, code } = await script(
      `await sh('stty size; printf "name? "; read n; echo "hi $n"')`,
      async (write, seen) => {
        await until(() => seen().includes('name? '))
        write('bob\r')
      },
    )
    expect(code).toBe(0)
    expect(out).toContain('31 91')
    expect(out).toContain('hi bob')
  })

  test.concurrent('parallel commands get a terminal of the same size, but text does not', async () => {
    const { out } = await script(
      `await all(sh('stty size <&1; test -t 1 && echo tty'))\nconsole.log(await text(sh('test -t 1 || echo plain')))`,
      async () => {},
    )
    expect(out).toBe('31 91\ntty\nplain\n')
  })

  test.concurrent('parallel commands follow the size of the real terminal', async () => {
    const { out } = await script(
      `await all(sh('trap "stty size <&1; exit 0" WINCH; echo ready; sleep 3 & wait'))`,
      async (_, seen, terminal) => {
        await until(() => seen().includes('ready'))
        terminal.resize(70, 20)
      },
    )
    expect(out).toContain('20 70')
  })

  test.concurrent('Ctrl-C stops parallel commands gracefully and ends the script', async () => {
    const { out, signal } = await script(
      `await all(sh('trap "echo cleaned; exit 0" INT; echo ready; sleep 5 & wait'), sh('sleep 5')).catch(() => {})\nconsole.log('CARRIED ON')`,
      async (write, seen) => {
        await until(() => seen().includes('ready'))
        write('\x03')
      },
    )
    expect(out).toContain('cleaned')
    expect(out).not.toContain('CARRIED ON')
    expect(signal).toBe('SIGINT')
  })

  test.concurrent('Ctrl-C ends the script with a lone command, unless the command handles it', async () => {
    const interrupt = async (write: (keys: string) => void, seen: () => string) => {
      await until(() => seen().includes('ready'))
      write('\x03')
    }
    const [plain, handled] = await Promise.all([
      script(`await sh('echo ready; exec sleep 5').catch(() => {})\nconsole.log('CARRIED ON')`, interrupt),
      script(
        `await sh('trap "echo handled; exit 0" INT; echo ready; sleep 5 & wait')\nconsole.log('CARRIED ON')`,
        interrupt,
      ),
    ])
    expect(plain.signal).toBe('SIGINT')
    expect(plain.out).not.toContain('CARRIED ON')
    expect(handled.out).toContain('handled\nCARRIED ON')
    expect(handled.code).toBe(0)
  })

  test.concurrent('process.exit does not leave background commands running', async () => {
    const { out } = await script(`sh('echo $$; sleep 5').spawn()\nawait Bun.sleep(150)\nprocess.exit(0)`)
    expect(await gone(Number(out))).toBe(true)
  })

  test.concurrent('a timeout stops a lone command and its descendants', async () => {
    const { out } = await script(
      `await sh('sleep 5 & echo $!; wait').with({ signal: AbortSignal.timeout(150) }).catch((e) => console.log(e.name))`,
    )
    const [pid, name] = out.trim().split('\n')
    expect(name).toBe('TimeoutError')
    expect(await gone(Number(pid))).toBe(true)
  })

  test.concurrent('warns once per task that never ran, unless the script failed or it is turned off', async () => {
    const code = `run('echo', 'used'); all(run('echo', 'a'), run('echo', 'b')); await seq(run('echo', 'ran'))`
    const [warned, failed, off] = await Promise.all([
      script(code),
      script(`${code}\nprocess.exit(1)`),
      script(`shell.warnUnused(false)\n${code}`),
    ])
    expect(warned.out).toBe('ran\n')
    expect(warned.err.match(/never ran: (.*) \(/g)).toEqual(['never ran: echo used (', 'never ran: all ('])
    expect(warned.err).toMatch(/at .*script-.*\.ts:4/)
    expect(failed.err).toBe('')
    expect(off.err).toBe('')
  })
})

warnUnused(false)
