/// <reference types="bun" />

// Loaded by path from .lickle files, where this package may not be installed. It refers to itself by name because
// relative paths are not allowed inside `declare module`.
declare module '@lickle/cli' {
  export * from '@lickle/cli/types'
}

declare module '@lickle/cli/util' {
  export * from '@lickle/cli/util/types'
}

declare const cmd: import('@lickle/cli/types').CLI.Define
