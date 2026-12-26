import { linesTo, toProcess } from './output.ts'
import { type Task, task } from './task.ts'

type Results<T extends readonly Task<any>[]> = { -readonly [K in keyof T]: T[K] extends Task<infer R> ? R : never }

/** Run tasks one after another, stopping at the first failure. */
export const seq = <const T extends readonly Task<any>[]>(...tasks: T): Task<Results<T>> =>
  task(
    async (context) => {
      const results: unknown[] = []
      for (const item of tasks) results.push(await item.start(context))
      return results as Results<T>
    },
    { label: 'seq', uses: tasks },
  )

/** Run tasks at the same time. If one fails the others are stopped, and it fails once they have all finished. */
export const all = <const T extends readonly Task<any>[]>(...tasks: T): Task<Results<T>> =>
  task(
    async (context) => {
      const failed = new AbortController()
      const signal = AbortSignal.any([context.signal, failed.signal])

      const start = async (item: Task<any>): Promise<unknown> => {
        const { output, flush } = linesTo(context.output)
        try {
          return await item.start({ ...context, signal, output })
        } catch (error) {
          failed.abort(error)
          throw error
        } finally {
          flush()
        }
      }

      const results = await Promise.allSettled(tasks.map(start))
      signal.throwIfAborted()
      return results.map((result) => (result.status === 'fulfilled' ? result.value : undefined)) as Results<T>
    },
    { label: 'all', uses: tasks },
  )

/** Run a task up to `times` times, until it succeeds. */
export const retry = <T>(times: number, item: Task<T>): Task<T> =>
  task(
    async (context) => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await item.start(context)
        } catch (error) {
          if (attempt >= times || context.signal.aborted) throw error
        }
      }
    },
    { label: 'retry', uses: [item] },
  )

/** Capture what a task writes to stdout, without trailing newlines, like `$(...)`. Never coloured. */
export const text = (item: Task<any>): Task<string> =>
  task(
    async (context) => {
      const chunks: Uint8Array[] = []
      const rest = context.output ?? toProcess
      await item.start({
        ...context,
        tty: false,
        output: (chunk, stream) => (stream === 'stdout' ? void chunks.push(chunk) : rest(chunk, stream)),
      })
      return Buffer.concat(chunks).toString().replace(/\n+$/, '')
    },
    { label: 'text', uses: [item] },
  )
