import type { Output, Stream } from './output.ts'
import { isInterrupted, killTree, type Live, terminalSize, track, tryKill, untrack } from './processes.ts'
import { type Context, type Task, task } from './task.ts'

/** How long a command has to stop after SIGTERM before it is sent SIGKILL. */
const KILL_AFTER = 5000

/** A command that exited with a non-zero code. */
export class ExitError extends Error {
  override name = 'ExitError'
  readonly code: number
  readonly args: readonly string[]

  constructor(code: number, args: readonly string[]) {
    super(`Exit ${code}: ${args.join(' ')}`)
    this.code = code
    this.args = args
  }
}

interface Spawned {
  proc: Bun.Subprocess
  live: Live
  /** Resolves once all output has been passed on. */
  drained: () => Promise<void>
}

/** Whether Ctrl-C ended a command. Shells report it as exit code 130. */
const wasInterrupted = (proc: Bun.Subprocess): boolean => proc.signalCode === 'SIGINT' || proc.exitCode === 130

/** Use the script's own terminal. The command stays in our process group so that it can read from it. */
const foreground = (args: string[], { cwd, env }: Context): Spawned => {
  const proc = Bun.spawn(args, { cwd, env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' })
  const live = { foreground: true, kill: (signal: NodeJS.Signals) => killTree(proc.pid, signal) }
  const drained = async () => {
    // Ctrl-C is sent to the command and to us, and the command may be gone before we hear of it. Without waiting for
    // our signal, the script would carry on as if nothing had happened.
    await Bun.sleep(1)
    for (let i = 0; i < 50 && wasInterrupted(proc) && !isInterrupted(); i++) await Bun.sleep(2)
  }
  return { proc, live, drained }
}

const piped = (args: string[], { cwd, env }: Context, output: Output): Spawned => {
  const proc = Bun.spawn(args, { cwd, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', detached: true })
  const pump = async (stream: Stream) => {
    for await (const chunk of proc[stream]) output(chunk, stream)
  }
  const pumps = Promise.all([pump('stdout'), pump('stderr')])
  const live = { foreground: false, kill: (signal: NodeJS.Signals) => tryKill(-proc.pid, signal) }
  return { proc, live, drained: async () => void (await pumps) }
}

/**
 * Shell code that makes a new terminal the controlling one, without which Ctrl-C and resizing are not signalled.
 * Opening it does that. Some shells do so when they start, such as bash, but not dash, which is `sh` on Debian and Ubuntu.
 */
export const CONTROL_TERMINAL = '{ true <"$(tty)"; } 2>/dev/null'

/** Give the command a terminal of its own, so that it keeps its colours while we handle its output. */
const terminal = (args: string[], { cwd, env }: Context, output: Output): Spawned => {
  let received = 0
  const pty = new Bun.Terminal({
    ...terminalSize(),
    data: (_, chunk) => {
      received++
      // The buffer belongs to the terminal, and output may be held back until a line is complete.
      output(chunk.slice(), 'stdout')
    },
  })
  // Nobody can type into this terminal, and Bun ignores `stdin` here, so a command reading it would hang.
  const proc = Bun.spawn(['/bin/sh', '-c', `${CONTROL_TERMINAL}; exec "$@" </dev/null`, 'sh', ...args], {
    cwd,
    env,
    terminal: pty,
    detached: true,
  })

  const live = {
    foreground: false,
    kill: (signal: NodeJS.Signals) => tryKill(-proc.pid, signal),
    resize: (cols: number, rows: number) => pty.resize(cols, rows),
  }
  const drained = async () => {
    // There is no end-of-output event, so wait for a quiet moment. Bounded, as a leftover child may still write.
    for (let i = 0, last = -1; i < 20 && last !== received; i++) {
      last = received
      await Bun.sleep(2)
    }
    pty.close()
  }
  return { proc, live, drained }
}

const spawn = (args: string[], context: Context): Spawned => {
  const { output, tty } = context
  if (!output) return foreground(args, context)
  return tty ? terminal(args, context, output) : piped(args, context, output)
}

/** Run a command, without a shell. Fails with an `ExitError` if it exits with a non-zero code. */
export const run = (...args: [command: string, ...args: string[]]): Task =>
  task(
    async (context) => {
      const { signal, cwd, env } = context
      if (isInterrupted()) throw new Error(`Interrupted before running: ${args.join(' ')}`)
      if (!Bun.which(args[0], { cwd, PATH: env['PATH'] ?? '' })) throw new Error(`Command not found: ${args[0]}`)

      const { proc, live, drained } = spawn(args, context)
      let timer: Timer | undefined
      const onAbort = () => {
        live.kill('SIGTERM')
        timer = setTimeout(() => live.kill('SIGKILL'), KILL_AFTER)
      }
      track(live)
      signal.addEventListener('abort', onAbort, { once: true })

      try {
        const code = await proc.exited
        await drained()
        signal.throwIfAborted()
        if (code !== 0) throw new ExitError(code, args)
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        untrack(live, proc.signalCode !== null || proc.exitCode === 130)
      }
    },
    { label: args.join(' ') },
  )
