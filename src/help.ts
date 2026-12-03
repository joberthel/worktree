import type { Command } from './cli-spec.js'
import { readFileSync } from 'node:fs'
import { commandOptions, commands, printsScript } from './cli-spec.js'

/*
 * Help for people and, with `--format json`, for scripts and coding agents.
 * Both are read from the command table in cli-spec.ts.
 */

const description = 'Manage isolated Git worktrees with Docker Compose.'

/** An option as help shows it, in text and as JSON. */
interface OptionHelp {
  name: string
  alias: string | null
  value: string | null
  description: string
  repeatable: boolean
}

const workingDirOption: OptionHelp = {
  name: '--working-dir',
  alias: '-w',
  value: '<dir>',
  description: 'Run as if wt was started in <dir>',
  repeatable: false,
}
const formatOption: OptionHelp = {
  name: '--format',
  alias: null,
  value: '<text|json>',
  description: 'Output format (default: text, or WT_FORMAT)',
  repeatable: false,
}

/** The commands without JSON output, as help names them. */
const textOnlyCommands = new Intl.ListFormat('en').format(Object.entries(commands).filter(([, spec]) => !spec.shared).map(([name]) => name))

function optionHelp(command: Command): OptionHelp[] {
  return [
    ...commandOptions(command).map(([name, { type, value, description }]) => ({
      name: `--${name}`,
      alias: null,
      value: value ?? null,
      description,
      repeatable: type === 'strings',
    })),
    ...(printsScript(command)
      ? []
      : [workingDirOption]),
    ...(commands[command].shared
      ? [formatOption]
      : []),
  ]
}

function optionFlags({ name, alias, value }: OptionHelp) {
  return `${alias === null
    ? ''
    : `${alias}, `}${name}${value === null
    ? ''
    : ` ${value}`}`
}

function commandUsage(command: Command) {
  return `wt ${command} ${commands[command].usage}`.trimEnd()
}

export function usage(command?: Command) {
  if (command !== undefined) {
    const options = optionHelp(command).map(option => [
      optionFlags(option),
      option.description,
    ])
    const width = Math.max(...options.map(([flags]) => flags.length))
    const optionList = options.length
      ? `\n\nOptions:\n${options.map(([flags, text]) => `  ${flags.padEnd(width)}  ${text}`).join('\n')}`
      : ''
    return `Usage: ${commandUsage(command)}\n\n${commands[command].summary}${optionList}`
  }
  const width = Math.max(...Object.keys(commands).map(name => name.length))
  const list = Object.entries(commands).map(([name, spec]) => `  ${name.padEnd(width)} ${spec.usage.padEnd(43)} ${spec.summary}`).join('\n')
  return `${description}\n\nUsage: wt [-w <dir>] <command>\n\n${list}\n\n  -w, --working-dir <dir>  Run as if wt was started in <dir>\n  --format <text|json>     Output format, for all commands except ${textOnlyCommands}\n  -h, --help               Show help\n  -v, --version            Show the version`
}

function commandHelpJson(command: Command) {
  return {
    name: command,
    usage: commandUsage(command),
    summary: commands[command].summary,
    options: optionHelp(command),
    formats: commands[command].shared
      ? ['text', 'json']
      : ['text'],
  }
}

/** `--help --format json`: the commands and options, read from the same table as the text help. */
export function helpJson(command?: Command) {
  if (command !== undefined)
    return commandHelpJson(command)
  return {
    name: 'wt',
    description,
    version: version(),
    usage: 'wt [-w <dir>] <command>',
    commands: Object.keys(commands).map(name => commandHelpJson(name as Command)),
    options: [
      workingDirOption,
      { ...formatOption, description: `Output format, for all commands except ${textOnlyCommands} (default: text, or WT_FORMAT)` },
      {
        name: '--help',
        alias: '-h',
        value: null,
        description: 'Show help',
        repeatable: false,
      },
      {
        name: '--version',
        alias: '-v',
        value: null,
        description: 'Show the version',
        repeatable: false,
      },
    ],
  }
}

export function version() {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  return pkg.version
}
