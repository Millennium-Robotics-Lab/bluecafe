import { useRef, useState, useEffect, type PointerEvent } from 'react'
import {
  extent,
  wallPosition,
  rectangle,
  snap,
  isRoomStyle,
  isRectangle,
  type Position,
  type AreaMovePlan,
} from '@bluecafe/core'
import { fileUrl, useEditor, apply, preview, get, set, select, uid } from './state'
import { furnitureBox, placeAt, nearestWall, selectBox, takeCatalogDrop } from './gestures'
import { metres } from './ui'
import { Scan, Check, X } from 'lucide-react'
interface Drag {
  start: Position
  x: number
  y: number
  panX: number
  panY: number
  kind: string
  id?: string
  index?: number
  plan?: AreaMovePlan
  revision: number
  rectangle?: boolean
}
const colors = ['#7273eb', '#e78d57', '#2fa087', '#c269ac']
export function Plan() {
  const {
    layout,
    session,
    preview: live,
    area,
    opening,
    items,
    selection,
    blockers,
    tool,
    include,
    documentId,
    placing,
  } = useEditor()
  const svg = useRef<SVGSVGElement>(null)
  const gesture = useRef<Drag | undefined>(undefined)
  const [size, resize] = useState([400, 600])
  const [[x, y, zoom], pan] = useState([0, 0, 1])
  const [dots, draw] = useState<Position[]>([])
  const [hover, point] = useState<Position>()
  const [box, setBox] = useState<Position[]>([])
  const view = live?.candidate ?? layout
  const room = layout.room
  const [w, h] = size
  const scale = Math.max(0.001, Math.min((w - 96) / room.width, (h - 165) / room.depth) * zoom)
  const centerX = w / 2 + x - (room.centerX ?? 0) * scale,
    centerY = h / 2 + y + (room.centerZ ?? 0) * scale
  const sx = (v: number) => centerX + v * scale,
    sy = (v: number) => centerY - v * scale
  const path = (vertices: Position[]) => vertices.map((p) => sx(p.x) + ',' + sy(p.z)).join(' ')
  const world = (e: { clientX: number; clientY: number }) => {
    const rect = svg.current!.getBoundingClientRect()
    return {
      x: (e.clientX - rect.left - centerX) / scale,
      z: (centerY - e.clientY + rect.top) / scale,
      y: 0,
    }
  }
  const snapped = (p: Position) => ({ x: snap(p.x, room.grid / 2), y: 0, z: snap(p.z, room.grid / 2) })
  const cancel = () => {
    gesture.current = undefined
    draw([])
    setBox([])
    set({ preview: undefined })
  }
  function finish() {
    const v = {
      id: uid(),
      name: 'Area ' + ((layout.areas?.length ?? 0) + 1),
      vertices: dots,
      color: colors[(layout.areas?.length ?? 0) % colors.length],
    }
    if (apply(session.setAreas([...(layout.areas ?? []), v])).success) {
      draw([])
      select([], v.id)
    }
  }
  useEffect(() => {
    const ro = new ResizeObserver(([entry]) => resize([entry.contentRect.width, entry.contentRect.height]))
    ro.observe(svg.current!)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancel()
    }
    window.addEventListener('keydown', key)
    window.addEventListener('blur', cancel)
    return () => {
      ro.disconnect()
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', cancel)
    }
  }, [])
  useEffect(() => {
    if (tool !== 'Draw area') draw([])
  }, [tool])
  useEffect(() => {
    pan([0, 0, 1])
    draw([])
  }, [documentId])
  function start(e: PointerEvent<SVGSVGElement>) {
    if (get().busy) return
    const p = world(e),
      at = e.target as SVGElement
    let kind = at.dataset.kind ?? 'empty',
      id = at.dataset.id
    const index = Number(at.dataset.index)
    if (e.button !== 0 || tool === 'Pan') kind = 'pan'
    else if (placing) {
      placeAt(p, nearestWall(p, room), true, e.shiftKey)
      return
    } else if (tool === 'Draw area') {
      const next = snapped(p)
      if (dots.length >= 3 && Math.hypot(next.x - dots[0].x, next.z - dots[0].z) < 0.01) finish()
      else if (!dots.length || next.x !== dots.at(-1)!.x || next.z !== dots.at(-1)!.z) draw([...dots, next])
      return
    } else if (tool === 'Box select') kind = 'box'
    else if (kind === 'opening') {
      select([], undefined, id)
      return
    } else if (kind === 'item' && id) {
      select(e.shiftKey ? [...new Set([...selection, id])] : selection.includes(id) ? selection : [id])
    } else if (kind === 'area') select([], id)
    else if (kind === 'empty') {
      select()
      return
    }
    const a = layout.areas?.find((a) => a.id === id)
    gesture.current = {
      kind,
      id,
      index,
      start: p,
      x: e.clientX,
      y: e.clientY,
      panX: x,
      panY: y,
      revision: session.revision,
      plan: kind === 'area' && id ? session.planAreaMove(id, include) : undefined,
      rectangle: !!a && isRectangle(a.vertices) && !e.altKey,
    }
    svg.current!.setPointerCapture(e.pointerId)
  }
  function move(e: PointerEvent<SVGSVGElement>, commit = false) {
    const d = gesture.current,
      p = world(e)
    if (!d) {
      if ((!commit || takeCatalogDrop(e.pointerId)) && get().placing)
        placeAt(p, nearestWall(p, room), commit, e.shiftKey)
      if (tool === 'Draw area') point(snapped(p))
      return
    }
    if (commit) gesture.current = undefined
    if (session.revision !== d.revision) {
      cancel()
      return
    }
    const dx = p.x - d.start.x,
      dz = p.z - d.start.z
    if (d.kind === 'pan') {
      pan([d.panX + e.clientX - d.x, d.panY + e.clientY - d.y, zoom])
      return
    }
    if (d.kind === 'box') {
      if (commit) {
        selectBox(d.start, p, e.shiftKey)
        setBox([])
      } else setBox(rectangle(d.start.x, d.start.z, p.x, p.z))
      return
    }
    if (d.kind === 'extent') {
      const anchor = extent(room)[(d.index! + 2) % 4]
      const args = [
        (anchor.x + p.x) / 2,
        (anchor.z + p.z) / 2,
        (p.x - anchor.x) * ([0, 3].includes(d.index!) ? -1 : 1),
        (p.z - anchor.z) * (d.index! < 2 ? -1 : 1),
        d.revision,
      ] as const
      if (commit) apply(session.setExtent(...args))
      else preview(session.previewExtent(...args))
    } else if (d.kind === 'area' && d.plan) {
      if (commit) apply(session.translateArea(d.plan, dx, dz))
      else preview(session.previewTranslateArea(d.plan, dx, dz), [...d.plan.memberIds])
    } else if (d.kind === 'vertex') {
      const args = [d.id!, d.index!, p.x, p.z, d.revision] as const
      if (commit) apply(d.rectangle ? session.resizeAreaCorner(...args) : session.setAreaVertex(...args))
      else
        preview(
          d.rectangle ? session.previewResizeAreaCorner(...args) : session.previewSetAreaVertex(...args),
        )
    } else if (d.kind === 'item') {
      const ids = get().selection,
        instance = layout.instances.find((i) => i.instanceId === d.id)!
      if (ids.length === 1 && items.get(instance.furnitureId)?.placement === 'wall') {
        if (Math.hypot(dx, dz) < 0.001) {
          set({ preview: undefined })
          return
        }
        const t = nearestWall(p, room)
        const args = [instance.instanceId, t.wallId, t.along, instance.position.y, d.revision] as const
        if (commit) apply(session.setWallAttachment(...args))
        else preview(session.previewSetWallAttachment(...args), ids)
      } else if (commit) apply(session.move(ids, dx, dz, d.revision))
      else preview(session.previewMove(ids, dx, dz, d.revision), ids)
    }
  }
  const hull = extent(view.room)
  const invalid = live && !live.result.success
  const unit = room.grid * scale * Math.max(1, Math.ceil(9 / (room.grid * scale)))
  return (
    <div className="plan">
      <svg
        ref={svg}
        aria-label="Floor plan"
        width="100%"
        height="100%"
        onPointerDown={start}
        onPointerMove={(e) => move(e)}
        onPointerUp={(e) => move(e, true)}
        onPointerCancel={cancel}
        onPointerLeave={() => {
          if (!gesture.current && placing) set({ preview: undefined })
        }}
        onLostPointerCapture={() => {
          if (gesture.current) cancel()
        }}
        onWheel={(e) => {
          if (gesture.current) return
          const ratio = Math.max(0.25, Math.min(12, zoom * Math.exp(-e.deltaY * 0.0014))) / zoom
          const p = world(e)
          pan([
            x + (p.x - (room.centerX ?? 0)) * scale * (1 - ratio),
            y - (p.z - (room.centerZ ?? 0)) * scale * (1 - ratio),
            zoom * ratio,
          ])
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <defs>
          <pattern
            id="grid"
            x={centerX}
            y={centerY}
            width={unit}
            height={unit}
            patternUnits="userSpaceOnUse"
          >
            <path d={'M' + unit + ' 0H0V' + unit} stroke="#c6ced8" strokeWidth="1" fill="none" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#grid)" />
        <polygon
          stroke={invalid ? '#e45255' : '#384155'}
          strokeWidth={6}
          points={path(hull)}
          fill="#d3d9eb66"
        />
        {(view.areas ?? []).map((a) => {
          const selected = area === a.id,
            color = blockers.includes(a.id) || invalid ? '#e45255' : a.color || colors[0]
          // Put the label just inside the highest edge, away from centered furniture.
          const north = Math.max(...a.vertices.map((p) => p.z))
          const labelZ = north - Math.min(18 / scale, (north - Math.min(...a.vertices.map((p) => p.z))) / 2)
          const crossings = a.vertices
            .flatMap((p, i) => {
              const q = a.vertices[(i + 1) % a.vertices.length]
              if (p.z > labelZ === q.z > labelZ) return []
              return [p.x + ((q.x - p.x) * (labelZ - p.z)) / (q.z - p.z)]
            })
            .sort((l, r) => l - r)
          let span = 0,
            labelX = a.vertices[0].x
          for (let i = 1; i < crossings.length; i += 2) {
            const width = crossings[i] - crossings[i - 1]
            if (width > span) {
              span = width
              labelX = (crossings[i - 1] + crossings[i]) / 2
            }
          }
          return (
            <g key={a.id}>
              <polygon
                data-kind="area"
                data-id={a.id}
                points={path(a.vertices)}
                stroke={color}
                fill={color}
                fillOpacity={selected ? 0.3 : 0.15}
                strokeWidth={selected ? 2 : 1}
              />
              <text x={sx(labelX)} y={sy(labelZ)} fill="#3b4555">
                {a.name}
              </text>
            </g>
          )
        })}
        {view.instances.map((i) => {
          const item = items.get(i.furnitureId)
          if (!item || isRoomStyle(item)) return null
          const { width, depth } = furnitureBox(i),
            p = i.position,
            on = selection.includes(i.instanceId) || live?.ids.includes(i.instanceId)
          const fill =
            !item.available || blockers.includes(i.instanceId) || (invalid && on)
              ? '#f07e72'
              : on
                ? '#7f79ff'
                : '#8b9caf'
          return (
            <g key={i.instanceId} transform={'translate(' + sx(p.x) + ' ' + sy(p.z) + ')'}>
              <rect
                data-kind="item"
                data-id={i.instanceId}
                x={(-width * scale) / 2}
                y={(-depth * scale) / 2}
                width={width * scale}
                height={depth * scale}
                rx="2"
                stroke={fill}
                strokeWidth={on ? 2 : 1}
                fill={fill}
                fillOpacity=".4"
              >
                <title>{item.name}</title>
              </rect>
              {item.thumbnailPath &&
                width * scale > 20 &&
                depth * scale > 20 &&
                item.thumbnailAvailable && (
                  <image
                    href={fileUrl(item, item.thumbnailPath)}
                    width={width * scale}
                    height={depth * scale}
                    x={(-width * scale) / 2}
                    y={(-depth * scale) / 2}
                    opacity=".85"
                    pointerEvents="none"
                  />
                )}
            </g>
          )
        })}
        {view.openings?.map((o) => (
          <polyline
            data-kind="opening"
            data-id={o.id}
            key={o.id}
            points={path(
              [-1, 1].map((side) => wallPosition(view.room, o.wallId, o.along + (o.width / 2) * side, 0)),
            )}
            stroke={blockers.includes(o.id) ? '#e45255' : opening === o.id ? '#817cf4' : '#ffffff'}
            strokeWidth="10"
          />
        ))}
        {hull.map((p, i) => (
          <rect
            data-kind="extent"
            data-index={i}
            key={i}
            x={sx(p.x) - 6}
            y={sy(p.z) - 6}
            width="12"
            height="12"
            rx="2"
            stroke="#41496d"
            strokeWidth="2"
            fill="white"
          />
        ))}
        {view.areas
          ?.find((a) => a.id === area)
          ?.vertices.map((p, i) => (
            <circle
              data-kind="vertex"
              data-id={area}
              data-index={i}
              key={i}
              cx={sx(p.x)}
              cy={sy(p.z)}
              r="6"
              fill="white"
              strokeWidth="2"
              stroke="#7368e6"
            />
          ))}
        <text x={sx(view.room.centerX ?? 0)} y={sy(hull[2].z) - 18}>
          {metres(view.room.width)}
        </text>
        <text x={sx(hull[0].x) - 25} y={sy(view.room.centerZ ?? 0)}>
          {metres(view.room.depth)}
        </text>
        {box.length > 0 && <polygon points={path(box)} fill="#8c80ff44" stroke="#6a5cca" />}
        {dots.length > 0 && (
          <g stroke="#7368e6" strokeWidth="2">
            <polyline points={path(hover ? [...dots, hover] : dots)} fill="#7368e622" />
            {dots.map((p, i) => (
              <circle key={i} cx={sx(p.x)} cy={sy(p.z)} r={i === 0 ? 6 : 4} fill="white" />
            ))}
          </g>
        )}
      </svg>
      <div className="float plan-actions">
        {tool === 'Draw area' ? (
          <>
            <button disabled={dots.length < 3} onClick={finish}>
              <Check />
              Finish area
            </button>
            <button
              onClick={() => {
                cancel()
                select()
              }}
            >
              <X />
            </button>
          </>
        ) : (
          <button aria-label="Fit plan" onClick={() => pan([0, 0, 1])}>
            <Scan />
            {Math.round(zoom * 100)}%
          </button>
        )}
      </div>
    </div>
  )
}
