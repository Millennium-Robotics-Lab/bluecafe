import { expect, it } from 'vitest'
import { matchesDownload, type DownloadReport } from './download'
import type { Packs } from './state'

const report: DownloadReport = {
  root: 'download',
  available: 1,
  unavailable: ['8', '9'],
  fingerprint: 'test',
  animationStatuses: {},
}

function stage(ids = ['9', '8'], usable = 1) {
  return {
    sources: [
      { root: 'old', sourceId: 'old', available: true, availableCount: 1 },
      { root: 'download', sourceId: 'new', available: true, availableCount: usable },
    ],
    catalog: {
      items: [
        { id: '101', available: true, sourceIds: ['old'] },
        { id: '102', available: false, sourceIds: ['old'] },
        { id: '7', available: true, sourceIds: ['new'] },
        ...ids.map((id) => ({ id, available: false, sourceIds: ['new'] })),
      ],
    },
  } as Packs
}

it('compares only the downloaded pack in a combined catalog', () => {
  expect(matchesDownload(stage(), report)).toBe(true)
  expect(matchesDownload(stage([]), { ...report, unavailable: [] })).toBe(true)
})

it('requires the exact missing IDs and usable count before adoption', () => {
  for (const ids of [['9'], ['9', '9'], ['8', '10'], ['8', '9', '10']])
    expect(matchesDownload(stage(ids), report)).toBe(false)
  expect(matchesDownload(stage(undefined, 2), report)).toBe(false)
  expect(matchesDownload(stage(), { ...report, available: 2 })).toBe(false)
  expect(matchesDownload(stage(), { ...report, root: 'wrong' })).toBe(false)
})
