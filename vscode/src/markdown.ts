import type { Tooltip, TooltipLine, TooltipValue } from './tooltip.js'
import * as vscode from 'vscode'

/** The command a folder link in a tooltip runs. */
const revealFolder = 'revealFileInOS'

/** The command a copy button in a tooltip runs, with the value to copy and its name. */
export const copyToClipboard = 'wt.copyToClipboard'

/** A Markdown link target. Parentheses are escaped because a closing one would end the target. */
function escapeTarget(target: string) {
  return target.replaceAll('(', '%28').replaceAll(')', '%29')
}

/** The target of a Markdown link that runs a command with arguments. */
export function commandTarget(command: string, args: unknown[]) {
  return escapeTarget(`command:${command}?${encodeURIComponent(JSON.stringify(args))}`)
}

function linkTarget(opens: 'url' | 'folder', value: string) {
  return opens === 'url'
    ? escapeTarget(value)
    : commandTarget(revealFolder, [
        vscode.Uri.file(value),
      ])
}

/** Appends text as inline code. A code span shows its text as it is, so only a backtick in it needs a longer fence. */
function appendCode(markdown: vscode.MarkdownString, text: string) {
  const fence = text.includes('`')
    ? '``'
    : '`'
  markdown.appendMarkdown(`${fence} ${text} ${fence}`)
}

function appendValue(markdown: vscode.MarkdownString, { text, opens, command, copy, code }: TooltipValue) {
  if (code === true)
    appendCode(markdown, text)
  else if (command !== undefined)
    appendPlain(markdown.appendMarkdown('['), text).appendMarkdown(`](${commandTarget(command.id, command.args)})`)
  else if (opens === undefined)
    appendPlain(markdown, text)
  else
    appendPlain(markdown.appendMarkdown('['), text).appendMarkdown(`](${linkTarget(opens, text)})`)
  if (copy !== undefined)
    markdown.appendMarkdown(` [$(copy)](${commandTarget(copyToClipboard, [copy.value ?? text, copy.name])} "Copy ${copy.name}")`)
}

/**
 * Appends text that shows as it is. The tooltip allows HTML for the colors
 * of icons, so `<` and `&` must not start markup.
 */
function appendPlain(markdown: vscode.MarkdownString, text: string) {
  return markdown.appendText(text.replaceAll('&', '&amp;').replaceAll('<', '&lt;'))
}

/** A theme color as the CSS variable that VS Code defines for it. */
function cssColor(color: string) {
  return `var(--vscode-${color.replaceAll('.', '-')})`
}

function appendLine(markdown: vscode.MarkdownString, { icon, iconColor, label, values, separator = ' · ' }: TooltipLine) {
  if (icon !== undefined && iconColor !== undefined)
    markdown.appendMarkdown(`<span style="color:${cssColor(iconColor)};">$(${icon})</span> `)
  else if (icon !== undefined)
    markdown.appendMarkdown(`$(${icon}) `)
  if (label !== undefined)
    appendPlain(markdown, `${label}: `)
  values.forEach((value, index) => {
    if (index > 0 && separator !== '')
      markdown.appendText(separator)
    appendValue(markdown, value)
  })
  markdown.appendMarkdown('  \n')
}

/**
 * Renders a tooltip as Markdown. Links and copy buttons are useful, and they
 * also keep the hover open when the mouse moves onto it: VS Code closes a
 * hover without a link as soon as the mouse leaves the tree item. Only the
 * commands of its links and buttons may run from it.
 */
export function renderTooltip({ title, sections }: Tooltip) {
  const markdown = new vscode.MarkdownString()
  markdown.supportThemeIcons = true
  // Only for the colors of icons: all text goes through `appendPlain`.
  markdown.supportHtml = true
  const commands = sections.flat().flatMap(({ values }) => values.flatMap(({ command }) => command === undefined
    ? []
    : [command.id]))
  markdown.isTrusted = {
    enabledCommands: [
      ...new Set([revealFolder, copyToClipboard, ...commands]),
    ],
  }
  appendPlain(markdown.appendMarkdown('**'), title).appendMarkdown('**\n\n')
  sections.filter(lines => lines.length > 0).forEach((lines, index) => {
    // A blank line before the rule, so the line above does not become a heading.
    if (index > 0)
      markdown.appendMarkdown('\n---\n\n')
    for (const line of lines)
      appendLine(markdown, line)
  })
  return markdown
}
