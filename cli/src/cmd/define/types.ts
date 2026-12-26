import type { CompletionOptions, Shell } from '../completion/index.ts'

type SpecSpaces<S extends string> = S extends `${infer A}\t${infer B}` ? SpecSpaces<`${A} ${B}`> : S

type SpecUncomment<S extends string> = S extends `#${string}` ? '' : S extends `${infer A} #${string}` ? A : S

type SpecWords<S extends string, Acc extends string[] = []> = S extends `${infer H} ${infer T}`
  ? SpecWords<T, H extends '' ? Acc : [...Acc, H]>
  : S extends ''
    ? Acc
    : [...Acc, S]

type SpecLine<S extends string, Acc extends string[]> = SpecWords<SpecUncomment<SpecSpaces<S>>, Acc>

type SpecTokens<S extends string, Acc extends string[] = []> = S extends `${infer L}\n${infer R}`
  ? SpecTokens<R, SpecLine<L, Acc>>
  : SpecLine<S, Acc>

type SpecCamel<S extends string> = S extends `${infer A}-${infer B}` ? `${A}${Capitalize<SpecCamel<B>>}` : S

type SpecChoices<T> = T extends `${infer A}|${infer B}` ? A | SpecChoices<B> : T

type SpecValue<T> = T extends `${string}|${string}`
  ? SpecChoices<T>
  : T extends 'int' | 'num'
    ? number
    : T extends 'text' | 'file' | 'dir' | `${CLI.Completer}`
      ? string
      : never

type SpecEntry<K extends string, V, Present> = Present extends true
  ? { [P in SpecCamel<K>]: V }
  : { [P in SpecCamel<K>]?: V }

type SpecTyped<S extends string, Present, Many extends boolean = false> = S extends `${infer K}:${infer T}`
  ? SpecEntry<K, Many extends true ? SpecValue<T>[] : SpecValue<T>, Present>
  : SpecEntry<S, Many extends true ? string[] : string, Present>

// The default is split off first so it may itself contain ":" or "...".
type SpecBody<S extends string, Required> = S extends `${infer B}=${string}`
  ? SpecTyped<B, true>
  : S extends `${infer B}...`
    ? SpecTyped<B, Required, true>
    : SpecTyped<S, Required>

type SpecOption<S extends string> = S extends `${string}${':' | '=' | '...'}${string}`
  ? SpecBody<S, false>
  : SpecEntry<S, boolean, true>

type SpecToken<S> = S extends `<${infer B}>`
  ? SpecBody<B, true>
  : S extends `[${infer B}]`
    ? SpecBody<B, false>
    : S extends `--${infer B}`
      ? SpecOption<B>
      : S extends `-${string},--${infer B}`
        ? SpecOption<B>
        : {}

type SpecMerge<T, Acc = {}> = T extends [infer H, ...infer R]
  ? SpecMerge<R, Acc & SpecToken<H>>
  : { [K in keyof Acc]: Acc[K] }

export declare namespace CLI {
  interface CompleteItem {
    value: string
    description?: string
  }

  type CompleteValue = string | CompleteItem
  type CompleteSource = 'file' | 'dir'

  interface CompleteContext {
    cmd: Any
    arg: Arg
    word: string
    words: readonly string[]
  }

  type CompleteFn = (ctx: CompleteContext) => readonly CompleteValue[] | Promise<readonly CompleteValue[]>
  type Complete = CompleteSource | readonly string[] | CompleteFn

  /** A completion source that can be interpolated into a usage string as a type. */
  type Completer = string & { __custom__: true }

  interface ArgBase {
    help?: string
    short?: string
    long?: string
    required?: boolean
    complete?: Complete
  }

  interface ArgText extends ArgBase {
    type: 'text'
    default?: string
  }

  interface ArgFlag extends ArgBase {
    type: 'flag'
    default?: boolean
  }

  interface ArgNumber extends ArgBase {
    type: 'number'
    default?: number
  }

  interface ArgInteger extends ArgBase {
    type: 'integer'
    default?: number
  }

  interface ArgEnum extends ArgBase {
    type: 'enum'
    values: string[]
    default?: string
  }

  type ArgScalar = ArgText | ArgFlag | ArgNumber | ArgInteger | ArgEnum

  interface ArgArray extends ArgBase {
    type: 'array'
    item: ArgScalar
    default?: (string | number | boolean)[]
  }

  type Arg = ArgScalar | ArgArray
  type Args = Record<string, Arg>
  type ParsedArgValue = string | number | boolean | (string | number | boolean)[]
  type ParsedArgs = Record<string, ParsedArgValue>

  /** A handler, or a shell command with `{{arg}}` placeholders. */
  export type Exec<A = any> = string | ((args: A) => unknown | Promise<unknown>)

  export interface Cmd {
    name: string
    description?: string
    args: Args
    positional: string[]
    exec: Exec
  }

  export interface ParentCmd {
    name: string
    description?: string
    args?: undefined
    commands: Any[]
  }

  type Any = Cmd | ParentCmd

  /** Handler argument types inferred from a usage string. */
  export type SpecArgs<S extends string> = string extends S
    ? Record<string, any>
    : SpecTokens<S> extends [string, ...infer R]
      ? SpecMerge<R>
      : {}

  export interface DefineCommand {
    /**
     * Group subcommands, which may themselves be groups.
     *
     * @example
     * export const mycli = cmd('mycli', 'Workspace cli tool', [test, lint])
     */
    (name: string, description: string, commands: readonly Any[]): ParentCmd
    /**
     * Define a command from a usage string.
     *
     * - `<x>` required, `[x]` optional positional
     * - `--x` flag, `-x,--xx` with a short name
     * - `:text`, `:int`, `:num`, `:file`, `:dir`, `:a|b` or `:${completer}` value type
     * - `...` repeatable, `=value` default
     * - `# text` above the command describes it, and at the end of a line describes that line's argument
     *
     * Dashed names are camel-cased: `--dry-run` is `args.dryRun`, or `{{dryRun}}` in a shell string.
     * Options can be shared between commands by interpolating a `const` string.
     *
     * @example
     * const tags = cmd.complete(() => ['latest', 'dev'])
     * cmd(`
     *   # Build project
     *   build <mode:dev|prod>
     *     -t,--tag:${tags}=latest  # Release tag`,
     *   (a) => build(a.mode, a.tag))
     */
    <const S extends string>(spec: S, exec: Exec<SpecArgs<S>>): Cmd
    /** Create a completion source to interpolate as an argument's type. */
    complete: (spec: CompleteFn | readonly string[]) => Completer
  }

  export interface Define extends DefineCommand {
    /**
     * Print a shell completion script. See `completionsCmd` for a ready-made command.
     *
     * @example
     * const app: CLI.Any = cmd('app', 'My app', [
     *   cmd('completions <shell:fish|zsh|bash>', (a) => cmd.completions(app, a.shell)),
     * ])
     */
    completions: (root: Any, shell: Shell, options?: CompletionOptions) => void
  }
}
