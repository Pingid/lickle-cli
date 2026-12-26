import type { Shell } from '@lickle/cmd'

const quote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`
const fishQuote = (value: string): string => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

const notice =
  'has commands that are not enabled. Review them, then run "lickle allow" (or "lickle deny" to hide this).'

/*
 * All three hooks do the same, using only shell builtins since they run on every prompt:
 * find the nearest .lickle, then swap its launcher directory in PATH if it has been allowed.
 * It goes last in PATH so that a project can never replace an existing command, and only our own entry is
 * ever removed so that changes made by other tools survive.
 */

const zsh = (state: string): string => `typeset -g _lickle_state=${quote(state)} _lickle_active= _lickle_seen=
path=("\${(@)path:#$_lickle_state/*}")

_lickle_hook() {
  emulate -L zsh
  local dir=\${PWD:A} entry= file
  local -a files
  while [[ -n $dir && ! -d $dir/.lickle ]]; do dir=\${dir%/*}; done

  if [[ -n $dir ]]; then
    entry=$_lickle_state$dir/.lickle
    if [[ ! -d $entry/bin ]]; then
      files=($dir/.lickle/*.ts(N))
      if [[ $dir != $_lickle_seen && ! -e $entry/denied ]] && (( $#files )); then
        print -ru2 -- "lickle: $dir "${quote(notice)}
      fi
      entry=
    fi
  fi
  _lickle_seen=$dir

  [[ $entry == $_lickle_active ]] && return 0
  [[ -n $_lickle_active ]] && path=("\${(@)path:#$_lickle_active/bin}")
  _lickle_active=$entry
  [[ -z $entry ]] && return 0
  path+=($entry/bin)
  if (( $+functions[compdef] )); then
    for file in $entry/zsh/*(N); do source $file; done
  fi
}

autoload -Uz add-zsh-hook
add-zsh-hook chpwd _lickle_hook
add-zsh-hook precmd _lickle_hook
`

// Kept to bash 3.2 features, which is what macOS ships.
const bash = (state: string): string => `_lickle_state=${quote(state)}
_lickle_active=
_lickle_seen=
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

_lickle_hook() {
  local code=$? dir entry= file
  if [[ "$PWD" != "$_lickle_pwd" ]]; then
    _lickle_pwd="$PWD"
    _lickle_real="$(pwd -P)"
  fi
  dir="$_lickle_real"
  while [[ -n "$dir" && ! -d "$dir/.lickle" ]]; do dir="\${dir%/*}"; done

  if [[ -n "$dir" ]]; then
    entry="$_lickle_state$dir/.lickle"
    if [[ ! -d "$entry/bin" ]]; then
      if [[ "$dir" != "$_lickle_seen" && ! -e "$entry/denied" ]]; then
        for file in "$dir"/.lickle/*.ts; do
          [[ -e "$file" ]] && printf '%s\\n' "lickle: $dir "${quote(notice)} >&2
          break
        done
      fi
      entry=
    fi
  fi
  _lickle_seen="$dir"

  if [[ "$entry" != "$_lickle_active" ]]; then
    [[ -n "$_lickle_active" ]] && _lickle_remove "$_lickle_active/bin"
    _lickle_active="$entry"
    if [[ -n "$entry" ]]; then
      PATH="$PATH:$entry/bin"
      for file in "$entry"/bash/*; do [[ -f "$file" ]] && source "$file"; done
    fi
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

const fish = (state: string): string => `set -g _lickle_state ${fishQuote(state)}
set -g _lickle_active ''
set -g _lickle_seen ''
for item in $PATH
  if test (string sub -l (string length -- "$_lickle_state/") -- "$item") = "$_lickle_state/"
    set -l at (contains -i -- "$item" $PATH); and set -e PATH[$at]
  end
end

function _lickle_hook --on-variable PWD --on-event fish_prompt
  set -l dir (pwd -P)
  while test -n "$dir"; and not test -d "$dir/.lickle"
    set dir (string replace -r '/[^/]*$' '' -- "$dir")
  end

  set -l entry ''
  if test -n "$dir"
    set entry "$_lickle_state$dir/.lickle"
    if not test -d "$entry/bin"
      set -l files "$dir"/.lickle/*.ts
      if test "$dir" != "$_lickle_seen"; and not test -e "$entry/denied"; and set -q files[1]
        echo "lickle: $dir "${fishQuote(notice)} >&2
      end
      set entry ''
    end
  end
  set -g _lickle_seen "$dir"

  test "$entry" = "$_lickle_active"; and return 0
  if test -n "$_lickle_active"
    set -l at (contains -i -- "$_lickle_active/bin" $PATH); and set -e PATH[$at]
  end
  set -g _lickle_active "$entry"
  test -z "$entry"; and return 0
  set -gx PATH $PATH "$entry/bin"
  for file in "$entry"/fish/*
    source "$file"
  end
end
`

/** Shell code that adds and removes a project's commands as the working directory changes. */
export const hookScript = (shell: Shell, state: string): string => ({ zsh, bash, fish })[shell](state)
