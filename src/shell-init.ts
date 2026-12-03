import type { Shell } from './cli-spec.js'

/*
 * The shell function behind `wt cd`. A program cannot change the directory of
 * the shell that runs it, so `wt shell-init` prints a function named `wt` for
 * the shell's startup file. It runs `wt cd [name]` as `cd "$(wt path [name])"`
 * and passes every other command to the wt program.
 *
 * It is not part of the completion script, because that script may be
 * installed as a file that the shell only loads when it completes `wt`.
 *
 * The same function works in zsh and bash. It finds the command after any
 * `-w` options, so `wt -w <dir> cd` works too, and passes `wt cd --help` on.
 * It never expands an empty array, which bash 3.2 rejects under `set -u`, and
 * never indexes an array, which zsh's KSH_ARRAYS option changes.
 */
function shellFunction(shell: Shell) {
  return `# wt shell function for ${shell}. Load it with: eval "$(wt shell-init ${shell})"
# It runs wt cd [name] as cd "$(wt path [name])" and passes everything else to wt.
wt() {
  local -a prefix
  local arg dir
  prefix=(wt)
  while (( $# )); do
    case $1 in
      -w | --working-dir) (( $# > 1 )) || break; prefix+=("$1" "$2"); shift 2 ;;
      -w?* | --working-dir=*) prefix+=("$1"); shift ;;
      *) break ;;
    esac
  done
  if [[ \${1-} != cd ]]; then
    command "\${prefix[@]}" "$@"
    return
  fi
  shift
  for arg; do
    case $arg in
      -h | --help) command "\${prefix[@]}" cd "$@"; return ;;
    esac
  done
  dir=$(WT_FORMAT=text command "\${prefix[@]}" path "$@") && builtin cd -- "$dir"
}
`
}

export const shellInitScripts = {
  zsh: shellFunction('zsh'),
  bash: shellFunction('bash'),
} as const
