import { useState } from 'react'
import {
  wallIds,
  wallLength,
  defaultWallHeight,
  areaStylesMatch,
  mergePolygons,
  splitPolygon,
  snap,
  ValidationError,
  type Area,
  type Position,
  type WallOpening,
} from '@bluecafe/core'
import { Focus, PenTool, Plus, Trash2, ChevronRight, DoorOpen, SquareDashed } from 'lucide-react'
import { set, useEditor, select, tool, apply, remove, uid, viewport, editArea, editOpening } from './state'
import { Btn, Field, TextEdit, Toggle, Scroll, metres, Modal } from './ui'

export function Rooms() {
  const { layout, session, area, opening, blockers, preview, view } = useEditor()
  const { room, areas = [], openings = [] } = layout
  const a = areas.find((v) => v.id === area),
    o = openings.find((v) => v.id === opening)
  const r = preview?.candidate.room ?? room
  const size = (width: number, depth: number, x = room.centerX ?? 0, z = room.centerZ ?? 0) =>
    apply(session.setExtent(x, z, width, depth))
  function addOpening() {
    const id = uid()
    const value: WallOpening = {
      id,
      wallId: 'back',
      width: Math.min(1.2, room.width),
      along: room.width / 2,
      bottom: 0,
      height: Math.min(2.4, room.wallHeight),
    }
    if (apply(session.setWallOpenings([...openings, value])).success) select([], undefined, id)
  }
  return (
    <Scroll>
      <div className="detail">
        <section>
          <h3>Enclosure</h3>
          <Field label="Width" value={r.width} commit={(w) => size(w, room.depth)} />
          <Field label="Depth" value={r.depth} commit={(d) => size(room.width, d)} />
          <Field label="Center X" value={r.centerX ?? 0} commit={(x) => size(room.width, room.depth, x)} />
          <Field
            label="Center Z"
            value={r.centerZ ?? 0}
            commit={(z) => size(room.width, room.depth, room.centerX, z)}
          />
          <Field
            label="Wall height"
            value={room.wallHeight}
            step={0.1}
            commit={(n) => apply(session.setWallHeight(n))}
          />
          <button className="link" onClick={() => apply(session.setWallHeight(defaultWallHeight))}>
            Reset height to 4.8 m
          </button>
          <div className="pair">
            {wallIds.map((id) => (
              <Btn
                key={id}
                label={'Focus ' + id + ' wall'}
                onClick={() => {
                  if (view === '2D') set({ view: 'Split' })
                  requestAnimationFrame(() => viewport.current?.fit(id))
                }}
              >
                {id}
              </Btn>
            ))}
          </div>
        </section>
        <section>
          <div className="row">
            <h3>Areas</h3>
            <button
              className="control"
              onClick={() => {
                select()
                if (view === '3D') set({ view: 'Split' })
                tool('Draw area')
              }}
            >
              <PenTool />
              Draw area
            </button>
          </div>
          {areas.map((v) => (
            <button key={v.id} className="list-entry" aria-pressed={a === v} onClick={() => select([], v.id)}>
              <SquareDashed style={{ color: v.color }} />
              <span>{v.name}</span>
              <ChevronRight />
            </button>
          ))}
          {!areas.length && <p>Click the plan to draw a polygon. Click the first point to close it.</p>}
        </section>
        <section>
          <div className="row">
            <h3>Openings</h3>
            <button className="control" onClick={addOpening}>
              <Plus />
              Add opening
            </button>
          </div>
          {openings.map((v, n) => (
            <button
              key={v.id}
              className={'list-entry ' + (blockers.includes(v.id) ? 'warn' : '')}
              aria-pressed={o === v}
              onClick={() => select([], undefined, v.id)}
            >
              <DoorOpen />
              <span>
                {v.wallId} · {n + 1}
              </span>
              {metres(v.width)}
            </button>
          ))}
        </section>
      </div>
    </Scroll>
  )
}
export function RoomInspector() {
  const { layout, session, area, opening, include, packs, preview } = useEditor()
  const a = layout.areas?.find((v) => v.id === area),
    o = layout.openings?.find((v) => v.id === opening)
  if (!a && !o) return null
  if (preview && a)
    return (
      <div className="float notice">
        {a.name} · {preview.ids.length} moving
      </div>
    )
  const plan = a && session.planAreaMove(a.id, true)
  return (
    <aside className="float inspector" aria-label="Room inspector">
      <div className="row title">
        <h2>{a ? 'Area' : 'Opening'}</h2>
        <button className="btn" aria-label="Close inspector" onClick={() => select()}>
          ×
        </button>
      </div>
      {a && (
        <>
          <section>
            <div className="row">
              <input
                aria-label="Area color"
                type="color"
                value={a.color || '#7273eb'}
                onChange={(e) => editArea({ ...a, color: e.target.value })}
              />
              <TextEdit label="Area name" value={a.name} commit={(name) => editArea({ ...a, name })} />
            </div>
            {(['flooring', 'wallpaper'] as const).map((kind) => {
              const key = kind === 'flooring' ? 'flooringId' : 'wallpaperId'
              return (
                <label key={kind}>
                  {kind === 'flooring' ? 'Flooring' : 'Wallpaper'}
                  <select
                    aria-label={kind === 'flooring' ? 'Flooring' : 'Wallpaper'}
                    value={a[key] || ''}
                    onChange={(e) => editArea({ ...a, [key]: e.target.value })}
                  >
                    <option value="">Inherit cafe</option>
                    {packs.catalog.items
                      .filter((i) => i.placement === kind)
                      .map((i) => (
                        <option key={i.id} value={i.id} disabled={!i.available}>
                          {i.name}
                          {i.available ? '' : ' · Unavailable'}
                        </option>
                      ))}
                  </select>
                </label>
              )
            })}
          </section>
          <section>
            <Toggle label="Move furniture with area" on={include} change={(include) => set({ include })} />
            <p>
              {plan?.memberIds.length} floor{' '}
              {plan?.memberIds.length === 1 ? 'item has its center' : 'items have centers'} inside or on this
              boundary. Wall decor stays fixed.
            </p>
            <Field
              label="Move X"
              value={0}
              commit={(x) => apply(session.translateArea(a.id, x, 0, include))}
            />
            <Field
              label="Move Z"
              value={0}
              commit={(z) => apply(session.translateArea(a.id, 0, z, include))}
            />
            <p>Drag a vertex to reshape. Hold Alt to free a rectangle corner.</p>
            <AreaOperations key={a.id + ':' + session.revision} active={a} />
          </section>
        </>
      )}
      {o && (
        <section>
          <select
            aria-label="Opening wall"
            value={o.wallId}
            onChange={(e) =>
              editOpening({
                ...o,
                wallId: e.target.value,
                along: wallLength(layout.room, e.target.value) / 2,
              })
            }
          >
            {wallIds.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
          {(['along', 'width', 'height', 'bottom'] as const).map((key) => (
            <Field
              key={key}
              label={'Opening ' + key}
              value={o[key]}
              commit={(n) => editOpening({ ...o, [key]: n })}
            />
          ))}
          <button className="control" onClick={() => viewport.current?.fit(o.wallId)}>
            <Focus />
            Focus wall
          </button>
        </section>
      )}
      <section>
        <button className="control warn" onClick={remove}>
          <Trash2 />
          Delete {a ? 'area' : 'opening'}
        </button>
      </section>
    </aside>
  )
}

function AreaOperations({ active }: { active: Area }) {
  const [action, choose] = useState<'split' | 'merge'>()
  const areas = useEditor((s) => s.layout.areas)!
  return (
    <>
      <div className="pair">
        <button onClick={() => choose('split')}>Split area</button>
        <button disabled={areas.length < 2} onClick={() => choose('merge')}>
          Merge areas
        </button>
      </div>
      {action && <AreaDialog active={active} split={action === 'split'} close={() => choose(undefined)} />}
    </>
  )
}

function AreaDialog({ active, split, close }: { active: Area; split: boolean; close: () => void }) {
  const { session, layout } = useEditor()
  const step = layout.room.grid / 2
  const [revision] = useState(session.revision)
  const others = layout.areas!.filter((a) => a.id !== active.id)
  const [otherId, pick] = useState(others[0]?.id)
  const other = others.find((a) => a.id === otherId)
  const [style, keep] = useState('')
  const askStyle = !split && other && !areaStylesMatch(active, other)
  const corners = active.vertices
  function center(key: 'x' | 'z') {
    const coords = corners.map((v) => v[key])
    return String(+snap((Math.min(...coords) + Math.max(...coords)) / 2, step).toFixed(5))
  }
  const [x, setX] = useState(() => center('x')),
    [z, setZ] = useState(() => center('z'))
  const [axis, setAxis] = useState('vertical'),
    [angle, setAngle] = useState('45')
  const degrees = axis === 'vertical' ? 90 : axis === 'horizontal' ? 0 : parseFloat(angle)
  const radians = (degrees * Math.PI) / 180
  const from = {
    x: axis === 'horizontal' ? 0 : snap(parseFloat(x), step),
    y: 0,
    z: axis === 'vertical' ? 0 : snap(parseFloat(z), step),
  }
  const to = {
    x: axis === 'vertical' ? from.x : from.x + Math.cos(radians),
    y: 0,
    z: from.z + Math.sin(radians),
  }
  let preview: Position[][] = [],
    problem = ''
  try {
    if (split) preview = splitPolygon(corners, from, to)
    else if (other) preview = [mergePolygons(corners, other.vertices)]
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err
    problem = err.message
  }
  const submit = () => {
    const result = split
      ? session.splitArea(active.id, from, to, revision)
      : session.mergeAreas(active.id, otherId, style || undefined, revision)
    if (apply(result).success) close()
  }
  const title = split ? 'Split area' : 'Merge areas'
  return (
    <Modal title={title} close={close}>
      {split ? (
        <>
          <label>
            Split line
            <select value={axis} onChange={(e) => setAxis(e.target.value)}>
              <option value="vertical">Vertical</option>
              <option value="horizontal">Horizontal</option>
              <option value="angle">Custom angle</option>
            </select>
          </label>
          <div className="pair">
            {axis !== 'horizontal' && (
              <label>
                X (m)
                <input type="number" value={x} step={step} onChange={(e) => setX(e.target.value)} />
              </label>
            )}
            {axis !== 'vertical' && (
              <label>
                Z (m)
                <input type="number" value={z} step={step} onChange={(e) => setZ(e.target.value)} />
              </label>
            )}
            {axis === 'angle' && (
              <label>
                Angle (°)
                <input type="number" value={angle} onChange={(e) => setAngle(e.target.value)} />
              </label>
            )}
          </div>
          <p>
            The line passes through the nearest half-grid point. Both areas keep the flooring and wallpaper.
          </p>
        </>
      ) : (
        <>
          <label>
            Merge {active.name} with
            <select
              aria-label="Merge with"
              value={otherId}
              onChange={(e) => {
                pick(e.target.value)
                keep('')
              }}
            >
              {others.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          {askStyle && other && (
            <label>
              Keep flooring and wallpaper from
              <select value={style} onChange={(e) => keep(e.target.value)}>
                <option value="">Choose an area</option>
                {[active, other].map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p>The merged area keeps the name and color of {active.name}. Furniture stays in place.</p>
        </>
      )}
      {problem ? (
        <p role="alert" className="warn">
          {problem}
        </p>
      ) : (
        <BoundaryPreview polygons={preview} />
      )}
      <div className="pair">
        <button onClick={close}>Cancel</button>
        <button className="primary" disabled={!!problem || (!!askStyle && !style)} onClick={submit}>
          {title}
        </button>
      </div>
    </Modal>
  )
}
function BoundaryPreview({ polygons }: { polygons: Position[][] }) {
  const points = polygons.flat()
  const x = points.map((p) => p.x),
    z = points.map((p) => -p.z)
  const minX = Math.min(...x),
    minZ = Math.min(...z)
  const width = Math.max(...x) - minX,
    height = Math.max(...z) - minZ
  const pad = Math.max(width, height) * 0.04
  return (
    <svg
      role="img"
      aria-label="Area boundary preview"
      width="100%"
      height="104"
      viewBox={[minX - pad, minZ - pad, width + pad * 2, height + pad * 2].join(' ')}
    >
      {polygons.map((poly, i) => (
        <polygon
          key={i}
          fill={i ? '#e78d57' : '#7273eb'}
          fillOpacity={0.7}
          points={poly.map((p) => [p.x, -p.z].join(',')).join(' ')}
          stroke="white"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  )
}
