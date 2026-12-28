import { useState } from 'react'
import { Guide } from './Guide'
import { useShallow } from 'zustand/react/shallow'
import { createRoot } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import '@fontsource-variable/inter'
import './style.css'
import { boot, set, useEditor, get, run, api, notify } from './state'
import { connect } from './agent'
import { App } from './App'
import { desktop } from './transport'
import { Assets } from './Assets'
import { initUpdates, Migration, reviewMigration, StartupHeader, watchClose } from './Desktop'

function Root() {
  const [settingUp, setWorking] = useState(false)
  const guide = useEditor((s) => s.dialog === 'guide')
  const { ready, error, profiles, startupError, toast } = useEditor(
    useShallow(({ ready, error, profiles, startupError, toast }) => ({
      ready,
      error,
      profiles,
      startupError,
      toast,
    })),
  )
  if (ready && !error) return <App />
  return (
    <main className="start">
      <StartupHeader />
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button
            onClick={() => void run(() => navigator.clipboard.writeText(error + '\n' + navigator.userAgent))}
          >
            Copy diagnostics
          </button>
          <button onClick={() => location.reload()}>Try again</button>
        </>
      ) : profiles ? (
        <Migration profiles={profiles} close={() => set({ profiles: undefined })} />
      ) : startupError ? (
        <>
          <p>{startupError}</p>
          {guide && <Guide setup close={() => set({ dialog: undefined })} />}
          <div className="setup float">
            <Assets onSetupBusy={setWorking} />
          </div>
          <div className="setup-actions">
            <button onClick={() => set({ dialog: 'guide' })}>How do I get started?</button>
            <button disabled={settingUp} onClick={() => void run(reviewMigration)}>Migrate cafes</button>
            <button onClick={() => void run(() => api('reveal', 'POST'))}>Show library folder</button>
          </div>
        </>
      ) : (
        <p>Checking the local catalog…</p>
      )}
      {desktop && error && (
        <button onClick={() => void run(() => api('reveal', 'POST'))}>Show library folder</button>
      )}
      {toast && <p role="status">{toast}</p>}
    </main>
  )
}
createRoot(document.getElementById('root')!).render(
  <Tooltip.Provider delayDuration={360}>
    <Root />
  </Tooltip.Provider>,
)
boot()
  .then(async () => {
    if (!get().ready) return
    if (desktop) {
      await watchClose()
      void run(initUpdates)
      const message = sessionStorage.getItem('migration')
      if (message) {
        notify(message)
        sessionStorage.removeItem('migration')
      }
    }
    connect()
  })
  .catch((e) => set({ error: String(e) }))
if (!desktop)
  window.addEventListener('beforeunload', (e) => {
    if (get().session?.isDirty) {
      e.preventDefault()
      e.returnValue = true
    }
  })
