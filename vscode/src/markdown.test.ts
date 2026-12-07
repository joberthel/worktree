import { describe, expect, it } from 'vitest'
import { copyButton, folderLink } from '../test/tooltips.js'
import { MarkdownString } from '../test/vscode.js'
import { commandTarget, renderTooltip } from './markdown.js'

describe('renderTooltip', () => {
  it('shows the title and a line per field, with links and copy buttons', () => {
    const markdown = renderTooltip({
      title: 'feature/login',
      sections: [
        [
          {
            label: 'State',
            values: [
              { text: 'running' },
            ],
          },
          {
            label: 'Path',
            values: [
              {
                text: '/code/worktrees/feature--login',
                opens: 'folder',
                copy: { name: 'Path' },
              },
            ],
          },
          {
            label: 'URL',
            values: [
              {
                text: 'https://feature--login.orb.local',
                opens: 'url',
                copy: { name: 'URL' },
              },
            ],
          },
        ],
      ],
    }) as unknown as MarkdownString
    expect(markdown).toBeInstanceOf(MarkdownString)
    expect(markdown.value).toBe([
      '**feature/login**\n\n',
      'State:&nbsp;running  \n',
      `Path:&nbsp;[/code/worktrees/feature--login](${folderLink('/code/worktrees/feature--login')})${copyButton('/code/worktrees/feature--login', 'Path')}  \n`,
      `URL:&nbsp;[https://feature--login.orb.local](https://feature--login.orb.local)${copyButton('https://feature--login.orb.local', 'URL')}  \n`,
    ].join(''))
    expect(markdown).toMatchObject({
      supportThemeIcons: true,
      isTrusted: {
        enabledCommands: ['revealFileInOS', 'wt.copyToClipboard'],
      },
    })
  })

  it('links a value to a command of the extension, which only that tooltip may run', () => {
    const markdown = renderTooltip({
      title: 'demo/feature/x',
      sections: [
        [
          {
            label: 'Hosts',
            values: [
              {
                text: 'feature/x',
                command: {
                  id: 'wt.showLinked',
                  args: [
                    { name: 'feature/x' },
                  ],
                },
              },
              {
                text: 'other',
                command: { id: 'wt.showLinked', args: [] },
              },
            ],
          },
        ],
      ],
    }) as unknown as MarkdownString
    expect(markdown.value).toBe([
      '**demo/feature/x**\n\n',
      `Hosts:&nbsp;[feature/x](${commandTarget('wt.showLinked', [
        { name: 'feature/x' },
      ])})&nbsp;·&nbsp;[other](command:wt.showLinked?%5B%5D)  \n`,
    ].join(''))
    expect(markdown.isTrusted).toEqual({
      enabledCommands: ['revealFileInOS', 'wt.copyToClipboard', 'wt.showLinked'],
    })
  })

  it('separates sections with a rule, leaves out empty ones, and puts icons and several values on a line', () => {
    const { value } = renderTooltip({
      title: 'feature/login',
      sections: [
        [
          {
            label: 'State',
            values: [
              { text: 'running' },
            ],
          },
        ],
        [],
        [
          {
            icon: 'circle-filled',
            label: 'app',
            values: [
              { text: 'Up 2 hours' },
              {
                text: 'localhost:55001 → 80',
                copy: { name: 'Port', value: 'localhost:55001' },
              },
            ],
          },
          {
            values: [
              { text: 'no label' },
            ],
          },
        ],
      ],
    }) as unknown as MarkdownString
    expect(value).toBe([
      '**feature/login**\n\n',
      'State:&nbsp;running  \n',
      '\n---\n\n',
      `$(circle-filled) app:&nbsp;Up&nbsp;2&nbsp;hours&nbsp;·&nbsp;localhost:55001&nbsp;→&nbsp;80${copyButton('localhost:55001', 'Port')}  \n`,
      'no&nbsp;label  \n',
    ].join(''))
  })

  it('shows text from wt as text, so it cannot add icons, links or formatting', () => {
    const { value } = renderTooltip({
      title: '**worker** $(copy)',
      sections: [
        [
          {
            label: 'Message',
            values: [
              { text: '[open](command:workbench.action.terminal.new) > $(trash)\n- not a list' },
            ],
          },
        ],
      ],
    }) as unknown as MarkdownString
    expect(value).toBe([
      '**\\*\\*worker\\*\\*&nbsp;\\\\$\\(copy\\)**\n\n',
      'Message:&nbsp;\\[open\\]\\(command:workbench.action.terminal.new\\)&nbsp;\\>&nbsp;\\\\$\\(trash\\)\n\n\\-&nbsp;not&nbsp;a&nbsp;list  \n',
    ].join(''))
  })

  it('colors an icon with its theme color, and keeps HTML in text from wt as text', () => {
    const markdown = renderTooltip({
      title: '<b>app</b>',
      sections: [
        [
          {
            icon: 'circle-filled',
            iconColor: 'testing.iconPassed',
            label: 'app',
            values: [
              { text: 'Up <img src=x> & more' },
            ],
          },
        ],
      ],
    }) as unknown as MarkdownString
    expect(markdown.supportHtml).toBe(true)
    expect(markdown.value).toBe([
      '**&lt;b\\>app&lt;/b\\>**\n\n',
      '<span style="color:var(--vscode-testing-iconPassed);">$(circle-filled)</span> app:&nbsp;Up&nbsp;&lt;img&nbsp;src=x\\>&nbsp;&amp;&nbsp;more  \n',
    ].join(''))
  })

  it('escapes parentheses that would end a link target', () => {
    const { value } = renderTooltip({
      title: 'login',
      sections: [
        [
          {
            label: 'Path',
            values: [
              { text: '/code/worktrees/login (copy)', opens: 'folder' },
            ],
          },
          {
            label: 'URL',
            values: [
              { text: 'https://login.orb.local/(start)', opens: 'url' },
            ],
          },
        ],
      ],
    }) as unknown as MarkdownString
    expect(value).toContain(`](${folderLink('/code/worktrees/login (copy)').replaceAll('(', '%28').replaceAll(')', '%29')})`)
    expect(value).toContain('](https://login.orb.local/%28start%29)')
  })

  it('shows code as a code span, with a longer fence around a backtick, and joins the values of a sentence without a separator', () => {
    const { value } = renderTooltip({
      title: 'main',
      sections: [
        [
          {
            separator: '',
            values: [
              { text: 'Start runs ' },
              { text: 'docker compose up -d', code: true },
              { text: ' or ' },
              { text: 'echo `date`', code: true },
            ],
          },
        ],
      ],
    }) as unknown as MarkdownString
    expect(value).toBe('**main**\n\nStart&nbsp;runs&nbsp;` docker compose up -d `&nbsp;or&nbsp;`` echo `date` ``  \n')
  })
})
