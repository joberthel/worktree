/*
 * The tooltips of the tree as data, independent of the VS Code API.
 * markdown.ts renders them.
 */

/** A value on a tooltip line. */
export interface TooltipValue {
  text: string
  /** Shows the text as a link that opens it as a URL or reveals it as a folder. */
  opens?: 'url' | 'folder'
  /** Shows the text as a link that runs a command of the extension with these arguments. */
  command?: { id: string, args: unknown[] }
  /** Adds a button titled "Copy <name>" that copies `value`, or the text when `value` is not given. */
  copy?: { name: string, value?: string }
  /** Shows the text as code, such as a command. */
  code?: boolean
}

/** A line of a tooltip: an optional label and its values. */
export interface TooltipLine {
  /** A codicon at the start of the line. */
  icon?: string
  /** The theme color of the icon, such as `testing.iconPassed`. */
  iconColor?: string
  label?: string
  values: TooltipValue[]
  /** What goes between the values: ` · ` unless given, or an empty string for values that form a sentence. */
  separator?: string
}

/** A tooltip with a bold title. */
export interface Tooltip {
  title: string
  /** Groups of lines. A rule separates groups that have lines. */
  sections: TooltipLine[][]
}

/** A line with a label and one value. `copy` adds a button named after the label that copies the value. */
export function field(label: string, text: string, { opens, copy = false }: { opens?: 'url' | 'folder', copy?: boolean } = {}): TooltipLine {
  return {
    label,
    values: [
      {
        text,
        opens,
        copy: copy
          ? { name: label }
          : undefined,
      },
    ],
  }
}
