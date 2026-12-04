/*
 * The scenes of the screenshots. Each one leaves the workbench as it found it,
 * apart from what it expands in the Worktrees view.
 */

import type { Page } from 'playwright-core'
import type { Fixture } from './fixture.mts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeOverlays, launch, resizeSideBar, row, runCommand, screenshot } from './workbench.mts'

const images = new URL('../../images/', import.meta.url).pathname

function image(name: string) {
  return join(images, `${name}.png`)
}

/** Collapses the other views of Source Control, so that the Worktrees view has the room. */
async function prepareSideBar(page: Page) {
  await runCommand(page, 'Source Control: Focus on Worktrees View')
  for (const title of ['Changes', 'Graph']) {
    const header = page.locator('.pane-header').filter({
      has: page.locator('.title', {
        hasText: new RegExp(`^${title}$`),
      }),
    })
    if (await header.getAttribute('aria-expanded') === 'true') {
      await header.click({
        position: { x: 20, y: 10 },
      })
    }
    await page.waitForTimeout(300)
  }
  await resizeSideBar(page, 400)
  await page.keyboard.press('Meta+P')
  await page.keyboard.type('compose.yml')
  await page.locator('.quick-input-list .monaco-list-row', { hasText: 'compose.yml' }).first().waitFor()
  await page.keyboard.press('Enter')
}

async function expand(page: Page, name: string) {
  const target = row(page, name)
  if (await target.getAttribute('aria-expanded') === 'false')
    await target.click()
}

async function overview(page: Page) {
  await expand(page, 'web')
  await expand(page, 'Volumes')
  await expand(page, 'spike/search')
  await closeOverlays(page)
  await screenshot(page, image('overview'))
}

async function hover(page: Page) {
  await row(page, 'feature/checkout').locator('.label-name').hover()
  const tooltip = page.locator('.workbench-hover, .monaco-hover').filter({ visible: true }).first()
  await tooltip.waitFor()
  await screenshot(page, image('hover'), [
    page.locator('.part.sidebar'),
    tooltip,
  ])
  await closeOverlays(page)
}

async function contextMenu(page: Page) {
  await row(page, 'review').click({ button: 'right' })
  const menu = page.locator('.context-view .monaco-menu').first()
  await menu.waitFor()
  await screenshot(page, image('context-menu'), [
    page.locator('.part.sidebar'),
    menu,
  ])
  await closeOverlays(page)
}

async function quickPick(page: Page) {
  await runCommand(page, 'wt: Pick Action or Environment...')
  const widget = page.locator('.quick-input-widget')
  await widget.locator('.monaco-list-row', { hasText: 'Create Environment' }).waitFor()
  await screenshot(page, image('quick-pick'), [widget])
  await closeOverlays(page)
}

async function create(page: Page) {
  await runCommand(page, 'wt: Create Environment...')
  const widget = page.locator('.quick-input-widget')
  await widget.locator('input').fill('feature/newsletter')
  await widget.locator('input').press('Enter')
  await widget.locator('.monaco-list-row', { hasText: 'New branch from HEAD' }).waitFor()
  await screenshot(page, image('create'), [widget])
  await widget.locator('input').press('Enter')
  await closeOverlays(page)
  const toast = page.locator('.notification-toast', { hasText: 'Running migrations' })
  await toast.waitFor({ timeout: 120_000 })
  await screenshot(page, image('create-progress'))
  await page.locator('.notification-toast', { hasText: 'Open in New Window' }).waitFor({ timeout: 120_000 })
  await runCommand(page, 'Notifications: Clear All Notifications')
  await closeOverlays(page)
}

async function remove(page: Page) {
  await row(page, 'fix/login-redirect').click({ button: 'right' })
  await page.locator('.context-view .action-item', { hasText: /^Remove$/ }).click()
  await page.locator('.monaco-dialog-box').waitFor()
  await screenshot(page, image('remove'))
  await closeOverlays(page)
}

export async function takeScreenshots(fixture: Fixture) {
  const folder = join(fixture.worktrees, 'feature--checkout')
  const { app, page } = await launch(fixture, folder, { SETUP_DELAY: '3' })
  try {
    await prepareSideBar(page)
    await row(page, 'spike/search').waitFor()
    await overview(page)
    await hover(page)
    await contextMenu(page)
    await quickPick(page)
    await remove(page)
    await create(page)
  }
  catch (error) {
    const failure = join(tmpdir(), 'wt-screenshots-failure.png')
    await page.screenshot({ path: failure }).catch(() => undefined)
    console.error(`The window at the failure is in ${failure}`)
    throw error
  }
  finally {
    await app.close()
  }
}
