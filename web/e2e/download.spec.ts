import { expect, test } from './helpers'

test('desktop setup previews, cancels and adopts only a verified first download', async ({ page }) => {
  await page.setViewportSize({ width: 840, height: 560 })
  await page.addInitScript(() => {
    const folder = 'C:/Test User/BlueCafe/downloads/packs'
    const root = folder + '/generation-1/pack'
    const fingerprint = 'empty'
    const state = { folder, running: false, message: '', plan: null as unknown, report: null as unknown }
    let cancel: () => void
    let downloads = 0
    let checks = 0
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        invoke: async (
          _command: string,
          { path, data }: { path: string; data: Record<string, unknown> },
        ) => {
          const log = (value: string) =>
            sessionStorage.setItem('actions', (sessionStorage.getItem('actions') || '') + value)
          if (path === 'settings') return { migrationDeferred: true }
          if (path === 'packs') return { sources: [], fingerprint, catalog: { items: [] } }
          if (path === 'packs/stage') {
            if (JSON.stringify(data.roots) !== JSON.stringify([root])) throw Error('Unexpected folder')
            log('stage ')
            return {
              stageId: 'verified',
              sources: [{ root, available: true, availableCount: 1, sourceId: 's' }],
              catalog: {
                items: [
                  { id: '7', available: true, sourceIds: ['s'] },
                  { id: ++checks > 1 ? '8' : '9', available: false, sourceIds: ['s'] },
                ],
              },
            }
          }
          if (path === 'packs/adopt') {
            if (data.stageId !== 'verified') throw Error('Missing verified stage')
            log('adopt')
            return
          }
          if (path !== 'sync') throw Error('Unexpected call')
          if (data.action === 'status') return { ...state }
          log(data.action + ' ')
          if (data.action === 'preview') {
            if (data.region !== 'jp' || JSON.stringify(data.roots) !== '[]') throw Error('Wrong setup')
            state.plan = {
              id: 'new',
              region: 'jp',
              fingerprint,
              ids: ['7', '8'],
              estimateMiB: 130,
              unavailable: 0,
            }
          } else if (data.action === 'cancel') {
            state.message = 'Cancelled.'
            state.running = false
            cancel()
          } else if (data.action === 'download') {
            if (data.planId !== 'new') throw Error('Missing confirmation')
            if (++downloads === 1) {
              state.running = true
              state.message = 'Preparing furniture'
              await new Promise<void>((resolve) => {
                cancel = resolve
              })
            } else {
              state.message = ''
              state.plan = null
              state.report = {
                root,
                available: 1,
                unavailable: ['8'],
                fingerprint: 'verified-pack',
              }
            }
          }
          return { ...state }
        },
      },
    })
  })
  await page.goto('/')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const region = page.getByRole('combobox', { name: 'Region' })
  await expect(region).toHaveValue('global,jp')
  await region.selectOption('jp')
  const actions = () => page.evaluate(() => sessionStorage.getItem('actions'))
  expect(await actions()).toBeNull()
  await button('Preview download').click()
  await expect(page.getByText(/130 MiB/)).toBeVisible()
  await region.selectOption('global')
  await expect(button('Download 2 items')).toHaveCount(0)
  await region.selectOption('jp')
  await button('Download 2 items').click()
  await expect(page.getByRole('progressbar')).toBeVisible()
  await expect(button('Migrate cafes')).toBeDisabled()
  await button('Cancel').click()
  await expect(page.getByText('Cancelled.')).toBeVisible()
  await button('Download 2 items').click()
  await expect(page.getByText(/1 usable · 1 unavailable/)).toBeVisible()
  await expect(page.getByText('Unavailable IDs · 8')).toBeVisible()
  await button('Use downloaded assets').click()
  await expect(page.getByText(/could not be verified/)).toBeVisible()
  expect(await actions()).toBe('preview download cancel download stage ')
  await button('Use downloaded assets').click()
  await expect.poll(actions).toBe('preview download cancel download stage stage adopt')
})
