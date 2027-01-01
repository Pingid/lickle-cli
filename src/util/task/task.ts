import path from 'node:path'
import { linesTo } from './output.ts'
import type { Output } from './output.ts'

/** What a task runs with. Combinators pass a changed copy to the tasks they contain. */
export interface Context {
  signal: AbortSignal
  cwd: string
  env: Record<string, string | undefined>
  /** Whether commands should believe they are writing to a terminal, which is what keeps their colours. */
  tty: boolean
  /** Receives output. When unset, commands use the script's own terminal directly and can be interactive. */
  output?: Output
}

/** A task that has been started in the background. */
export interface Running<T> extends AsyncDisposable {
  readonly done: Promise<T>
  /** Stop the task and wait for it to finish. */
  kill(reason?: unknown): Promise<void>
}

/** A description of work, which does nothing until it is awaited or started. Each await runs it again. */
export interface Task<T = void> extends PromiseLike<T> {
  /** Run within a context, which is how combinators run the tasks they contain. */
  start(context: Context): Promise<T>
  /** Change part of the context. `cwd` is resolved, `env` is merged and `signal` is combined. */
  with(overrides: Partial<Context>): Task<T>
  /** Start now, in the background. */
  spawn(): Running<T>
  catch<R = never>(onRejected?: ((reason: any) => R | PromiseLike<R>) | null): Promise<T | R>
  finally(onFinally?: (() => void) | null): Promise<T>
}

export interface TaskOptions {
  /** Shown in the warning for tasks that never ran. */
  label?: string
  /** Tasks that this one runs, so that they are not reported separately. */
  uses?: readonly Task<any>[]
}

const unused = new Map<Task<any>, { label: string; stack: string }>()
let warn = true

/** Turn off the warning printed at exit for tasks that never ran, usually because of a missing `await`. */
export const warnUnused = (enabled: boolean): void => {
  warn = enabled
}

const report = (code: number): void => {
  // After a failure, tasks that never got to run are expected.
  if (!warn || code !== 0) return
  for (const { label, stack } of unused.values()) {
    /** @ts-ignore */
    const at = stack.split('\n').find((line) => line.trim().startsWith('at ') && !line.includes(import.meta?.dir))
    console.error(`warning: task never ran: ${label} (missing await?)${at ? `\n  ${at.trim()}` : ''}`)
  }
}

const rootContext = (): Context => ({
  signal: new AbortController().signal,
  cwd: process.cwd(),
  env: process.env,
  tty: Boolean(process.stdout.isTTY),
})

const override = (context: Context, overrides: Partial<Context>): Context => ({
  ...context,
  ...overrides,
  cwd: path.resolve(context.cwd, overrides.cwd ?? '.'),
  env: { ...context.env, ...overrides.env },
  signal: overrides.signal ? AbortSignal.any([context.signal, overrides.signal]) : context.signal,
})

/** Make a task from a function. Pass the context on to any tasks it starts. */
export const task = <T>(run: (context: Context) => Promise<T>, options: TaskOptions = {}): Task<T> => {
  const { label = 'task', uses = [] } = options

  const start = async (context: Context): Promise<T> => {
    unused.delete(self)
    context.signal.throwIfAborted()
    return run(context)
  }

  const self: Task<T> = {
    start,
    with: (overrides) => task((context) => run(override(context, overrides)), { label, uses: [self] }),
    spawn: () => {
      const controller = new AbortController()
      const context = { ...rootContext(), signal: controller.signal }
      const { output, flush } = linesTo(context.output)
      const done = start({ ...context, output }).finally(flush)
      const kill = async (reason?: unknown) => {
        controller.abort(reason)
        await done.catch(() => {})
      }
      return { done, kill, [Symbol.asyncDispose]: () => kill() }
    },
    then: (onFulfilled, onRejected) => start(rootContext()).then(onFulfilled, onRejected),
    catch: (onRejected) => start(rootContext()).catch(onRejected),
    finally: (onFinally) => start(rootContext()).finally(onFinally),
  }

  for (const child of uses) unused.delete(child)
  if (unused.size === 0 && !process.listeners('exit').includes(report)) process.on('exit', report)
  unused.set(self, { label, stack: new Error().stack ?? '' })
  return self
}
