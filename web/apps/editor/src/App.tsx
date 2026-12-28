import { desktop } from './transport'
import { Migration } from './Desktop'
import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  Box,
  Camera,
  ChevronDown,
  Columns2,
  Coffee,
  CircleHelp,
  Download,
  FolderOpen,
  Footprints,
  Grid3x3,
  Hand,
  Layers,
  MousePointer2,
  Move,
  Package,
  PanelLeftClose,
  Pause,
  Pencil,
  Play,
  Plus,
  Redo2,
  RotateCw,
  Save,
  Scan,
  Search,
  Settings2,
  SlidersHorizontal,
  Sofa,
  SquareDashedMousePointer,
  TriangleAlert,
  Undo2,
  VectorSquare,
  X,
  type LucideIcon,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import {
  get,
  set,
  useEditor,
  apply,
  rotate,
  duplicate,
  remove,
  rename,
  select,
  panel,
  tool,
  run,
  save,
  saveCopy,
  viewport,
  newCafe,
  chooseFile,
  exportLayout,
  download,
  type Tool,
  type Panel,
  type View,
} from './state'
import { Btn, Pop, Toggle, TextEdit } from './ui'
import { Viewport } from './Viewport'
import { Plan } from './Plan'
import { Furnish } from './Furnish'
import { Rooms, RoomInspector } from './Rooms'
import { Inspector } from './Inspector'
import { Settings, Assets } from './Assets'
import { Import, Presets } from './Presets'
import { Dialogs } from './Dialogs'

const panels: Record<Panel, LucideIcon> = {
  Furnish: Sofa,
  Rooms: VectorSquare,
  Presets: FolderOpen,
  Assets: Package,
  Settings: Settings2,
}
const tools: Record<Exclude<Tool, 'Draw area'>, LucideIcon> = {
  Select: MousePointer2,
  Move,
  Rotate: RotateCw,
  'Box select': SquareDashedMousePointer,
  Pan: Hand,
}
const views: Record<View, LucideIcon> = { '3D': Box, '2D': Grid3x3, Split: Columns2 }
function escape() {
  const { walk, snapshot, placing, tool: active, preview } = get()
  if (walk || snapshot) set({ walk: false, snapshot: false })
  else if (placing || active !== 'Select' || preview) tool('Select')
  else select()
}
function shortcuts(e: KeyboardEvent) {
  const { session, selection, dialog, snapshot, walk, placing, area, opening, busy } = get()
  if (e.defaultPrevented || dialog || busy || document.querySelector('[role=dialog],[role=menu]')) return
  if (e.target instanceof Element && e.target.closest('input,select,textarea,[contenteditable=true]'))
    return
  const key = e.key.toLowerCase()
  if (key === 'escape') {
    escape()
    return
  }
  if (walk || snapshot) return
  if (e.ctrlKey || e.metaKey) {
    if (key === 'z') apply(e.shiftKey ? session.redo() : session.undo())
    else if (key === 'y') apply(session.redo())
    else if (key === 'k') set({ dialog: 'palette' })
    else if (key === 's') void run(save)
    else if (key === 'd' && selection.length) duplicate()
    else return
    e.preventDefault()
    return
  }
  if (key === 'r' && (placing || selection.length)) rotate(e.shiftKey ? -1 : 1)
  if ((key === 'delete' || key === 'backspace') && (selection.length || area || opening)) remove()
  if (key === 'f') viewport.current?.fit()
  if (key === 'g') set({ grid: !get().grid })
  if (key === 'b') tool('Box select')
  if (key === 'v') tool('Select')
  if (key === 'm') tool('Move')
}
function Header() {
  const { session, layout, busy } = useEditor()
  return (
    <header>
      <Pop
        label="File menu"
        icon={
          <>
            <Coffee className="logo" />
            <b>BlueCafe</b>
            <ChevronDown />
          </>
        }
      >
        <button onClick={newCafe}>
          <Plus />
          New cafe
        </button>
        <button onClick={() => panel('Presets')}>
          <FolderOpen />
          Open cafe
        </button>
        {desktop && (
          <button onClick={() => void run(() => chooseFile(true))}>
            <FolderOpen />
            Open file…
          </button>
        )}
        <Import />
        <button onClick={() => void run(saveCopy)}>
          <Save />
          Save a copy
        </button>
        <button onClick={() => exportLayout()}>
          <Download />
          Export layout
        </button>
      </Pop>
      <span className="divider" />
      <Btn label="Undo" disabled={!session.canUndo} onClick={() => apply(session.undo())}>
        <Undo2 />
      </Btn>
      <Btn label="Redo" disabled={!session.canRedo} onClick={() => apply(session.redo())}>
        <Redo2 />
      </Btn>
      <label className="document">
        <TextEdit label="Cafe name" value={layout.name} commit={rename} />
        <Pencil />
        {session.isDirty && <i title="Unsaved changes" />}
      </label>
      <div className="right">
        <Btn label="Command palette" onClick={() => set({ dialog: 'palette' })}>
          <Search />
          <kbd>⌘ K</kbd>
        </Btn>
        <span className="divider" />
        <Btn label="Save cafe" disabled={!!busy} onClick={() => void run(save)}>
          <Save />
          <span>Save</span>
        </Btn>
        <Btn
          label="Snapshot"
          className="primary"
          onClick={() => {
            select()
            set({ snapshot: true, view: '3D' })
          }}
        >
          <Camera />
          <span>Snapshot</span>
        </Btn>
      </div>
    </header>
  )
}
function Sidebar() {
  const active = useEditor((s) => s.panel)
  return (
    <>
      <nav>
        {(Object.entries(panels) as [Panel, LucideIcon][]).map(([key, Icon]) => (
          <Btn
            key={key}
            label={key}
            aria-pressed={key === active}
            onClick={() => panel(key === active ? null : key)}
          >
            <Icon />
          </Btn>
        ))}
        <Btn label="BlueCafe guide" onClick={() => set({ dialog: 'guide' })}>
          <CircleHelp />
        </Btn>
      </nav>
      {active && (
        <aside className="drawer">
          <div className="row heading">
            <h2>
              {active === 'Rooms' ? 'Rooms & areas' : active === 'Assets' ? 'Assets & packs' : active}
            </h2>
            <Btn label="Collapse panel" onClick={() => set({ panel: null })}>
              <PanelLeftClose />
            </Btn>
          </div>
          {active === 'Furnish' ? (
            <Furnish />
          ) : active === 'Rooms' ? (
            <Rooms />
          ) : active === 'Presets' ? (
            <Presets />
          ) : active === 'Assets' ? (
            <Assets />
          ) : (
            <Settings />
          )}
        </aside>
      )}
    </>
  )
}
function Display() {
  const { mode, grid, tips, guides, paused } = useEditor()
  return (
    <div className="float display">
      <Btn label={paused ? 'Play animations' : 'Pause animations'} onClick={() => set({ paused: !paused })}>
        {paused ? <Play /> : <Pause />}
      </Btn>
      <span className="divider" />
      <DropdownMenu.Root>
        <DropdownMenu.Trigger className="btn">
          <SlidersHorizontal />
          Display
          <ChevronDown />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="float menu" align="end" sideOffset={8}>
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger>
                Render mode<span>{mode}</span>›
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent className="float menu" sideOffset={6}>
                  {(['Original', 'Studio'] as const).map((m) => (
                    <DropdownMenu.Item key={m} onSelect={() => set({ mode: m })}>
                      {m}
                      <span>{mode === m ? '✓' : ''}</span>
                    </DropdownMenu.Item>
                  ))}
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
            <Toggle label="Grid" on={grid} change={(grid) => set({ grid })} />
            <Toggle label="Alignment guides" on={guides} change={(guides) => set({ guides })} />
            <Toggle label="Shortcut card" on={tips} change={(tips) => set({ tips })} />
            <DropdownMenu.Item onSelect={() => viewport.current?.overhead()}>
              Top-down view
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => viewport.current?.fit()}>
              Fit room<kbd>F</kbd>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
}
function Toolbar() {
  const { tool: active, view, placing, selection, tips, preview, grid } = useEditor()
  const keys = placing
    ? [
        ['Click', 'Place item'],
        ['Shift', 'Place multiple'],
        ['Alt', 'Stack on hover'],
        ['R', 'Rotate'],
        ['Esc', 'Cancel'],
      ]
    : active === 'Draw area'
      ? [
          ['Click', 'Add point'],
          ['Esc', 'Cancel'],
        ]
      : selection.length
        ? [
            ['R', 'Rotate'],
            ['Ctrl D', 'Duplicate'],
            ['Del', 'Delete'],
            ['Esc', 'Deselect'],
          ]
        : [
            ['Scroll', 'Zoom'],
            ['Right drag', 'Pan'],
            ...(view === '2D' ? [] : [['Middle drag', 'Orbit']]),
            ['B', 'Box select'],
          ]
  return (
    <>
      <div className="float views">
        {(Object.entries(views) as [View, LucideIcon][]).map(([v, Icon]) => (
          <Btn
            key={v}
            label={v}
            aria-pressed={v === view}
            onClick={() => {
              tool('Select')
              set({ view: v })
            }}
          >
            <Icon />
            {v}
          </Btn>
        ))}
      </div>
      <Display />
      <div className="float dock">
        {(Object.entries(tools) as [Tool, LucideIcon][]).map(([t, Icon]) => (
          <Btn key={t} label={t + ' tool'} aria-pressed={active === t && !placing} onClick={() => tool(t)}>
            <Icon />
          </Btn>
        ))}
        <span className="divider" />
        <Btn label="Toggle grid" aria-pressed={grid} onClick={() => set({ grid: !grid })}>
          <Grid3x3 />
        </Btn>
        {view !== '2D' && (
          <>
            <Btn label="Top-down view" onClick={() => viewport.current?.overhead()}>
              <Layers />
            </Btn>
            <Btn label="Frame cafe" onClick={() => viewport.current?.fit()}>
              <Scan />
            </Btn>
            <Btn
              label="Walkthrough"
              onClick={() => {
                select()
                set({ walk: true, view: '3D' })
              }}
            >
              <Footprints />
            </Btn>
          </>
        )}
      </div>
      {tips && (
        <div className="float tips">
          {keys.map(([key, desc]) => (
            <div key={key}>
              <kbd>{key}</kbd>
              <span>{desc}</span>
            </div>
          ))}
        </div>
      )}
      {preview && !preview.result.success && (
        <div className="float preview-error">{preview.result.message || preview.result.code}</div>
      )}
    </>
  )
}
function Capture() {
  const { snapshot, layout } = useEditor()
  const [size, choose] = useState('1920 × 1080')
  const [linear, toggle] = useState(false)
  async function shoot() {
    const [w, h] = size.split(' × ').map(Number)
    const png = await viewport.current!.capture(w, h, undefined, false, linear)
    await download(layout.name + '.png', png)
  }
  return (
    <>
      <button className="float exit" onClick={escape}>
        <X />
        Exit {snapshot ? 'snapshot' : 'walkthrough'}
        <kbd>Esc</kbd>
      </button>
      <div className="float shot-title">{layout.name}</div>
      {snapshot ? (
        <div className="float shutter">
          <select aria-label="Resolution" value={size} onChange={(e) => choose(e.target.value)}>
            {['1600 × 1000', '1920 × 1080', '3840 × 2160'].map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <Toggle label="Linear PNG" on={linear} change={toggle} />
          <button className="primary" onClick={() => void run(shoot)}>
            <Camera />
            Take snapshot
          </button>
        </div>
      ) : (
        <div className="float shutter">
          <kbd>W A S D</kbd>Move<kbd>Q E</kbd>Height<kbd>Shift</kbd>Faster<kbd>Drag</kbd>Look
          <kbd>Scroll</kbd>Speed
        </div>
      )}
    </>
  )
}
export function App() {
  const profiles = useEditor((s) => s.profiles)
  const { view, snapshot, walk, toast, diagnostics, rendering, busy, selection, area, opening } = useEditor(
    useShallow((s) => ({
      view: s.view,
      snapshot: s.snapshot,
      walk: s.walk,
      toast: s.toast,
      diagnostics: s.diagnostics,
      rendering: s.rendering,
      busy: s.busy,
      selection: s.selection,
      area: s.area,
      opening: s.opening,
    })),
  )
  useEffect(() => {
    window.addEventListener('keydown', shortcuts)
    return () => window.removeEventListener('keydown', shortcuts)
  }, [])
  const immersive = walk || snapshot
  return (
    <main className={immersive ? 'immersive' : ''}>
      {!immersive && <Header />}
      <div className="workspace">
        {!immersive && <Sidebar />}
        <div
          className={
            'stage ' +
            ((selection.length || area || opening) && !immersive ? 'inspecting ' : '') +
            (view === 'Split' ? 'split' : '')
          }
        >
          {view !== '3D' && <Plan />}
          <Viewport key="webgl" />
          {immersive ? (
            <Capture />
          ) : (
            <>
              <Toolbar />
              <Inspector />
              <RoomInspector />
            </>
          )}
          {diagnostics.length > 0 && !immersive && (
            <div className="diagnostics float">
              <Pop
                label="Asset diagnostics"
                icon={
                  <>
                    <TriangleAlert />
                    {diagnostics.length} asset notices
                  </>
                }
              >
                <div className="messages">
                  {diagnostics.map((m) => (
                    <p key={m}>{m}</p>
                  ))}
                </div>
              </Pop>
            </div>
          )}
          {rendering && <div className="float loading">Loading room…</div>}
        </div>
      </div>
      <Dialogs />
      {profiles && <Migration profiles={profiles} close={() => set({ profiles: undefined })} />}
      {busy && (
        <div className="busy">
          <span className="float">{busy}</span>
        </div>
      )}
      {toast && (
        <div className="toast float" role="status">
          {toast}
        </div>
      )}
    </main>
  )
}
