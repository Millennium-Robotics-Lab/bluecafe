import type { Packs } from './state'

export interface DownloadReport {
  root: string
  available: number
  unavailable: string[]
  fingerprint: string
  animationStatuses: Record<string, number>
}

// A successful download may include known, unusable items. Reject any other
// difference in availability before relying on the native stage token.
export function matchesDownload(candidate: Packs, report: DownloadReport) {
  const source = candidate.sources.find((s) => s.root === report.root)
  if (!source?.available || !report.available || !Array.isArray(report.unavailable)) return false
  const expected = new Set(report.unavailable)
  if (expected.size !== report.unavailable.length || source.availableCount !== report.available)
    return false
  let usable = 0
  for (const item of candidate.catalog.items) {
    if (!item.sourceIds?.includes(source.sourceId)) continue
    if (item.available) usable++
    else if (!expected.delete(item.id)) return false
  }
  return usable === report.available && expected.size === 0
}
