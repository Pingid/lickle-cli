import type { Shell } from '../cmd/index.ts'

const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`
const fishQuote = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

const notice =
  'has commands that are not enabled. Review them, then run "lickle allow" (or "lickle deny" to hide this).'

/*
 * All three hooks do the same, using only shell builtins since they run on every prompt: walk up to the project
 * root, the nearest directory with a .git, and put the launchers of every allowed .lickle on the way in PATH. The
 * closest comes first. Without a root only the closest is used. `findProjects` must follow the same rules.
 * They go last in PATH so that a project can never replace an existing command, and only entries in our own
 * state directory are ever removed so that changes made by other tools survive.
 *
 * With `--trust-all`, `sync` is the command that writes launchers. It runs when a project is first seen and when
 * files are added to or removed from its .lickle, except in projects that were denied.
 *
 * `globals` holds launchers in use everywhere. They come after those of any project.
 *
 * `cd` leaves a directory in the file at LICKLE_CD, which is ours alone as it is named after our process id. It is
 * picked up before the next prompt, ahead of other prompt hooks so that they see the new directory.
 */

type Sync = readonly string[] | undefined

export interface HookOptions {
  /** Command that writes a project's launchers, for `--trust-all`. */
  sync?: Sync
  /** Directory with the launchers of global commands. */
  globals?: string | undefined
}

const zshSync = (sync: Sync): string =>
  sync
    ? `
      if [[ ! -e $entry/denied ]]; then
        entry=$_lickle_state/.trust-all$dir/.lickle
        if [[ -d $entry/bin && ! $entry/bin -nt $dir/.lickle ]] ||
          { [[ ! -d $entry/bin ]] && (( ! $_lickle_seen[(Ie)$dir] )) }; then
          ${sync.map(quote).join(' ')} $dir </dev/null
          _lickle_active=()
        fi
      fi`
    : ''

const zsh = (state: string, { sync, globals }: HookOptions): string => `typeset -g _lickle_state=${quote(state)}
typeset -ga _lickle_active=() _lickle_seen=() _lickle_globals=(${globals ? quote(globals) : ''})
path=("\${(@)path:#$_lickle_state/*}")
export LICKLE_CD=$_lickle_state/.cd/$$
[[ -e $LICKLE_CD ]] && command rm -f -- "$LICKLE_CD"

_lickle_cd() {
  [[ -e $LICKLE_CD ]] || return 0
  local target="$(<$LICKLE_CD)"
  command rm -f -- "$LICKLE_CD"
  builtin cd -- "$target"
}

_lickle_hook() {
  emulate -L zsh
  local dir=\${PWD:A} root=\${PWD:A} entry file
  local -a seen active files
  while [[ -n $root && ! -e $root/.git ]]; do root=\${root%/*}; done

  while [[ -n $dir ]]; do
    if [[ -d $dir/.lickle ]]; then
      entry=$_lickle_state$dir/.lickle
      seen+=($dir)${zshSync(sync)}
      if [[ -d $entry/bin ]]; then
        active+=($entry)
      elif [[ ! -e $entry/denied ]] && (( ! $_lickle_seen[(Ie)$dir] )); then
        files=($dir/.lickle/*.ts(N))
        (( $#files )) && print -ru2 -- "lickle: $dir "${quote(notice)}
      fi
      [[ -z $root ]] && break
    fi
    [[ $dir == $root ]] && break
    dir=\${dir%/*}
  done
  _lickle_seen=($seen)
  active+=($_lickle_globals)

  [[ "$active" == "$_lickle_active" ]] && return 0
  _lickle_active=($active)
  path=("\${(@)path:#$_lickle_state/*}" $^active/bin)
  if (( $+functions[compdef] )); then
    for file in $^active/zsh/*(N); do source $file; done
  fi
  return 0
}

autoload -Uz add-zsh-hook
add-zsh-hook chpwd _lickle_hook
add-zsh-hook precmd _lickle_hook
precmd_functions=(_lickle_cd \${precmd_functions:#_lickle_cd})
`

const bashSync = (sync: Sync): string =>
  sync
    ? `
      if [[ ! -e "$entry/denied" ]]; then
        entry="$_lickle_state/.trust-all$dir/.lickle"
        if [[ -d "$entry/bin" && ! "$entry/bin" -nt "$dir/.lickle" ]] ||
          [[ ! -d "$entry/bin" && ":$_lickle_seen" != *":$dir:"* ]]; then
          ${sync.map(quote).join(' ')} "$dir" </dev/null
          _lickle_active=
        fi
      fi`
    : ''

// Kept to bash 3.2 features, which is what macOS ships.
const bash = (state: string, { sync, globals }: HookOptions): string => `_lickle_state=${quote(state)}
_lickle_active=
_lickle_seen=
_lickle_globals=${globals ? quote(`${globals}:`) : ''}
_lickle_pwd=
_lickle_real=

_lickle_remove() {
  local rest=":$PATH:" item
  while [[ "$rest" == *":$1"* ]]; do
    item="$1\${rest#*":$1"}"
    item="\${item%%:*}"
    rest="\${rest/":$item:"/:}"
  done
  rest="\${rest#:}"
  PATH="\${rest%:}"
}
_lickle_remove "$_lickle_state/"
export LICKLE_CD="$_lickle_state/.cd/$$"
[[ -e "$LICKLE_CD" ]] && command rm -f -- "$LICKLE_CD"

_lickle_hook() {
  local code=$? dir root entry file seen= active=
  if [[ -e "$LICKLE_CD" ]]; then
    dir="$(<"$LICKLE_CD")"
    command rm -f -- "$LICKLE_CD"
    builtin cd -- "$dir"
  fi
  if [[ "$PWD" != "$_lickle_pwd" ]]; then
    _lickle_pwd="$PWD"
    _lickle_real="$(pwd -P)"
  fi
  dir="$_lickle_real"
  root="$_lickle_real"
  while [[ -n "$root" && ! -e "$root/.git" ]]; do root="\${root%/*}"; done

  while [[ -n "$dir" ]]; do
    if [[ -d "$dir/.lickle" ]]; then
      entry="$_lickle_state$dir/.lickle"
      seen="$seen$dir:"${bashSync(sync)}
      if [[ -d "$entry/bin" ]]; then
        active="$active$entry:"
      elif [[ ! -e "$entry/denied" && ":$_lickle_seen" != *":$dir:"* ]]; then
        for file in "$dir"/.lickle/*.ts; do
          [[ -e "$file" ]] && printf '%s\\n' "lickle: $dir "${quote(notice)} >&2
          break
        done
      fi
      [[ -z "$root" ]] && break
    fi
    [[ "$dir" == "$root" ]] && break
    dir="\${dir%/*}"
  done
  _lickle_seen="$seen"
  active="$active$_lickle_globals"

  if [[ "$active" != "$_lickle_active" ]]; then
    _lickle_active="$active"
    _lickle_remove "$_lickle_state/"
    while [[ -n "$active" ]]; do
      entry="\${active%%:*}"
      active="\${active#*:}"
      PATH="$PATH:$entry/bin"
      for file in "$entry"/bash/*; do [[ -f "$file" ]] && source "$file"; done
    done
  fi
  return $code
}

if [[ ";\${PROMPT_COMMAND[*]:-};" != *_lickle_hook* ]]; then
  if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
    PROMPT_COMMAND=(_lickle_hook "\${PROMPT_COMMAND[@]}")
  else
    PROMPT_COMMAND="_lickle_hook\${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
  fi
fi
`

const fishSync = (sync: Sync): string =>
  sync
    ? `
      if not test -e "$entry/denied"
        set entry "$_lickle_state/.trust-all$dir/.lickle"
        if begin; test -d "$entry/bin"; and not test "$entry/bin" -nt "$dir/.lickle"; end
            or begin; not test -d "$entry/bin"; and not contains -- "$dir" $_lickle_seen; end
          ${sync.map(fishQuote).join(' ')} "$dir" </dev/null
          set -g _lickle_active
        end
      end`
    : ''

const fish = (state: string, { sync, globals }: HookOptions): string => `set -g _lickle_state ${fishQuote(state)}
set -g _lickle_active
set -g _lickle_seen
set -g _lickle_globals ${globals ? fishQuote(globals) : ''}

function _lickle_clear
  for item in $PATH
    if test (string sub -l (string length -- "$_lickle_state/") -- "$item") = "$_lickle_state/"
      set -l at (contains -i -- "$item" $PATH); and set -e PATH[$at]
    end
  end
end
_lickle_clear
set -gx LICKLE_CD "$_lickle_state/.cd/$fish_pid"
test -e "$LICKLE_CD"; and command rm -f -- "$LICKLE_CD"

function _lickle_cd --on-event fish_prompt
  test -e "$LICKLE_CD"; or return 0
  set -l target (cat -- "$LICKLE_CD" | string collect)
  command rm -f -- "$LICKLE_CD"
  cd -- "$target"
end

function _lickle_hook --on-variable PWD --on-event fish_prompt
  set -l dir (pwd -P)
  set -l root "$dir"
  while test -n "$root"; and not test -e "$root/.git"
    set root (string replace -r '/[^/]*$' '' -- "$root")
  end

  set -l seen
  set -l active
  while test -n "$dir"
    if test -d "$dir/.lickle"
      set -l entry "$_lickle_state$dir/.lickle"
      set -a seen "$dir"${fishSync(sync)}
      if test -d "$entry/bin"
        set -a active "$entry"
      else if not test -e "$entry/denied"; and not contains -- "$dir" $_lickle_seen
        set -l files "$dir"/.lickle/*.ts
        set -q files[1]; and echo "lickle: $dir "${fishQuote(notice)} >&2
      end
      test -z "$root"; and break
    end
    test "$dir" = "$root"; and break
    set dir (string replace -r '/[^/]*$' '' -- "$dir")
  end
  set -g _lickle_seen $seen
  set -a active $_lickle_globals

  test "$active" = "$_lickle_active"; and return 0
  set -g _lickle_active $active
  _lickle_clear
  for entry in $active
    set -gx PATH $PATH "$entry/bin"
    for file in "$entry"/fish/*
      source "$file"
    end
  end
end
`

/** Shell code that adds and removes a project's commands as the working directory changes. */
export const hookScript = (shell: Shell, state: string, options: HookOptions = {}): string =>
  ({ zsh, bash, fish })[shell](state, options)
