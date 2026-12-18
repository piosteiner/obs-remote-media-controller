// Music and ambience at the same time: two uploaded tracks heard together, each with its own volume
import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { loggedIn } from './helpers'

let files
test.beforeAll(({}, info) => {
  files = ['Battle', 'Rainfall'].map((name, i) => {
    const f = info.outputPath(`${name}.wav`)
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${300 + i * 100}:duration=30`, f])
    return f
  })
})

async function both(page) {
  await page.getByLabel('Music or video files').setInputFiles(files)
  const row = (name) => page.locator('li').filter({ hasText: name })
  await expect(row('Rainfall')).toContainText('0:30', { timeout: 15000 })
  await row('Battle').getByRole('button', { name: 'Play now as music' }).click()
  await row('Rainfall').getByRole('button', { name: 'Play as ambience instead' }).click()
  const music = page.getByRole('region', { name: 'Music player' })
  const ambience = page.getByRole('region', { name: 'Ambience player' })
  const now = (deck) => deck.locator('audio').evaluate((el) => ({ on: !el.paused && !el.muted && el.currentTime > 0.2, volume: el.volume }))
  await expect.poll(() => now(music)).toEqual({ on: true, volume: 1 })
  await expect.poll(() => now(ambience)).toEqual({ on: true, volume: 0.5 })
  await page.screenshot({ path: test.info().outputPath('both.png') })
  const slider = ambience.getByRole('slider', { name: 'Ambience volume' })
  await slider.focus()
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => now(ambience)).toEqual({ on: true, volume: 0.01 })
  await music.getByRole('button', { name: 'Pause for everyone' }).click()
  await expect.poll(async () => (await now(music)).on).toBe(false)
  expect((await now(ambience)).on).toBe(true)
  await page.reload()
  await expect(slider).toHaveValue('1') // kept
  await ambience.getByRole('button', { name: /^Stop and close/ }).click()
  await expect(ambience).toHaveCount(0)
  await expect(music).toBeVisible()
  for (const name of ['Battle', 'Rainfall']) {
    page.once('dialog', (d) => d.accept())
    await row(name).getByRole('button', { name: 'Delete from the library' }).click()
    await expect(row(name)).toHaveCount(0)
  }
  await expect(music).toHaveCount(0)
}

test('music and ambience play together, each with its own volume', async ({ page }) => {
  await loggedIn(page)
  await page.goto('/player')
  await both(page)
})

test('the same in the demo', async ({ page }) => {
  await page.goto('/control')
  await page.getByRole('button', { name: 'Try the demo' }).click()
  await page.goto('/player')
  await both(page)
})

test('a phone: the players and the library fit the width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/control')
  await page.getByRole('button', { name: 'Try the demo' }).click()
  await page.goto('/player')
  await page.getByLabel('Music or video files').setInputFiles(files)
  const row = page.locator('li').filter({ hasText: 'Rainfall' })
  await expect(row).toContainText('0:30', { timeout: 15000 })
  await row.getByRole('button', { name: 'Play now as music' }).click()
  await row.getByRole('button', { name: 'Play as ambience instead' }).click()
  await expect(page.getByRole('region', { name: 'Ambience player' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
  await page.screenshot({ path: test.info().outputPath('phone.png'), fullPage: true })
})
