import { Guide } from './Guide'
import { desktop } from './transport'
import { Command } from 'cmdk'
import { Search } from 'lucide-react'
import { Modal } from './ui'
import {
  get,
  useEditor,
  set,
  save,
  run,
  restore,
  relinkRecovery,
  discardRecovery,
  exportLayout,
  panel,
  newCafe,
  viewport,
  apply,
  select,
} from './state'
export function Dialogs() {
  const { dialog, pending, recovery, layout, session } = useEditor()
  const close = () => set({ dialog: undefined, pending: undefined })
  if (dialog === 'recovery' && recovery)
    return (
      <Modal title="Recover a cafe" close={close}>
        <p>
          Unsaved changes are available for <strong>{recovery.layout.name}</strong>. Choosing Later pauses
          automatic recovery until you review it in Settings.
        </p>
        {recovery.externalPath && <p>Original file · {recovery.externalPath}</p>}
        {desktop && recovery.externalPath && (
          <button onClick={() => void run(relinkRecovery)}>Select original file and restore</button>
        )}
        <div className="pair">
          <button className="warn" onClick={() => void run(discardRecovery)}>
            Discard
          </button>
          <button onClick={close}>Later</button>
          <button className="primary" onClick={() => restore()}>
            {recovery.externalPath ? 'Restore copy' : 'Restore'}
          </button>
        </div>
      </Modal>
    )
  if (dialog === 'replace' && pending)
    return (
      <Modal title="Save changes?" close={close}>
        <p>
          Save changes to <strong>{layout.name}</strong> before continuing.
        </p>
        <div className="pair">
          <button onClick={close}>Cancel</button>
          <button
            className="warn"
            onClick={() => {
              close()
              pending()
            }}
          >
            Discard
          </button>
          <button
            className="primary"
            onClick={() =>
              void run(async () => {
                await save()
                if (!session.isDirty) {
                  close()
                  pending()
                }
              })
            }
          >
            Save
          </button>
        </div>
      </Modal>
    )
  if (dialog === 'guide') return <Guide close={close} />
  if (dialog !== 'palette') return null
  const commands: Record<string, () => unknown> = {
    'New cafe': newCafe,
    'BlueCafe guide': () => set({ dialog: 'guide' }),
    'Save cafe': () => run(save),
    'Export layout': () => exportLayout(),
    Furnish: () => panel('Furnish'),
    'Rooms and areas': () => panel('Rooms'),
    Presets: () => panel('Presets'),
    'Assets and packs': () => panel('Assets'),
    Settings: () => panel('Settings'),
    'Fit room': () => viewport.current?.fit(),
    'Top-down view': () => viewport.current?.overhead(),
    'Split view': () => set({ view: 'Split' }),
    Walkthrough: () => {
      select()
      set({ walk: true, view: '3D' })
    },
    Snapshot: () => {
      select()
      set({ snapshot: true, view: '3D' })
    },
    'Toggle grid': () => set({ grid: !get().grid }),
    Undo: () => apply(session.undo()),
    Redo: () => apply(session.redo()),
  }
  return (
    <Modal title="Commands" close={close}>
      <Command>
        <div className="search">
          <Search />
          <Command.Input autoFocus placeholder="Search commands…" />
        </div>
        <Command.List>
          <Command.Empty>No matching command</Command.Empty>
          {Object.entries(commands).map(([label, fn]) => (
            <Command.Item
              key={label}
              onSelect={() => {
                close()
                fn()
              }}
            >
              {label}
            </Command.Item>
          ))}
        </Command.List>
      </Command>
    </Modal>
  )
}
