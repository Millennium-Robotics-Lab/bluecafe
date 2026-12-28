import { useEffect, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import { api, desktop } from './transport'
import { useEditor } from './state'
import type { DownloadReport } from './download'

interface Snapshot {
  running: boolean
  message: string
  folder: string
  plan?: {
    id: string
    region: string
    fingerprint: string
    ids: string[]
    estimateMiB: number
    unavailable: number
  }
  report?: DownloadReport
}

function DownloadSummary({ report }: { report: DownloadReport }) {
  return (
    <div role="status">
      <p>
        Verified pack · {report.available} usable · {report.unavailable.length} unavailable
      </p>
      {report.unavailable.length > 0 && <p>Unavailable IDs · {report.unavailable.join(', ')}</p>}
    </div>
  )
}

const request = (action: string, options = {}) =>
  api<Snapshot | null>('sync', 'POST', { action, ...options })

interface SyncProps {
  paths: string[]
  change: (next: string[], report?: DownloadReport) => void
  onFirstPack?: (report: DownloadReport) => Promise<void>
  onBusy: (busy: boolean) => void
}

export function Sync({ paths, change, onFirstPack, onBusy }: SyncProps) {
  const packs = useEditor((state) => state.packs)
  const [snapshot, update] = useState<Snapshot | null>(null)
  const [error, showError] = useState('')
  const [pending, wait] = useState(false)
  const [opening, open] = useState(false)
  const [region, choose] = useState('global,jp')
  const running = pending || !!snapshot?.running
  useEffect(() => {
    onBusy(running || opening)
  }, [running, opening, onBusy])
  useEffect(() => {
    if (!desktop) return
    let closed = false
    let timer: number
    async function refresh() {
      try {
        const result = await request('status')
        if (closed) return
        update(result)
        if (result?.running || running) timer = window.setTimeout(refresh, 900)
      } catch (e) {
        if (!closed) {
          showError(String(e))
          if (running) timer = window.setTimeout(refresh, 900)
        }
      }
    }
    void refresh()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [running])

  if (!snapshot) return error ? <p role="alert">{error}</p> : null
  const { plan, report, message, folder } = snapshot
  const applied =
    paths.length === packs.sources.length && paths.every((root, i) => root === packs.sources[i].root)
  const current = plan?.region === region && plan.fingerprint === packs.fingerprint && applied
  async function act(action: 'preview' | 'download' | 'cancel') {
    showError('')
    if (action !== 'cancel') wait(true)
    try {
      update(await request(action, { region, planId: plan?.id, roots: paths }))
    } catch (e) {
      showError(String(e))
    } finally {
      if (action !== 'cancel') wait(false)
    }
  }
  async function usePack() {
    if (!report || !onFirstPack) return
    showError('')
    open(true)
    try {
      await onFirstPack(report)
    } catch (e) {
      showError(String(e))
    } finally {
      open(false)
    }
  }

  const first = !!onFirstPack
  const ready = first && !!report && !running
  return (
    <section className="download">
      <h3>Download assets</h3>
      {ready ? (
        <>
          <DownloadSummary report={report} />
          {opening && <p role="status">Checking files and opening your cafe…</p>}
          <button className="control primary" disabled={opening} onClick={() => void usePack()}>
            Use downloaded assets
          </button>
          {error && (
            <button className="control" disabled={opening} onClick={() => void act('preview')}>
              Refresh preview
            </button>
          )}
        </>
      ) : (
        <>
          <p>
            {first
              ? 'Choose a region to preview available furniture and the space it needs. You can use it offline after setup.'
              : 'Check for new furniture across your folders. Downloads go into a separate folder.'}
          </p>
          <label className="row">
            Region
            <select value={region} disabled={running} onChange={(e) => choose(e.target.value)}>
              <option value="global,jp">Global and JP</option>
              <option value="global">Global</option>
              <option value="jp">JP</option>
            </select>
          </label>
          {!applied && <p>Verify and apply your folder changes before checking for new furniture.</p>}
          {running ? (
            <>
              <progress aria-label="Asset operation" className="w-full" />
              <button className="control" onClick={() => void act('cancel')}>
                Cancel
              </button>
            </>
          ) : (
            <>
              {current && plan && (
                <>
                  <p>
                    {plan.ids.length} new · {plan.unavailable} unavailable · About {plan.estimateMiB} MiB
                    including cache. Actual space may vary.
                  </p>
                  {plan.ids.length > 0 && (
                    <>
                      <details>
                        <summary>Review furniture IDs</summary>
                        <p>{plan.ids.join(', ')}</p>
                      </details>
                      <button className="control primary" onClick={() => void act('download')}>
                        <Download />
                        Download {plan.ids.length} {plan.ids.length === 1 ? 'item' : 'items'}
                      </button>
                    </>
                  )}
                </>
              )}
              <button
                className={first && !current ? 'control primary' : 'control'}
                disabled={!applied}
                onClick={() => void act('preview')}
              >
                <RefreshCw />
                {message || error
                  ? 'Retry check'
                  : first
                    ? current
                      ? 'Refresh preview'
                      : 'Preview download'
                    : 'Check for new furniture'}
              </button>
            </>
          )}
        </>
      )}
      {(message || error) && <p role="status">{error || message}</p>}
      <details>
        <summary>Download folder</summary>
        <p className="break-all">{report?.root || folder}</p>
      </details>
      {!first && report && !running && (
        <>
          <DownloadSummary report={report} />
          <p className="break-all">SHA-256 {report.fingerprint}</p>
          <p>
            {Object.entries(report.animationStatuses ?? {})
              .map(([key, n]) => key + ' ' + n)
              .join(' · ')}
          </p>
          {!paths.includes(report.root) && (
            <button className="control" onClick={() => change([...paths, report.root], report)}>
              Add verified folder
            </button>
          )}
          {!packs.sources.some((source) => source.root === report.root) && (
            <p>Use Verify files and Apply folders to include the download in this cafe.</p>
          )}
        </>
      )}
    </section>
  )
}
