import type { Command } from './cli-spec.js'
import { commandOptions, commands, extractWorkingDir, isCommand, printsScript, shells, workingDirectory } from './cli-spec.js'
import { filterStates } from './list-filter.js'

/*
 * Shell completion. The shell scripts send the words typed after `wt` to the
 * hidden `wt __complete` command, which answers with one of:
 *
 *   values\n<value>\t<description>\n...   offer these values
 *   directories\n                          complete a directory path
 *
 * The shell filters the values by the word being typed.
 */

export interface Candidate {
  value: string
  description: string
}

export type Completion
  = | { kind: 'values', values: Candidate[] }
    | { kind: 'directories' }

export interface CompletionSources {
  environments: (cwd: string) => Promise<{ name: string, branch: string }[]>
  /** Names of the environments whose services run. It may fail when Docker does not answer. */
  running: (cwd: string) => Promise<Set<string>>
  branches: (cwd: string) => Promise<string[]>
}

const none: Completion = { kind: 'values', values: [] }
const workingDirOptions = ['-w', '--working-dir']
const globalOptions: Candidate[] = [
  { value: '--working-dir', description: 'Run as if wt was started in this directory' },
  { value: '--help', description: 'Show help' },
  { value: '--version', description: 'Show the version' },
]

function values(...candidates: Candidate[]): Completion {
  return { kind: 'values', values: candidates }
}

function commandCandidates() {
  return values(...Object.entries(commands).map(([value, spec]) => ({ value, description: spec.summary })))
}

/** Options of a command that take a value, as typed on the command line. */
function valueOptions(command: Command) {
  const spec = commands[command]
  return new Set([
    ...commandOptions(command).filter(([, { type }]) => type !== 'boolean').map(([name]) => `--${name}`),
    ...(spec.shared
      ? ['--format']
      : []),
  ])
}

function optionCandidates(command: Command) {
  const spec = commands[command]
  return values(
    ...commandOptions(command).map(([name, { description }]) => ({ value: `--${name}`, description })),
    ...(spec.shared
      ? [
          { value: '--format', description: 'Output format' },
        ]
      : []),
    ...(printsScript(command)
      ? []
      : [
          { value: '--working-dir', description: 'Run as if wt was started in this directory' },
        ]),
    { value: '--help', description: 'Show help' },
  )
}

/**
 * The environments a command applies to. When Docker cannot tell which
 * services run, all environments are offered rather than none.
 */
async function applicableEnvironments(command: Command, cwd: string, sources: CompletionSources) {
  const wanted = commands[command].environment
  const [environments, running] = await Promise.all([
    sources.environments(cwd),
    wanted === 'running' || wanted === 'stopped'
      ? sources.running(cwd).catch(() => undefined)
      : undefined,
  ])
  return running === undefined
    ? environments
    : environments.filter(({ name }) => running.has(name) === (wanted === 'running'))
}

/** Complete filters for `wt ls --filter`: every state, and the names and branches of the environments. */
async function filterCandidates(cwd: string, sources: CompletionSources) {
  const environments = await sources.environments(cwd)
  const branches = [
    ...new Set(environments.map(({ branch }) => branch).filter(Boolean)),
  ]
  return values(
    ...filterStates.map(state => ({ value: `state=${state}`, description: '' })),
    ...environments.map(({ name, branch }) => ({ value: `name=${name}`, description: branch || '(detached)' })),
    ...branches.map(branch => ({ value: `branch=${branch}`, description: '' })),
  )
}

async function environmentCandidates(command: Command, cwd: string, sources: CompletionSources) {
  const environments = await applicableEnvironments(command, cwd, sources)
  return values(
    ...environments.map(({ name, branch }) => ({ value: name, description: branch || '(detached)' })),
    ...(command === 'docker'
      ? [
          { value: '--', description: 'Compose arguments follow' },
        ]
      : []),
  )
}

/**
 * Completes the last word of `words`, the arguments typed after `wt`. The
 * last word is the one under the cursor and may be empty.
 */
export async function complete(words: string[], sources: CompletionSources): Promise<Completion> {
  const before = words.slice(0, -1)
  const current = words.at(-1) ?? ''
  const previous = before.at(-1)
  if (before.includes('--'))
    return none
  if (previous !== undefined && workingDirOptions.includes(previous))
    return { kind: 'directories' }
  let parsed: ReturnType<typeof extractWorkingDir>
  try {
    parsed = extractWorkingDir(before)
  }
  catch {
    return none
  }
  const [command, ...args] = parsed.rest
  if (command === undefined) {
    return current.startsWith('-')
      ? values(...globalOptions)
      : commandCandidates()
  }
  if (command === 'help') {
    return args.length === 0
      ? commandCandidates()
      : none
  }
  if (!isCommand(command))
    return none
  return completeArguments(command, args, current, {
    cwd: async () => workingDirectory(parsed.workingDir),
    sources,
  })
}

/** Completes the word after `wt <command> <args...>`. */
async function completeArguments(
  command: Command,
  args: string[],
  current: string,
  { cwd, sources }: { cwd: () => Promise<string>, sources: CompletionSources },
): Promise<Completion> {
  const previous = args.at(-1)
  const takesValue = valueOptions(command)
  if (previous === '--format' && takesValue.has('--format'))
    return values({ value: 'text', description: 'For people (default)' }, { value: 'json', description: 'For scripts and agents' })
  if (previous === '--filter' && takesValue.has('--filter'))
    return filterCandidates(await cwd(), sources)
  if (previous !== undefined && takesValue.has(previous))
    return values(...(await sources.branches(await cwd())).map(value => ({ value, description: '' })))
  if (current.startsWith('-'))
    return optionCandidates(command)
  const positionals = args.filter((arg, index) => !arg.startsWith('-') && !takesValue.has(args[index - 1]))
  if (positionals.length > 0) {
    return command === 'docker'
      ? values({ value: '--', description: 'Compose arguments follow' })
      : none
  }
  if (printsScript(command))
    return values(...shells.map(value => ({ value, description: '' })))
  return commands[command].environment !== false
    ? environmentCandidates(command, await cwd(), sources)
    : none
}

export function formatCompletion(completion: Completion) {
  if (completion.kind === 'directories')
    return 'directories\n'
  return `values\n${completion.values.map(({ value, description }) => `${value}\t${description}\n`).join('')}`
}

const zsh = `#compdef wt
# zsh completion for wt. Load it with: source <(wt completion zsh)
_wt() {
  local -a lines described
  local line value description
  lines=("\${(@f)$(wt __complete -- "\${(@Q)words[2,CURRENT]}" 2>/dev/null)}")
  case $lines[1] in
    directories) _directories ;;
    values)
      for line in "\${(@)lines[2,-1]}"; do
        [[ -z $line ]] && continue
        value=\${line%%$'\\t'*}
        description=\${line#*$'\\t'}
        value=\${value//:/\\\\:}
        if [[ -n $description ]]; then
          described+=("$value:$description")
        else
          described+=("$value")
        fi
      done
      (( $#described )) && _describe -t wt-values wt described
      ;;
  esac
}
if [[ $zsh_eval_context[-1] == loadautofunc ]]; then
  _wt "$@"
else
  compdef _wt wt
fi
`

const bash = `# bash completion for wt. Load it with: eval "$(wt completion bash)"
# Written for bash 3.2 too, which mangles array slices when IFS is changed.
_wt() {
  local cur=\${COMP_WORDS[COMP_CWORD]} tab=$'\\t' candidates= i
  local -a args lines
  args=("\${COMP_WORDS[@]:1:COMP_CWORD}")
  local IFS=$'\\n'
  lines=($(wt __complete -- "\${args[@]}" 2>/dev/null))
  case \${lines[0]} in
    directories)
      compopt -o filenames 2>/dev/null
      COMPREPLY=($(compgen -d -- "$cur"))
      ;;
    values)
      for ((i = 1; i < \${#lines[@]}; i++)); do
        candidates+="\${lines[i]%%"$tab"*}"$'\\n'
      done
      COMPREPLY=($(compgen -W "$candidates" -- "$cur"))
      ;;
  esac
}
complete -F _wt wt
`

export const completionScripts = { zsh, bash } as const
