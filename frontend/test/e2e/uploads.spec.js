// Uploaded music: a video's sound into the library, trimmed over its waveform, played by the page's own audio
// element from the trimmed start — on the server and in the demo
import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { API, KEY, loggedIn } from './helpers'

let video
test.beforeAll(({}, info) => {
  video = info.outputPath('Harbour.mp4')
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=20', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=20', '-c:v', 'libx264', '-c:a', 'aac', video])
})

async function uploadTrimPlay(page) {
  await page.getByLabel('Music or video files').setInputFiles(video)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByTestId('waveform')).toBeVisible({ timeout: 15000 }) // the editor opens; ready soon after
  await expect(dialog.getByLabel('Name')).toHaveValue('Harbour')
  await dialog.getByLabel('Starts at').fill('0:05')
  await expect(dialog.getByRole('slider', { name: 'Start' })).toHaveValue('5')
  // the end dragged to about the middle
  const box = await dialog.getByTestId('waveform').boundingBox()
  await page.mouse.move(box.x + box.width - 6, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + 40, { steps: 5 })
  await page.mouse.up()
  const end = Number(await dialog.getByRole('slider', { name: 'End' }).inputValue())
  expect(Math.abs(end - 10)).toBeLessThan(0.6)
  await dialog.getByLabel('Ends at').fill('0:05.5')
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled() // too short
  await dialog.getByLabel('Ends at').fill('0:15')
  await page.screenshot({ path: test.info().outputPath('editor.png') })
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  const row = page.locator('li').filter({ hasText: 'Harbour' })
  await expect(row).toContainText('0:10 (trimmed)')
  await row.getByRole('button', { name: 'Play now' }).click()
  const at = () => page.locator('audio').evaluate((el) => (el.paused ? -1 : el.currentTime))
  await expect.poll(at).toBeGreaterThan(5.3)
  expect(await at()).toBeLessThan(9)
  await page.screenshot({ path: test.info().outputPath('player.png'), fullPage: true })
  // editing while it plays leaves the player open
  await row.getByRole('button', { name: /^Edit/ }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(at).toBeGreaterThan(5.3)
  page.once('dialog', (d) => d.accept())
  await row.getByRole('button', { name: 'Delete from the library' }).click()
  await expect(row).toHaveCount(0)
  await expect(page.locator('audio')).toHaveCount(0) // stopped and closed
}

test('a video uploaded: its sound trimmed and played', async ({ page, request }) => {
  await loggedIn(page)
  await page.goto('/player')
  await uploadTrimPlay(page)
  const left = await request.get(`${API}/player/library`, { headers: { 'X-API-Key': KEY } })
  expect((await left.json()).data?.tracks ?? []).toEqual([])
})

test('the same in the demo, in the browser alone', async ({ page }) => {
  const toServer = []
  page.on('request', (r) => { if (r.url().startsWith('http://localhost:3113')) toServer.push(r.url()) })
  await page.goto('/control')
  await page.getByRole('button', { name: 'Try the demo' }).click()
  await page.goto('/player')
  await uploadTrimPlay(page)
  expect(toServer).toEqual([])
})

test('a YouTube link trimmed: played with its start and end', async ({ page }) => {
  await page.goto('/control')
  await page.getByRole('button', { name: 'Try the demo' }).click()
  await page.goto('/player')
  await page.getByPlaceholder('https://www.youtube.com/watch?v=...').fill('https://youtu.be/abcdefghijk')
  await page.getByPlaceholder('Name (optional)').fill('Rain')
  await page.getByRole('button', { name: 'Save' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Starts at').fill('1:00')
  await dialog.getByLabel('Ends at').fill('2:30')
  await dialog.getByRole('button', { name: 'Save' }).click()
  const row = page.locator('li').filter({ hasText: 'Rain' }).first()
  await expect(row).toContainText('1:00–2:30')
  await row.getByRole('button', { name: /^Edit/ }).click()
  await expect(dialog.getByLabel('Starts at')).toHaveValue('1:00')
})
