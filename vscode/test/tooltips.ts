/*
 * What the tooltips of the tree look like in Markdown, for tests that check
 * them.
 */

/** The target of a tooltip link that reveals `path`, with the fake `Uri.file` of the tests. */
export function folderLink(path: string) {
  return `command:revealFileInOS?${encodeURIComponent(JSON.stringify([
    { scheme: 'file', fsPath: path, path },
  ]))}`
}

/**
 * The copy button after a value. It passes the value and its name to the
 * command. Parentheses in its target are escaped, because a closing one would
 * end it.
 */
export function copyButton(value: string, name: string) {
  const target = `command:wt.copyToClipboard?${encodeURIComponent(JSON.stringify([value, name]))}`
  return ` [$(copy)](${target.replaceAll('(', '%28').replaceAll(')', '%29')} "Copy ${name}")`
}
