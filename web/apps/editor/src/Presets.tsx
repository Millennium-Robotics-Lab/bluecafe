import { desktop } from './transport'
import { useState, useEffect, useRef } from 'react'
import { Tabs, DropdownMenu } from 'radix-ui'
import { Plus, Download, Upload, Ellipsis, Star, Copy, Pencil, Trash2 } from 'lucide-react'
import { type Layout } from '@bluecafe/core'
import {
  get,
  useEditor,
  set,
  newCafe,
  chooseFile,
  api,
  run,
  open,
  protect,
  loadLibrary,
  deleteCafe,
  exportLayout,
  importFile,
  apply,
  scheduleRecovery,
  type Cafe,
} from './state'
import { thumbnail, thumbnailRenderer } from './engine'
import { Modal, Scroll } from './ui'

export function Import() {
  const ref = useRef<HTMLInputElement>(null)
  if (desktop)
    return (
      <button onClick={() => void run(() => chooseFile(false))}>
        <Upload />
        Import
      </button>
    )
  return (
    <>
      <input
        ref={ref}
        hidden
        type="file"
        accept=".json"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void run(() => importFile(file))
          e.target.value = ''
        }}
      />
      <button onClick={() => ref.current?.click()}>
        <Upload />
        Import
      </button>
    </>
  )
}
export function Presets() {
  const { cafes, examples, startup, packs, startupError, libraryIssues } = useEditor()
  const [tab, switchTo] = useState('My cafes')
  const [query, filter] = useState('')
  const [images, update] = useState<Record<string, string>>({})
  const [modal, show] = useState<{ record: Cafe; action: 'Delete' | 'Rename' }>()
  const [name, type] = useState('')
  const records = tab === 'Examples' ? examples : cafes
  useEffect(() => {
    let stop = false
    const gl = thumbnailRenderer()
    update({})
    async function render() {
      try {
        for (const record of records) {
          if (stop) break
          const id = 'id' in record ? record.id : record.cafeId
          const src = await thumbnail(record.layout, packs.catalog, gl).catch(() => 'unavailable')
          if (!stop) update((map) => ({ ...map, [id]: src }))
        }
      } finally {
        gl.dispose()
        gl.forceContextLoss()
      }
    }
    void render()
    return () => {
      stop = true
    }
  }, [records, packs])
  function start(c: Cafe, action: 'Rename' | 'Delete') {
    type(action === 'Rename' ? c.name : '')
    show({ record: c, action })
  }
  async function submit() {
    if (!modal) return
    const { record, action } = modal
    if (action === 'Delete') await deleteCafe(record, name)
    else {
      const saved = await api<Cafe>('cafes/' + record.cafeId, 'PATCH', { name })
      if (get().cafeId === record.cafeId) {
        const { session, layout } = get(),
          dirty = session.isDirty
        apply(session.replace({ ...layout, name: saved.name }))
        if (!dirty) {
          session.markSaved()
          set({ layout: session.layout })
          scheduleRecovery()
        }
      }
      await loadLibrary()
    }
    show(undefined)
  }
  function copy(layout: Layout) {
    let name = layout.name + ' copy',
      n = 2
    while (cafes.some((c) => c.name === name)) name = layout.name + ' copy ' + n++
    protect(() => open({ ...layout, name }))
  }
  return (
    <>
      {startupError && <p className="warn inset">{startupError}</p>}
      {libraryIssues.length > 0 && (
        <p className="warn inset">{libraryIssues.length} library files could not be read. See Settings.</p>
      )}
      <div className="pair inset">
        <button onClick={newCafe}>
          <Plus />
          New cafe
        </button>
        <Import />
      </div>
      <Tabs.Root value={tab} onValueChange={switchTo}>
        <Tabs.List className="tabs">
          {['My cafes', 'Examples'].map((t) => (
            <Tabs.Trigger key={t} value={t}>
              {t}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
      </Tabs.Root>
      <input
        className="inset"
        placeholder="Search presets"
        aria-label="Search presets"
        type="search"
        value={query}
        onChange={(e) => filter(e.target.value)}
      />
      <Scroll>
        <div className="presets">
          {records
            .filter((r) => r.name.toLowerCase().includes(query.toLowerCase()))
            .map((record) => {
              const cafe = 'cafeId' in record ? record : undefined,
                id = 'id' in record ? record.id : record.cafeId
              const src = images[id],
                load = () => protect(() => open(record.layout, cafe?.cafeId))
              return (
                <article key={id}>
                  <button className="preset" aria-label={'Open ' + record.name} onClick={load}>
                    {src && src !== 'unavailable' ? (
                      <img src={src} alt="" />
                    ) : (
                      <span>{src ? 'Preview unavailable' : 'Rendering preview…'}</span>
                    )}
                  </button>
                  <div className="row">
                    <button className="name" onClick={load}>
                      {record.name}
                    </button>
                    {id === startup && <Star className="lit" />}
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger className="btn" aria-label={'Actions for ' + record.name}>
                        <Ellipsis />
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content className="menu float" align="end" collisionPadding={10}>
                          <DropdownMenu.Item onSelect={() => copy(record.layout)}>
                            <Copy />
                            Duplicate
                          </DropdownMenu.Item>
                          <DropdownMenu.Item onSelect={() => exportLayout(record.layout)}>
                            <Download />
                            Export layout
                          </DropdownMenu.Item>
                          {cafe && (
                            <>
                              {desktop && (
                                <DropdownMenu.Item
                                  onSelect={() => void run(() => api('reveal', 'POST', { cafeId: id }))}
                                >
                                  Show in folder
                                </DropdownMenu.Item>
                              )}
                              <DropdownMenu.Item onSelect={() => start(cafe, 'Rename')}>
                                <Pencil />
                                Rename
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                onSelect={() =>
                                  void run(async () => {
                                    await api('settings', 'PATCH', { defaultCafeId: id })
                                    await loadLibrary()
                                  })
                                }
                              >
                                <Star />
                                Set as startup
                              </DropdownMenu.Item>
                              <DropdownMenu.Item className="warn" onSelect={() => start(cafe, 'Delete')}>
                                <Trash2 />
                                Delete cafe
                              </DropdownMenu.Item>
                            </>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </div>
                  <small>
                    {+record.layout.room.width.toFixed(2)} × {+record.layout.room.depth.toFixed(2)} m ·{' '}
                    {record.layout.instances.length} items
                  </small>
                </article>
              )
            })}
          {!records.length && <p>No saved cafes yet.</p>}
        </div>
      </Scroll>
      {modal && (
        <Modal title={modal.action + ' cafe'} close={() => show(undefined)}>
          {modal.action === 'Delete' && (
            <p>
              Type <strong>{modal.record.name}</strong> to delete this saved cafe. Open work stays in the
              editor as an unsaved copy.
            </p>
          )}
          <input
            autoFocus
            aria-label="Cafe name confirmation"
            value={name}
            onChange={(e) => type(e.target.value)}
          />
          <div className="pair">
            <button onClick={() => show(undefined)}>Cancel</button>
            <button
              className={modal.action === 'Delete' ? 'danger' : 'primary'}
              disabled={!name.trim() || (modal.action === 'Delete' && name !== modal.record.name)}
              onClick={() => void run(submit)}
            >
              {modal.action}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
