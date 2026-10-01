/**
 * Browser lifecycle helpers for the Apply Assistant.
 * Always headed (visible), uses a persistent profile for cookies/session.
 */
import { chromium, BrowserContext } from 'playwright'
import * as fs from 'fs'
import * as path from 'path'

export const PROFILE_DIR = path.join(process.cwd(), '.apply-profile')
export const SCREENSHOT_DIR = path.join(process.cwd(), 'apply-screenshots')

export async function getBrowser(): Promise<BrowserContext> {
  fs.mkdirSync(PROFILE_DIR, { recursive: true })
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })

  return chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    slowMo: 50,
    args: ['--no-sandbox'],
  })
}

export async function takeScreenshot(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  page: any,
  filename: string
): Promise<string> {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const fullPath = path.join(SCREENSHOT_DIR, filename)
  await page.screenshot({ path: fullPath, fullPage: true })
  return filename
}
