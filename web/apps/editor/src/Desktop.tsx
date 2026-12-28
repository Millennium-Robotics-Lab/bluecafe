import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { readLayout } from '@bluecafe/core'
import { Coffee, FolderOpen, RefreshCw } from 'lucide-react'
import {
  api,
  changeLibrary,
  finishDocument,
  get,
  notify,
  pauseRecovery,
  protect,
  run,
  scheduleRecovery,
  set,
  useEditor,
  type Profile,
} from './state'
import { Modal, Toggle } from './ui'

export async function watchClose() {
  const win = getCurrentWindow()
  await win.onCloseRequested((event) => {
    event.preventDefault()
    if (get().busy) return notify('Wait for the current operation to finish.')
    if (get().dialog === 'replace') return
    protect(
      () =>
        void run(async () => {
          set({ busy: 'Closing…' })
          try {
            await finishDocument()
            await win.destroy()
          } finally {
            set({ busy: undefined })
          }
        }),
    )
  })
}

export function Migration({ profiles, close }: { profiles: Profile[]; close: () => void }) {
  const [selected, choose] = useState(0)
  const [error, fail] = useState('')
  const [working, busy] = useState(false)
  const profile = profiles[selected] ?? profiles[0]
  async function action(work: () => Promise<void>) {
    busy(true)
    fail('')
    try {
      await work()
    } catch (e) {
      fail(String(e))
    } finally {
      busy(false)
    }
  }
  function later() {
    if (working) return
    if (get().ready) close()
    else
      void action(async () => {
        await api('settings', 'PATCH', { migrationDeferred: true })
        location.reload()
      })
  }
  async function migrate() {
    for (const record of [...profile.cafes, profile.recovery, profile.previousRecovery]) {
      if (record) readLayout(record.layout)
    }
    // The Rust service repeats the scan and compares it with this exact preview.
    const result = await api<{ copied: number; skipped: number }>('migration', 'POST', {
      profileId: profile.profileId,
    })
    await finishIfRunning()
    sessionStorage.setItem(
      'migration',
      'Copied ' + result.copied + ' cafes. Skipped ' + result.skipped + ' records.',
    )
    location.reload()
  }
  async function finishIfRunning() {
    if (get().ready) await finishDocument()
  }
  return (
    <Modal title="Bring your cafes to BlueCafe" close={later}>
      <p>
        Copy your saved cafes and recovery into this app. The original files stay in place. BlueCafe reads
        packs from their current folders.
      </p>
      {profiles.length > 1 && (
        <select
          aria-label="Source profile"
          value={selected}
          disabled={working}
          onChange={(e) => choose(Number(e.target.value))}
        >
          {profiles.map((p, i) => (
            <option value={i} key={p.profileId}>
              {p.label} · {p.cafes.length} cafes
            </option>
          ))}
        </select>
      )}
      {profile && (
        <div className="transfer">
          <strong>{profile.label}</strong>
          <p>{profile.root}</p>
          {profile.cafeStoragePath && <p>Library · {profile.cafeStoragePath}</p>}
          <p>
            {profile.cafes.length} to copy · {profile.skipped} already copied
            {profile.recovery ? ' · Unsaved work found' : ''}
          </p>
          {profile.cafes.map((c) => (
            <p key={c.cafeId}>
              {c.name}
              {c.cafeId === profile.defaultCafeId ? ' · Startup' : ''}
            </p>
          ))}
          {profile.packRoots.map((root) => (
            <p key={root}>Pack · {root}</p>
          ))}
          {profile.issues.map((issue, i) => (
            <p className="warn" key={i}>
              {issue}
            </p>
          ))}
        </div>
      )}
      <button
        disabled={working}
        onClick={() =>
          void action(async () => {
            const next = await api<Profile[] | null>('migration/choose', 'POST')
            if (next) {
              choose(0)
              set({ profiles: next })
            }
          })
        }
      >
        <FolderOpen /> Choose profile folder
      </button>
      {error && (
        <p role="alert" className="warn">
          {error}
        </p>
      )}
      <div className="pair">
        <button disabled={working} onClick={later}>
          Later
        </button>
        <button
          className="primary"
          disabled={!profile || profile.blocked || working}
          onClick={() => void action(migrate)}
        >
          {working ? 'Working…' : 'Migrate'}
        </button>
      </div>
    </Modal>
  )
}

export function StartupHeader() {
  return (
    <div className="row">
      <Coffee className="logo" />
      <h1>BlueCafe</h1>
    </div>
  )
}

export async function reviewMigration() {
  const profiles = await api<Profile[]>('migration')
  set({ profiles })
}

export function DesktopSettings() {
  const { libraryIssues, bound } = useEditor()
  return (
    <>
      <section>
        <h3>Cafe files</h3>
        {bound && <p>Save destination · {bound.path}</p>}
        <button className="control" onClick={() => void run(() => api('reveal', 'POST'))}>
          <FolderOpen /> Show library folder
        </button>
        <button className="control" onClick={() => void run(changeLibrary)}>
          Change library folder
        </button>
        <p>Changing folders leaves the open cafe linked to its current file.</p>
        <button className="control" onClick={() => protect(() => void run(reviewMigration))}>
          Migrate cafes
        </button>
        {libraryIssues.map((issue) => (
          <p key={issue} className="warn">
            {issue}
          </p>
        ))}
      </section>
      <About />
    </>
  )
}

interface Update {
  version: string
  notes?: string
}
export const useUpdates = create(() => ({
  update: null as Update | null,
  message: '',
  checking: false,
  configured: false,
}))
async function refresh(background = false) {
  if (useUpdates.getState().checking) return
  useUpdates.setState({ checking: true, message: 'Checking for updates…' })
  try {
    const update = await invoke<Update | null>('check_update')
    useUpdates.setState({ update, message: update ? '' : 'BlueCafe is up to date.' })
    if (background && update) notify('BlueCafe ' + update.version + ' is available in Settings.')
  } catch (e) {
    useUpdates.setState({ message: String(e) })
  } finally {
    useUpdates.setState({ checking: false })
  }
}
export async function initUpdates() {
  const configured = await invoke<boolean>('updates_configured')
  useUpdates.setState({ configured })
  if (configured && get().autoCheck) await refresh(true)
}
function About() {
  const [version, installed] = useState('')
  const { update, message, checking, configured } = useUpdates()
  const autoCheck = useEditor((s) => s.autoCheck)
  useEffect(() => {
    void getVersion()
      .then(installed)
      .catch((e) => notify(String(e)))
  }, [])
  async function install() {
    if (!update || get().busy) return
    if (get().recovery) throw Error('Review the pending recovery before installing an update.')
    set({ busy: 'Preparing update…' })
    let stop: (() => void) | undefined
    try {
      // Drain queued writes before handing the current revision to the installer.
      await pauseRecovery()
      stop = await listen<{ received: number; total?: number }>('update-progress', ({ payload }) => {
        const progress = payload.total
          ? Math.floor((100 * payload.received) / payload.total) + '%'
          : (payload.received / 1048576).toFixed(1) + ' MiB'
        set({ busy: 'Downloading BlueCafe ' + update.version + ' · ' + progress })
      })
      await invoke('install_update', {
        version: update.version,
        documentId: get().documentId,
        revision: get().session.revision,
      })
    } catch (e) {
      set({ busy: undefined })
      if (get().session.isDirty) scheduleRecovery()
      useUpdates.setState({ update: null, message: String(e) })
    } finally {
      stop?.()
    }
  }
  return (
    <section>
      <div className="row">
        <h3>About</h3>
        <span>BlueCafe {version}</span>
      </div>
      {update ? (
        <>
          <b>Version {update.version} available</b>
          <p className="notes">{update.notes}</p>
          <button
            className="primary control"
            onClick={() => (get().recovery ? set({ dialog: 'recovery' }) : protect(() => void run(install)))}
          >
            Update and restart
          </button>
          <button className="control" onClick={() => useUpdates.setState({ update: null })}>
            Later
          </button>
        </>
      ) : (
        <button className="control" disabled={checking || !configured} onClick={() => void refresh()}>
          <RefreshCw />
          Check for updates
        </button>
      )}
      {!configured && (
        <p>This version uses manual updates. Save your work and close BlueCafe before installing a newer version.</p>
      )}
      {message && <p role="status">{message}</p>}
      {configured && (
        <Toggle label="Check at startup" on={autoCheck} change={(autoCheck) => set({ autoCheck })} />
      )}
    </section>
  )
}
