/*
 * Starts VS Code with the packed extension in a profile of its own, and
 * offers the few steps the scenes need to drive the workbench.
 */

import type { ElectronApplication, Locator, Page } from 'playwright-core'
import type { Fixture } from './fixture.mts'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { _electron } from 'playwright-core'
import { gitEnv, run } from './fixture.mts'

const defaultApp = '/Applications/Visual Studio Code.app'

/** The window size in CSS pixels. Screenshots have twice as many on a Retina display. */
const size = { width: 1280, height: 800 }

const settings = {
  'chat.disableAIFeatures': true,
  'editor.minimap.enabled': false,
  'extensions.ignoreRecommendations': true,
  'git.blame.statusBarItem.enabled': false,
  'git.openRepositoryInParentFolders': 'never',
  'security.workspace.trust.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'window.dialogStyle': 'custom',
  'window.menuStyle': 'custom',
  'workbench.layoutControl.enabled': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
}

/** The part of the `electron` module that `launch` uses, which has no types here. */
interface ElectronMain {
  BrowserWindow: {
    getAllWindows: () => { setSize: (width: number, height: number) => void, center: () => void }[]
  }
}

export interface Workbench {
  app: ElectronApplication
  page: Page
}

function executables() {
  const app = process.env.WT_SCREENSHOTS_VSCODE ?? defaultApp
  return {
    electron: join(app, 'Contents', 'MacOS', 'Code'),
    cli: join(app, 'Contents', 'Resources', 'app', 'bin', 'code'),
  }
}

/** Packs the extension of this checkout and installs it into a fresh profile. */
async function installExtension(fixture: Fixture, profile: { userData: string, extensions: string }) {
  const packageDir = new URL('../..', import.meta.url).pathname
  const vsix = join(fixture.base, 'wt.vsix')
  await run('pnpm', ['run', 'build'], packageDir, process.env)
  await run('pnpm', [
    'exec',
    'vsce',
    'package',
    '--no-dependencies',
    '--out',
    vsix,
  ], packageDir, process.env)
  await run(executables().cli, [
    '--user-data-dir',
    profile.userData,
    '--extensions-dir',
    profile.extensions,
    '--install-extension',
    vsix,
  ], fixture.base, process.env)
}

/**
 * Opens `folder` in VS Code. `env` adds to the environment of VS Code, and so
 * of the wt commands that the extension runs.
 */
export async function launch(fixture: Fixture, folder: string, env: Record<string, string>): Promise<Workbench> {
  const profile = {
    userData: join(fixture.base, 'vscode', 'user'),
    extensions: join(fixture.base, 'vscode', 'extensions'),
  }
  await mkdir(join(profile.userData, 'User'), { recursive: true })
  await writeFile(join(profile.userData, 'User', 'settings.json'), JSON.stringify(settings, null, 2))
  await installExtension(fixture, profile)
  const app = await _electron.launch({
    executablePath: executables().electron,
    args: [
      '--user-data-dir',
      profile.userData,
      '--extensions-dir',
      profile.extensions,
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-workspace-trust',
      '--new-window',
      folder,
    ],
    env: {
      ...gitEnv,
      ...env,
    },
  })
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }: ElectronMain, { width, height }) => {
    const [window] = BrowserWindow.getAllWindows()
    window.setSize(width, height)
    window.center()
  }, size)
  await page.waitForSelector('.monaco-workbench')
  return { app, page }
}

/** Runs a command of the Command Palette by its title. */
export async function runCommand(page: Page, title: string) {
  await page.keyboard.press('F1')
  const input = page.locator('.quick-input-widget input')
  await input.fill(`>${title}`)
  await page.locator('.quick-input-list .monaco-list-row', { hasText: title }).first().waitFor()
  await input.press('Enter')
}

/** The row of a tree whose label is `name`. */
export function row(page: Page, name: string): Locator {
  const label = new RegExp(`^${name.replace(/[/.]/g, '\\$&')}$`)
  return page.locator('.monaco-list-row').filter({
    has: page.locator('.label-name', { hasText: label }),
  }).first()
}

/** Closes menus, hovers, and quick picks, and moves the focus to the editor. */
export async function closeOverlays(page: Page) {
  await page.keyboard.press('Escape')
  await runCommand(page, 'View: Focus Active Editor Group')
  await page.mouse.move(size.width - 1, size.height / 2)
  await page.waitForTimeout(300)
}

/** Drags the edge of the side bar to make it `width` pixels wide. */
export async function resizeSideBar(page: Page, width: number) {
  const sideBar = await box(page.locator('.part.sidebar'))
  const edge = sideBar.x + sideBar.width
  await page.mouse.move(edge + 1, sideBar.y + sideBar.height / 2)
  await page.mouse.down()
  await page.mouse.move(sideBar.x + width, sideBar.y + sideBar.height / 2, { steps: 10 })
  await page.mouse.up()
}

interface Box { x: number, y: number, width: number, height: number }

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox()
  if (!found)
    throw new Error(`${String(locator)} is not visible`)
  return found
}

/**
 * Saves a screenshot to `path`. With `around`, only the area that covers all
 * those elements, plus a margin, which is kept inside the window.
 */
export async function screenshot(page: Page, path: string, around: Locator[] = []) {
  await page.waitForTimeout(400)
  if (around.length === 0) {
    await page.screenshot({ path })
    return
  }
  const boxes = await Promise.all(around.map(box))
  const margin = 12
  const left = Math.max(0, Math.min(...boxes.map(b => b.x)) - margin)
  const top = Math.max(0, Math.min(...boxes.map(b => b.y)) - margin)
  const right = Math.min(size.width, Math.max(...boxes.map(b => b.x + b.width)) + margin)
  const bottom = Math.min(size.height, Math.max(...boxes.map(b => b.y + b.height)) + margin)
  await page.screenshot({
    path,
    clip: {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    },
  })
}
