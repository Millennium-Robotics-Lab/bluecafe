import { useEffect, useState, useRef, useReducer } from 'react'
import { Copy, Focus, Move, Trash2, RotateCw } from 'lucide-react'
import {
  extent,
  rectangle,
  wallPosition,
  attachmentWidth,
  attachmentHeight,
  along,
  type Position,
} from '@bluecafe/core'
import { Engine } from './engine'
import { useEditor, duplicate, remove, rotate, tool, set } from './state'
import { interactions, furnitureBox } from './gestures'
import { Btn, metres } from './ui'

type Point = { x: number; y: number }
const pts = (points: Point[]) => points.map((p) => p.x + ',' + p.y).join(' ')
export function Viewport() {
  const ref = useRef<HTMLCanvasElement>(null)
  const [engine, assign] = useState<Engine>()
  const [, refresh] = useReducer((n) => n + 1, 0)
  const [box, draw] = useState<[Position, Position]>()
  const {
    packs,
    selection,
    preview,
    layout,
    items,
    snapshot,
    walk,
    placing,
    grid,
    guides,
    view,
    tool: active,
    blockers,
  } = useEditor()
  useEffect(() => {
    try {
      const e = new Engine(ref.current!, refresh)
      assign(e)
      const cleanup = interactions(e, draw)
      return () => {
        cleanup()
        e.dispose()
      }
    } catch (e) {
      set({ error: 'WebGL could not start. ' + String(e) })
    }
  }, [packs])
  const rig = engine?.rig
  const project = rig?.project
  const candidate = preview?.candidate ?? layout
  const ids = preview?.ids ?? selection
  const selected = candidate.instances.filter((i) => ids.includes(i.instanceId))
  const first = selected[0]
  const r = candidate.room,
    [lo, , hi] = extent(r)
  const valid = !preview || preview.result.success
  const ink = valid ? (preview ? '#42ec94' : '#1746cf') : '#ff535e'
  const edge = preview ? '#17202e' : '#fff'
  const lines = []
  if (project && (grid || placing || preview) && !snapshot && !walk) {
    const step = r.grid * Math.max(1, Math.ceil(Math.max(r.width, r.depth) / r.grid / 140))
    for (let x = lo.x; x < hi.x + 0.001; x += step) lines.push([project({ ...lo, x }), project({ ...hi, x })])
    for (let z = lo.z; z < hi.z + 0.001; z += step) lines.push([project({ ...lo, z }), project({ ...hi, z })])
  }
  let anchor: Point | undefined
  if (first && project) {
    const item = items.get(first.furnitureId)!
    const height =
      item.placement === 'wall' ? attachmentHeight(packs.catalog, item) / 2 : (item.bounds?.max[1] ?? 0)
    anchor = project({ ...first.position, y: first.position.y + height })
  }
  const bearing = rig
    ? Math.atan2(rig.camera.matrixWorld.elements[8], rig.camera.matrixWorld.elements[10])
    : 0
  return (
    <div className={'world ' + (placing ? 'placing' : '')} hidden={view === '2D'}>
      <canvas
        key={packs.fingerprint}
        aria-label="3D cafe"
        ref={ref}
        onContextMenu={(e) => e.preventDefault()}
      />
      {project && rig && !snapshot && !walk && (
        <>
          <svg className="overlays" width="100%" height="100%">
            <defs>
              <radialGradient id="gridfade" gradientUnits="userSpaceOnUse" cx="50%" cy="50%" r="58%">
                <stop stopColor="#656da5" stopOpacity=".42" />
                <stop offset="1" stopColor="#656da5" stopOpacity="0" />
              </radialGradient>
            </defs>
            <g stroke="url(#gridfade)" strokeWidth=".8">
              {lines.map(([a, b], i) => (
                <line key={i} x1={a.x} x2={b.x} y1={a.y} y2={b.y} />
              ))}
            </g>
            {box && (
              <polygon
                points={pts(rectangle(box[0].x, box[0].z, box[1].x, box[1].z).map(project))}
                stroke="#6777ff"
                fill="#8798ff44"
              />
            )}
            {selected.map((i, n) => {
              const item = items.get(i.furnitureId)!,
                wall = item.placement === 'wall'
              let { width: w, depth: d } = furnitureBox(i)
              const { x, y, z } = i.position
              let corners = rectangle(x - w / 2, z - d / 2, x + w / 2, z + d / 2).map((p) =>
                project({ ...p, y: y + 0.025 }),
              )
              if (wall) {
                w = attachmentWidth(packs.catalog, item)
                d = attachmentHeight(packs.catalog, item)
                const id = i.wallId || ['left', 'back', 'right', 'front'][i.quarterTurns],
                  a = along(r, id, i.position)
                corners = rectangle(a - w / 2, y - d / 2, a + w / 2, y + d / 2).map((p) =>
                  project(wallPosition(r, id, p.x, p.z)),
                )
              }
              const face = [0, 3, 2, 1][i.quarterTurns]
              const a = corners[face],
                b = corners[(face + 1) % 4]
              const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
                pivot = project(i.position)
              const labelY = Math.max(...corners.map((p) => p.y)) + 32
              const aligned =
                guides && preview && !wall
                  ? layout.instances
                      .filter(
                        (other) =>
                          other.instanceId !== i.instanceId &&
                          items.get(other.furnitureId)?.placement === 'floor' &&
                          (Math.abs(other.position.x - x) < 0.001 || Math.abs(other.position.z - z) < 0.001),
                      )
                      .slice(0, 10)
                  : []
              return (
                <g key={i.instanceId} stroke={blockers.includes(i.instanceId) ? '#ff5b57' : ink}>
                  {aligned.map((o) => (
                    <polyline
                      key={o.instanceId}
                      points={pts([pivot, project(o.position)])}
                      strokeDasharray="5 4"
                      strokeWidth="1.5"
                    />
                  ))}
                  <polyline
                    points={pts([...corners, corners[0]])}
                    fill="none"
                    stroke={edge}
                    strokeWidth="5"
                    strokeLinejoin="round"
                  />
                  <polygon
                    points={pts(corners)}
                    strokeWidth={preview ? 2 : 2.5}
                    strokeLinejoin="round"
                    fill={ink}
                    fillOpacity={preview ? 0.22 : 0.06}
                  />
                  {!wall && (
                    <path
                      transform={
                        'translate(' +
                        mid.x +
                        ' ' +
                        mid.y +
                        ') rotate(' +
                        (Math.atan2(mid.y - pivot.y, mid.x - pivot.x) * 180) / Math.PI +
                        ')'
                      }
                      fill={ink}
                      stroke={edge}
                      strokeWidth={preview ? 1 : 1.5}
                      strokeLinejoin="round"
                      d="M4 -8 L18 0 L4 8 L8 0Z"
                    />
                  )}
                  {preview && n === 0 && (
                    <g
                      stroke="none"
                      transform={`translate(${Math.max(64, Math.min(rig.width - 64, pivot.x))} ${labelY})`}
                    >
                      <rect x="-60" y="-12" width="120" height="24" fill="#1b1b22" rx="6" />
                      <text y="4" textAnchor="middle" fill="white" fontSize="12">
                        {metres(w)} × {metres(d)}
                      </text>
                    </g>
                  )}
                </g>
              )
            })}
          </svg>
          {anchor && !preview && (
            <div
              className="float mini"
              style={{
                left: Math.min(rig.width - 95, Math.max(95, anchor.x)),
                top: Math.max(62, anchor.y - 68),
              }}
            >
              <Btn label="Zoom to selection" onClick={() => engine?.zoom(1.6, anchor.x, anchor.y)}>
                <Focus />
              </Btn>
              <Btn label="Move selection" onClick={() => tool('Move')}>
                <Move />
              </Btn>
              <Btn label="Rotate selection" onClick={() => rotate()}>
                <RotateCw />
              </Btn>
              <Btn label="Duplicate selection" onClick={duplicate}>
                <Copy />
              </Btn>
              <Btn label="Delete selection" onClick={remove}>
                <Trash2 />
              </Btn>
            </div>
          )}
          <Btn className="compass float" label="Fit room" onClick={() => engine?.fit()}>
            <svg viewBox="0 0 30 30" style={{ transform: 'rotate(' + -bearing + 'rad)' }}>
              <path d="M15 2L20 15H10Z" fill="#ff827d" />
              <path d="M15 28L20 15H10Z" fill="white" />
            </svg>
          </Btn>
          {active === 'Rotate' && !selection.length && (
            <span className="notice float">Select furniture to rotate</span>
          )}
        </>
      )}
    </div>
  )
}
