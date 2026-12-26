declare module '@lickle/cli' {
  export * as sh from '@lickle/shell'
  export * from '@lickle/cmd'
}

declare const l: import('@lickle/cmd').CLI.Define
