import { useState, type ReactNode, type ComponentProps } from 'react'
import { Dialog, Popover, Tooltip, Switch, ScrollArea } from 'radix-ui'
import { X, ImageOff } from 'lucide-react'
import { cn } from './lib/utils'
import { fileUrl } from './state'
import type { Item } from '@bluecafe/core'
export function Btn({
  label,
  children,
  className = '',
  ...props
}: ComponentProps<'button'> & { label: string }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button aria-label={label} className={cn('btn', className)} {...props}>
          {children}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={7} className="tip">
          {label}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
export function Pop({
  label,
  icon,
  children,
  side = 'bottom',
}: {
  label: string
  icon: ReactNode
  children: ReactNode
  side?: 'bottom' | 'top' | 'left' | 'right'
}) {
  return (
    <Popover.Root>
      <Popover.Trigger className="btn" aria-label={label}>
        {icon}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu float" align="end" side={side} sideOffset={9} collisionPadding={9}>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: ReactNode
}) {
  return (
    <Dialog.Root open onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" onPointerDown={close} />
        <Dialog.Content className="modal float" aria-describedby={undefined}>
          <div className="row">
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close className="btn" aria-label="Close">
              <X />
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function Toggle({
  label,
  on,
  change,
}: {
  label: string
  on: boolean
  change: (on: boolean) => void
}) {
  return (
    <label className="row toggle">
      {label}
      <Switch.Root aria-label={label} checked={on} onCheckedChange={change}>
        <Switch.Thumb />
      </Switch.Root>
    </label>
  )
}
export function Scroll({ children }: { children: ReactNode }) {
  return (
    <ScrollArea.Root className="min-h-0 flex-1">
      <ScrollArea.Viewport className="h-full w-full">{children}</ScrollArea.Viewport>
      <ScrollArea.Scrollbar className="scrollbar" orientation="vertical">
        <ScrollArea.Thumb />
      </ScrollArea.Scrollbar>
    </ScrollArea.Root>
  )
}
export function Field({
  label,
  value,
  commit,
  step = 0.3,
}: {
  label: string
  value: number
  commit: (n: number) => void
  step?: number
}) {
  const [draft, edit] = useState<string>()
  return (
    <label className="field">
      {label}
      <input
        aria-label={label}
        type="number"
        step={step}
        value={draft ?? +value.toFixed(4)}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            edit(undefined)
            e.currentTarget.value = String(value)
            e.currentTarget.blur()
          }
        }}
        onBlur={(e) => {
          const v = e.currentTarget.valueAsNumber
          edit(undefined)
          if (Number.isFinite(v) && Math.abs(value - v) > 0.00005) commit(v)
        }}
      />
      <span>m</span>
    </label>
  )
}
export function TextEdit({
  value,
  label,
  commit,
}: {
  value: string
  label: string
  commit: (v: string) => void
}) {
  const [draft, edit] = useState<string>()
  return (
    <input
      aria-label={label}
      className="edit"
      value={draft ?? value}
      onChange={(e) => edit(e.target.value)}
      onBlur={(e) => {
        const v = e.currentTarget.value.trim()
        if (v && v !== value) commit(v)
        edit(undefined)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          e.stopPropagation()
          e.currentTarget.value = value
          e.currentTarget.blur()
        }
      }}
    />
  )
}
export function Thumb({ item }: { item: Item }) {
  const [error, fail] = useState(false)
  return item.thumbnailPath && item.thumbnailAvailable !== false && !error ? (
    <img src={fileUrl(item, item.thumbnailPath)} alt="" draggable={false} onError={() => fail(true)} />
  ) : (
    <ImageOff aria-label="Thumbnail unavailable" />
  )
}
export const metres = (n: number) => Number(n.toFixed(3)) + ' m'
