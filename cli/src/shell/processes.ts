/** A running command, as far as signals are concerned. */
export interface Live {
  /** Whether it shares the script's terminal, and so receives Ctrl-C without our help. */
  foreground: boolean
  kill(signal: NodeJS.Signals): void
  resize?(cols: number, rows: number): void
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

const live = new Set<Live>()
let interrupted: NodeJS.Signals | undefined

export const isInterrupted = (): boolean => interrupted !== undefined

export const terminalSize = (): { cols: number; rows: number } => ({
  cols: process.stdout.columns || 80,
  rows: process.stdout.rows || 24,
})

const onExit = (): void => {
  for (const item of live) item.kill('SIGTERM')
}

const onResize = (): void => {
  const { cols, rows } = terminalSize()
  for (const item of live) item.resize?.(cols, rows)
}

const onSignal = (signal: NodeJS.Signals): void => {
  const repeated = interrupted !== undefined
  // If the script handles the signal itself, it also decides whether to carry on.
  if (process.listenerCount(signal) === 1) interrupted = signal
  for (const item of live) {
    if (repeated) item.kill('SIGKILL')
    else if (!item.foreground || signal !== 'SIGINT') item.kill(signal)
  }
}

const listen = (): void => {
  for (const signal of SIGNALS) process.on(signal, onSignal)
  process.on('exit', onExit)
  process.stdout.on('resize', onResize)
}

const unlisten = (): void => {
  for (const signal of SIGNALS) process.off(signal, onSignal)
  process.off('exit', onExit)
  process.stdout.off('resize', onResize)
}

export const track = (item: Live): void => {
  if (live.size === 0) listen()
  live.add(item)
}

/** Stop tracking a command. `died` says whether a signal ended it, rather than it choosing to exit. */
export const untrack = (item: Live, died: boolean): void => {
  live.delete(item)
  // Like a shell: a program such as an editor may handle Ctrl-C itself, and then the script carries on.
  if (item.foreground && interrupted === 'SIGINT' && !died) interrupted = undefined
  if (live.size > 0) return
  unlisten()
  // Everything has stopped, so end the script the way the signal would have without us.
  if (interrupted) process.kill(process.pid, interrupted)
}

/** Signal a process and all its descendants, for commands that cannot have a process group of their own. */
export const killTree = (pid: number, signal: NodeJS.Signals): void => {
  const { stdout } = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid='])
  const children = new Map<number, number[]>()
  for (const line of stdout.toString().split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number)
    if (child && parent) children.set(parent, [...(children.get(parent) ?? []), child])
  }

  const pids = [pid]
  for (const current of pids) pids.push(...(children.get(current) ?? []))
  for (const target of pids) tryKill(target, signal)
}

export const tryKill = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone.
  }
}
