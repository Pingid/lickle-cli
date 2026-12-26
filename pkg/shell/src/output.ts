export type Stream = 'stdout' | 'stderr'
export type Output = (chunk: Uint8Array, stream: Stream) => void

export const toProcess: Output = (chunk, stream) => void process[stream].write(chunk)

/** Pass on whole lines, so that commands running at the same time do not break up each other's lines. */
export const linesTo = (target: Output = toProcess): { output: Output; flush: () => void } => {
  const pending: Record<Stream, Uint8Array[]> = { stdout: [], stderr: [] }

  const flush = (stream: Stream): void => {
    if (pending[stream].length > 0) target(Buffer.concat(pending[stream]), stream)
    pending[stream] = []
  }

  return {
    output: (chunk, stream) => {
      const end = chunk.lastIndexOf(10) + 1
      if (end > 0) {
        pending[stream].push(chunk.slice(0, end))
        flush(stream)
      }
      if (end < chunk.length) pending[stream].push(chunk.slice(end))
    },
    flush: () => {
      flush('stdout')
      flush('stderr')
    },
  }
}
