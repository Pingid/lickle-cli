# @lickle/cli

Define typesafe CLIs from usage strings.

Requires [Bun](https://bun.sh) 1.5 or later.

```sh
npm i @lickle/cli
```

Install completions and [project commands](#project-commands)

```sh
bun add -g @lickle/cli

eval "$(lickle hook zsh)"       # ~/.zshrc
eval "$(lickle hook bash)"      # ~/.bashrc
lickle hook fish | source       # ~/.config/fish/config.fish
```

## Commands

```ts
// greet.ts
import { cmd, run } from '@lickle/cli'

const greet = cmd(
  `
  # Greet someone
  greet <name>
    -t,--times:int=1           # How many times
    --style:plain|shout=plain  # How to say it
`,
  ({ name, times, style }) => {
    const text = `Hello, ${name}!`
    for (let i = 0; i < times; i++) console.log(style === 'shout' ? text.toUpperCase() : text)
  },
)

run(greet)
```

### Subcommands

```ts
const shared = '--env:dev|prod=dev'

run(
  cmd('app', 'Build and deploy', [
    cmd(`build ${shared}`, (a) => console.log('building for', a.env)),
    cmd(`deploy <tag> ${shared}`, (a) => console.log('deploying', a.tag, 'to', a.env)),
  ]),
)
```

### Tab completion

Choices, files and options complete on their own. Use `cmd.complete` for anything else. Suggestions keep the order you
give them in, except in bash before 4.4:

```ts
import { type CLI, cmd, run } from '@lickle/cli'
import { task } from '@lickle/cli/util'

const branches = cmd.complete(async () =>
  (await task.text(task.run('git', 'branch', '--format=%(refname:short)'))).split('\n'),
)

const app: CLI.Any = cmd('app', 'My app', [
  cmd(`checkout <branch:${branches}>`, (a) => task.run('git', 'checkout', a.branch)),
  cmd(`completions <shell:fish|zsh|bash>`, (a) => cmd.completions(app, a.shell)), // or just completionsCmd(() => app)
])

run(app)
```

Then add `eval "$(app completions zsh)"` to your shell config, or the same for `bash`. For fish, use
`app completions fish | source`. `app` needs its `CLI.Any` annotation because it refers to itself.

The handler's arguments are typed from the string: here `times` is a `number` and `style` is `'plain' | 'shout'`.
Comments become the `--help` text: above the command they describe it, and after an argument they describe that
argument. A handler can return a number to set the exit code.

| Syntax                           | Meaning                                          |
| -------------------------------- | ------------------------------------------------ |
| `<name>` `[name]`                | Required and optional positional                 |
| `--force` `-f,--force`           | Flag, with an optional short name                |
| `--port:int`                     | Typed value: `text`, `int`, `num`, `file`, `dir` |
| `--env:dev\|prod`                | One of several choices                           |
| `--port:int=3000` `[name=world]` | Default value                                    |
| `<files:file...>`                | Repeatable, gives an array                       |
| `--dry-run`                      | Camel-cased in the handler: `dryRun`             |

## Project commands

Put a file in `.lickle` and it becomes a command, available whenever you are inside that project.

Create a command and enable it:

```console
$ lickle init hello
Created .lickle/hello.ts. Run it with "lick hello", or enable it in your shell with "lickle allow".
$ lickle allow
Enabled: hello
$ hello Ada
Hello, Ada!
```

The command is named after the file. Export one command to make it the program, or several to make them subcommands:

```ts
// .lickle/db.ts
import { cmd } from '@lickle/cli'
import { task } from '@lickle/cli/util'

export const migrate = cmd('migrate # Apply migrations', () => task.run('bun', 'migrate.ts'))
export const reset = cmd(
  `
  # Start again
  reset
    --force  # Skip the warning
`,
  (a) => console.log(a.force ? 'reset' : 'use --force'),
)
```

```console
$ db reset --force
reset
```

- `@lickle/cli` does not need to be installed in the project.
- `index.ts`, folders and names such as `_shared.ts` are not commands, so use them for helpers.
- Every `.lickle` from the current directory up to the one with `.git` is used, and the closest wins.
- Commands never replace ones already on your `PATH`.

### Global commands

Use `--global` (`-g`) to make your own commands available everywhere, not just inside a project. Give it a file, or a
folder of them, and repeat it for more:

```sh
eval "$(lickle hook zsh -g ~/scripts -g ~/work/deploy.ts)"
```

They need no `lickle allow`, as you chose them yourself, and edits apply straight away. Open a new shell after adding or
removing files. A project's command wins over a global one of the same name.

### Changing directory

A program cannot normally move the shell that runs it. With the hook, `cd` can:

```ts
// ~/scripts/proj.ts
import { cd, cmd } from '@lickle/cli'

export default cmd('proj <name> # Go to a project', (a) => cd(`${process.env.HOME}/code/${a.name}`))
```

The shell moves when it next shows a prompt, so in `proj api && ls` the `ls` still runs in the old directory. It throws
if the command was not run directly from your shell, such as by a script or in CI.

### Without the hook

Use `lick` in CI, scripts, or if you prefer not to change your shell. It needs no approval, as you name the command to run:

```sh
lick                   # list the project's commands
lick db reset --force  # run one
```

For Tab completion, add `eval "$(lickle completions zsh --name lick --invoke lick)"` to your shell config. Arguments are
only completed in projects you have allowed.

### Trust

Commands are only added to your shell once you run `lickle allow`, and again after any file in `.lickle` changes, so review them
first. `lickle deny` disables them.

To skip this for every project, use `lickle hook zsh --trust-all`. Any repository you clone can then add commands to your
shell, which run when you use them or press Tab after their name.

### Shell strings

Use a string in place of a handler to run it with `sh`. Arguments are quoted for you.

```ts
const count = cmd('count <file:file>', 'wc -l < {{file}}')
```

## Utilities

`@lickle/cli/util` holds optional helpers that do not depend on the rest of the package.

### Running programs

```ts
import { task } from '@lickle/cli/util'

await task.run('bun', 'install') // no shell, so nothing to escape
await task.all(task.run('bun', 'test'), task.run('bun', 'lint')) // in parallel, one failure stops the rest
await task.seq(task.run('bun', 'run', 'build'), task.run('ls', 'dist')) // in order, stopping at a failure
await task.retry(3, task.run('curl', '-f', 'https://example.com'))

const branch = await task.text(task.run('git', 'branch', '--show-current'))
```

Tasks start when awaited, so they can be passed around and combined freely:

```ts
const checks = task.all(task.run('bun', 'test'), task.run('bun', 'lint'))
await task.seq(checks, task.run('git', 'push'))
```

Colours are kept, even in parallel. A non-zero exit throws a `task.ExitError` with a `code`.

```ts
// Change the directory, environment, or add a timeout
await task.run('bun', 'test').with({ cwd: 'api', env: { CI: '1' }, signal: AbortSignal.timeout(60_000) })

// Run in the background, stopped when it goes out of scope
await using server = task.run('bun', 'dev').spawn()
```

### Paths and formatting

```ts
import { format, paths } from '@lickle/cli/util'

paths.cache_dir('my-app') // also config_dir, following each platform's conventions
format.timeAgo(Date.now() - 300_000) // 5 minutes ago
```
