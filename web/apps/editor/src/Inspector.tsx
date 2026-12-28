import { along, wallIds, footprint, attachmentWidth, attachmentHeight } from '@bluecafe/core'
import { Copy, Trash2, Move, RotateCw, RotateCcw, X, Focus, Layers2 } from 'lucide-react'
import { apply, useEditor, select, remove, duplicate, rotate, tool, viewport } from './state'
import { Btn, Field, metres, Thumb } from './ui'

export function Inspector() {
  const { session, layout, selection, items, packs, preview } = useEditor()
  const instance = layout.instances.find((i) => i.instanceId === selection[0])
  if (!instance || preview) return null
  const item = items.get(instance.furnitureId)!
  const { instanceId: id, position: p, quarterTurns: q } = instance
  const wall = item.placement === 'wall',
    wallId = instance.wallId || wallIds[q]
  const address = along(layout.room, wallId, p)
  const attach = (w: string, a: number, h: number) => apply(session.setWallAttachment(id, w, a, h))
  const group = selection.length > 1
  const { width, depth } = footprint(packs.catalog, item, q)
  const size = wall
    ? [attachmentWidth(packs.catalog, item), attachmentHeight(packs.catalog, item)]
    : [width, depth]
  const supports = layout.instances
    .filter((i) => i.instanceId !== id && items.get(i.furnitureId)?.placement === 'floor')
    .filter((i) => {
      const b = footprint(packs.catalog, items.get(i.furnitureId)!, i.quarterTurns)
      return (
        Math.abs(i.position.x - p.x) < (width + b.width) / 2 - 0.0001 &&
        Math.abs(i.position.z - p.z) < (depth + b.depth) / 2 - 0.0001
      )
    })
  return (
    <aside className="float inspector" aria-label="Furniture inspector">
      <div className="row title">
        {group ? <Layers2 /> : <Thumb item={item} />}
        <h2>{group ? selection.length + ' selected' : item.name}</h2>
        <Btn label="Deselect" onClick={() => select()}>
          <X />
        </Btn>
      </div>
      {!group && (
        <>
          {!item.available && (
            <p className="warn">Unavailable · {item.diagnostics?.join(' ') || item.availability}</p>
          )}
          <section>
            <h3>{wall ? 'Wall attachment' : 'Position'}</h3>
            {wall ? (
              <>
                <select
                  aria-label="Host wall"
                  value={wallId}
                  onChange={(e) => attach(e.target.value, address, p.y)}
                >
                  {wallIds.map((w) => (
                    <option key={w}>{w}</option>
                  ))}
                </select>
                <Field
                  label="Along"
                  value={address}
                  step={layout.room.grid}
                  commit={(n) => attach(wallId, n, p.y)}
                />
                <Field
                  label="Height"
                  value={p.y}
                  step={layout.room.grid}
                  commit={(n) => attach(wallId, address, n)}
                />
                <button className="control" onClick={() => viewport.current?.fit(wallId)}>
                  <Focus />
                  Focus wall
                </button>
              </>
            ) : (
              <>
                <Field
                  label="X"
                  value={p.x}
                  step={layout.room.grid / 2}
                  commit={(x) => apply(session.move(selection, x - p.x, 0))}
                />
                <Field
                  label="Y · Elevation"
                  value={p.y}
                  step={0.05}
                  commit={(y) => apply(session.setFloorElevation(id, y))}
                />
                <Field
                  label="Z"
                  value={p.z}
                  step={layout.room.grid / 2}
                  commit={(z) => apply(session.move(selection, 0, z - p.z))}
                />
                <select
                  aria-label="Stack above"
                  value=""
                  onChange={(e) => apply(session.stackAbove(id, e.target.value))}
                >
                  <option value="" disabled>
                    Stack above…
                  </option>
                  {supports.map((s) => (
                    <option key={s.instanceId} value={s.instanceId}>
                      {items.get(s.furnitureId)?.name} · {metres(s.position.y)}
                    </option>
                  ))}
                  {!supports.length && <option disabled>Overlap two items first</option>}
                </select>
              </>
            )}
          </section>
        </>
      )}
      {(group || !wall) && (
        <section>
          <div className="row">
            <h3>Rotation</h3>
            {!group && <span>{q * 90}°</span>}
          </div>
          <div className="pair">
            <button onClick={() => rotate(-1)}>
              <RotateCcw />
              −90°
            </button>
            <button onClick={() => rotate()}>
              <RotateCw />
              +90°
            </button>
          </div>
        </section>
      )}
      {!group && (
        <section>
          <h3>Details</h3>
          <div className="row">
            <span>Dimensions</span>
            {size.map(metres).join(' × ')}
          </div>
          <div className="row">
            <span>Furniture ID</span>
            {item.id}
          </div>
          <div className="row">
            <span>Animation</span>
            {item.animationStatus || 'No sidecar'}
          </div>
          {item.animationReason && <small>{item.animationReason}</small>}
        </section>
      )}
      <section>
        <div className="pair">
          <button onClick={() => tool('Move')}>
            <Move />
            Move
          </button>
          <button onClick={duplicate}>
            <Copy />
            Duplicate
          </button>
          <Btn label="Delete" className="warn" onClick={remove}>
            <Trash2 />
          </Btn>
        </div>
      </section>
    </aside>
  )
}
