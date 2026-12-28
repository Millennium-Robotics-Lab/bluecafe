import { Sync } from './Sync'
import { matchesDownload, type DownloadReport } from './download'
import { desktop } from './transport'
import { DesktopSettings } from './Desktop'
import { useEffect, useState } from 'react'
import { Slider } from 'radix-ui'
import { ArrowUp, FolderPlus, FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import { useEditor, set, api, adopt, type Packs, run, panel } from './state'
import { Scroll, Toggle, Btn } from './ui'
export function Assets({ onSetupBusy }: { onSetupBusy?: (busy: boolean) => void }) {
  const { packs, session } = useEditor()
  const [paths, edit] = useState(packs.sources.map((s) => s.root))
  const [download, remember] = useState<DownloadReport>()
  const [staged, stage] = useState<Packs>()
  const [status, tell] = useState('')
  const [verifying, busy] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const working = verifying || downloading
  useEffect(() => {
    onSetupBusy?.(working)
  }, [working, onSetupBusy])
  const firstPack = desktop && !session && !packs.sources.length
  const [query, search] = useState('')
  function change(next: string[], report?: DownloadReport) {
    if (report) remember(report)
    else if (download && !next.includes(download.root)) remember(undefined)
    edit(next)
    stage(undefined)
    tell('')
  }
  async function choose(index: number) {
    if (!desktop) {
      change([...paths, ''])
      return
    }
    const folder = await api<string | null>('packs/choose', 'POST')
    if (folder) {
      const next = [...paths]
      next[index] = folder
      change(next)
    }
  }
  async function applyFirstPack(candidate: Packs) {
    await api('packs/adopt', 'POST', { stageId: candidate.stageId })
    location.reload()
  }
  async function checkFolders(roots: string[], report?: DownloadReport) {
    const candidate = await api<Packs>('packs/stage', 'POST', { roots })
    if (report && !matchesDownload(candidate, report))
      throw Error('Some downloaded items could not be verified. Check the files and retry.')
    return candidate
  }
  async function applyDownload(report: DownloadReport) {
    await applyFirstPack(await checkFolders([report.root], report))
  }
  async function verify() {
    busy(true)
    tell('Reading catalogs and checking file hashes…')
    try {
      const candidate = await checkFolders(paths, download)
      const check = session?.previewCatalog(candidate.catalog)
      if (check && !check.success) throw Error(check.message)
      if (!candidate.catalog.items.length) throw Error('No catalog entries. Choose a prepared pack.')
      stage(candidate)
      edit(candidate.sources.map((s) => s.root))
      const changed = candidate.sources.some((s) =>
        packs.sources.some((p) => p.sourceId === s.sourceId && p.fingerprint !== s.fingerprint),
      )
      const available = candidate.catalog.items.filter((i) => i.available).length
      tell(
        'Verified ' +
          candidate.catalog.items.length +
          ' items. ' +
          available +
          ' available. ' +
          (changed ? 'Files changed since the last scan. ' : '') +
          'Apply to use these folders.',
      )
    } catch (e) {
      stage(undefined)
      tell(String(e))
    } finally {
      busy(false)
    }
  }
  async function discover() {
    busy(true)
    tell('Checking for new furniture IDs…')
    try {
      const result = await api<{ newGlobal: string[]; newJP: string[] }>('discover', 'POST', {})
      const known = new Set(packs.catalog.items.map((i) => i.id))
      const count = (ids: string[]) => ids.filter((id) => !known.has(id)).length
      tell(
        'New IDs across all folders · Global ' + count(result.newGlobal) + ' · JP ' + count(result.newJP),
      )
    } catch (e) {
      tell(String(e))
    } finally {
      busy(false)
    }
  }
  const preview = staged ?? packs
  const unavailable = staged?.catalog.items.filter((item) => !item.available)
  const matches = preview.catalog.items.filter((i) =>
    query
      ? i.id.includes(query) || i.name.toLowerCase().includes(query.toLowerCase())
      : i.sourceIds!.length > 1 || !i.available || i.animationPath,
  )
  return (
    <Scroll>
      <div className="detail">
        {firstPack && !paths.length && (
          <Sync paths={paths} change={change} onFirstPack={applyDownload} onBusy={setDownloading} />
        )}
        <section>
          <h3>{firstPack ? 'Use existing assets' : 'Prepared pack folders'}</h3>
          {!packs.sources.length ? (
            <p>
              Choose the folder that contains <strong>catalog.json</strong>, then select{' '}
              <strong>Verify files</strong> and <strong>Apply folders</strong>. Keep the folder in place
              after setup.
            </p>
          ) : (
            <p>
              Equivalent items use the most complete source. Earlier folders break ties. Conflicting
              definitions block the change.
            </p>
          )}
          {paths.map((path, n) => {
            const source = preview.sources.find((s) => s.root === path)
            return (
              <div className="source" key={n}>
                <div className="row">
                  <b>
                    {n + 1} · {source?.region || 'Folder'} {source?.gameVersion}
                  </b>
                  <div className="flex">
                    {desktop && (
                      <Btn label="Relink" disabled={working} onClick={() => void run(() => choose(n))}>
                        <FolderOpen />
                      </Btn>
                    )}
                    <Btn
                      label="Move up"
                      disabled={!n || working}
                      onClick={() => {
                        const next = [...paths]
                        next.splice(n, 1)
                        next.splice(n - 1, 0, path)
                        change(next)
                      }}
                    >
                      <ArrowUp />
                    </Btn>
                    <Btn
                      label="Remove folder"
                      disabled={(!firstPack && paths.length < 2) || working}
                      onClick={() => change(paths.filter((_, i) => i !== n))}
                    >
                      <Trash2 />
                    </Btn>
                  </div>
                </div>
                <input
                  aria-label={'Pack folder ' + (n + 1)}
                  value={path}
                  readOnly={desktop}
                  title={path}
                  disabled={working}
                  onChange={(e) => change(paths.map((p, i) => (i === n ? e.target.value : p)))}
                  placeholder="Prepared pack path"
                />
                {source && (
                  <p>
                    {source.available
                      ? source.availableCount +
                        ' / ' +
                        source.itemCount +
                        ' available · ' +
                        source.animationCount +
                        ' animated'
                      : source.error || 'Unavailable'}
                  </p>
                )}
              </div>
            )
          })}
          <div className="pair">
            <button disabled={working} onClick={() => void run(() => choose(paths.length))}>
              <FolderPlus />
              {desktop && !paths.length ? 'Choose prepared folder' : 'Add folder'}
            </button>
            <button onClick={verify} disabled={working || !paths.length || paths.some((p) => !p.trim())}>
              Verify files
            </button>
          </div>
          <p role="status">{status}</p>
          {unavailable && unavailable.length > 0 && (
            <details>
              <summary>{unavailable.length} unavailable items in these folders</summary>
              <p>{unavailable.map((item) => item.id).join(', ')}</p>
            </details>
          )}
          {staged && (
            <button
              className="control primary"
              disabled={working}
              onClick={async () => {
                busy(true)
                try {
                  if (!session) {
                    await applyFirstPack(staged)
                    return
                  }
                  await adopt(staged)
                  remember(undefined)
                  stage(undefined)
                  tell('Folders applied.')
                } catch (e) {
                  tell(String(e))
                } finally {
                  busy(false)
                }
              }}
            >
              Apply folders
            </button>
          )}
        </section>
        {desktop && !firstPack && <Sync paths={paths} change={change} onBusy={setDownloading} />}
        {!desktop && (
          <section>
            <h3>Asset sync</h3>
            <button
              className="control"
              onClick={discover}
              disabled={working || !packs.sources.some((s) => s.available)}
            >
              <RefreshCw />
              Check for new furniture
            </button>
            <p>Discovery compares IDs only. Verify files to check local content.</p>
          </section>
        )}
        {!!preview.catalog.items.length && (
          <section>
            <h3>Source details</h3>
            <input
              placeholder="Furniture name or ID"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <p>
              {query ? 'Matching items' : 'Shared, animated or unavailable items'} · {matches.length}
            </p>
            {matches.slice(0, 50).map((i) => (
              <p key={i.id}>
                <b>
                  {i.id} · {i.name}
                </b>
                <br />
                Folder {preview.sources.findIndex((s) => s.sourceId === i.ownerSourceId) + 1} ·{' '}
                {i.available ? 'Available' : 'Unavailable'} · Animation {i.animationStatus}
                {i.sourceIds!.length > 1 ? ' · ' + i.sourceIds!.length + ' sources' : ''}
                <br />
                {i.diagnostics?.join(' ')}
                {i.animationReason}
              </p>
            ))}
          </section>
        )}
      </div>
    </Scroll>
  )
}
export function Settings() {
  const { recovery, tips, grid, paused, guides, packs, pixelRatio } = useEditor()
  return (
    <Scroll>
      <div className="detail">
        {desktop && <DesktopSettings />}
        <section>
          <h3>Workspace</h3>
          <Toggle label="Shortcut card" on={tips} change={(tips) => set({ tips })} />
          <Toggle label="Grid" on={grid} change={(grid) => set({ grid })} />
          <Toggle label="Alignment guides" on={guides} change={(guides) => set({ guides })} />
          <Toggle label="Play animations" on={!paused} change={(v) => set({ paused: !v })} />
          <div className="row">
            Pixel ratio limit <output>{pixelRatio}×</output>
          </div>
          <Slider.Root
            className="resolution"
            min={1}
            max={2}
            step={0.25}
            value={[pixelRatio]}
            onValueChange={([pixelRatio]) => set({ pixelRatio })}
          >
            <Slider.Track>
              <Slider.Range />
            </Slider.Track>
            <Slider.Thumb aria-label="Pixel ratio limit" />
          </Slider.Root>
        </section>
        <section>
          <h3>Recovery</h3>
          <p>
            {recovery
              ? 'Automatic recovery is paused until you review the previous document.'
              : 'Unsaved changes are kept separately from saved cafes.'}
          </p>
          {recovery && (
            <button className="control" onClick={() => set({ dialog: 'recovery' })}>
              Review recovery
            </button>
          )}
        </section>
        <section>
          <h3>Local files</h3>
          <button className="control" onClick={() => panel('Assets')}>
            <FolderOpen />
            Manage {packs.sources.length} pack folders
          </button>
          <p>Catalog fingerprint</p>
          <small className="hash">{packs.fingerprint}</small>
        </section>
      </div>
    </Scroll>
  )
}
