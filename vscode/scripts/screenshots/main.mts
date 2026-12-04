/*
 * Takes the screenshots of the README of the extension:
 *
 *   pnpm -C vscode screenshots
 *
 * It needs macOS, VS Code in /Applications (or WT_SCREENSHOTS_VSCODE with the
 * path of the app), wt on the PATH, and Docker. It sets up a throwaway
 * repository with a few environments, packs the extension of this checkout,
 * drives VS Code in a profile of its own, and removes everything again.
 */

import { createFixture, removeFixture } from './fixture.mts'
import { takeScreenshots } from './scenes.mts'

const fixture = await createFixture()
try {
  await takeScreenshots(fixture)
}
finally {
  await removeFixture(fixture)
}
