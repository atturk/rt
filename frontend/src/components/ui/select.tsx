import { Check, ChevronDown } from 'lucide-react'
import { Children, isValidElement, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

import { normalizeText } from '@/lib/lessonSearch'
import { cn } from '@/lib/utils'
import { pickerPanelClass, usePickerPopover } from './usePickerPopover'

type Option = { value: string; label: string; disabled: boolean }
type Group = { label?: string; options: Option[] }

function readGroups(children: ReactNode): Group[] {
  const groups: Group[] = []
  function collect(nodes: ReactNode, group?: Group, disabled = false) {
    Children.forEach(nodes, node => {
      if (!isValidElement<ComponentProps<'option'> & { children?: ReactNode }>(node)) return
      if (node.type === 'optgroup') {
        const next: Group = { label: node.props.label, options: [] }
        groups.push(next)
        collect(node.props.children, next, disabled || node.props.disabled)
      } else if (node.type === 'option') {
        const label = node.props.label || Children.toArray(node.props.children).join('').trim()
        const last = groups.at(-1)
        const target = group ?? (last?.label == null ? last : undefined)
        const option = { value: String(node.props.value ?? label), label, disabled: disabled || Boolean(node.props.disabled) }
        if (target) target.options.push(option)
        else groups.push({ options: [option] })
      } else {
        collect(node.props.children, group, disabled)
      }
    })
  }
  collect(children)
  return groups
}

/** Il controllo mantiene valore e semantica del modulo; l'elenco è disegnato da RT. */
export function Select({
  className, children, disabled, onBlur, onChange, onKeyDown, multiple, size, ...props
}: ComponentProps<'select'>) {
  const { root: popupRoot, panel: popupPanel, open: popupOpen, style: popupStyle, host: popupHost, id: popupId, setOpen: setPopupOpen, close: closePopup } = usePickerPopover(true)
  const control = useRef<HTMLSelectElement>(null)
  const cursor = useRef<HTMLDivElement>(null)
  const search = useRef({ text: '', at: 0 })
  const [active, setActive] = useState(0)
  const [openedIndex, setOpenedIndex] = useState(0)
  const [fieldLabel, setFieldLabel] = useState('')
  const groups = readGroups(children)
  const choices = groups.flatMap(group => group.options)
  const enabled = choices.flatMap((choice, index) => choice.disabled ? [] : [index])
  const selectedIndex = props.value !== undefined ? choices.findIndex(o => o.value === String(props.value)) : openedIndex
  const activeIndex = enabled.includes(active) ? active : enabled[0]

  useLayoutEffect(() => {
    if (popupOpen) cursor.current?.scrollIntoView?.({ block: 'nearest' })
  }, [popupOpen, activeIndex])

  function show() {
    const index = control.current?.selectedIndex ?? 0
    setOpenedIndex(index)
    setActive(enabled.includes(index) ? index : enabled[0] ?? 0)
    setFieldLabel(Array.from(control.current?.labels ?? []).map(label => label.textContent?.trim()).filter(Boolean).join(' '))
    search.current = { text: '', at: 0 }
    setPopupOpen(true)
  }

  function choose(index: number | undefined) {
    const node = control.current
    if (node && index !== undefined && !choices[index]?.disabled && node.selectedIndex !== index) {
      node.selectedIndex = index
      node.dispatchEvent(new Event('change', { bubbles: true }))
    }
    closePopup(true)
  }

  function keyDown(event: KeyboardEvent<HTMLSelectElement>) {
    onKeyDown?.(event)
    if (event.defaultPrevented) return
    const { key } = event
    if (key === 'Escape' && popupOpen) {
      event.preventDefault()
      event.stopPropagation()
      closePopup()
    } else if (key === 'Tab') {
      closePopup()
    } else if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      if (popupOpen) choose(activeIndex)
      else show()
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown', 'F4'].includes(key)) {
      event.preventDefault()
      if (!popupOpen) show()
      else if (key === 'F4') closePopup()
      else {
        const index = Math.max(0, enabled.indexOf(activeIndex))
        const next = key === 'Home' ? 0 : key === 'End' ? enabled.length - 1
          : index + (key === 'PageDown' ? 8 : key === 'PageUp' ? -8 : key === 'ArrowDown' ? 1 : -1)
        setActive(enabled[Math.max(0, Math.min(next, enabled.length - 1))] ?? 0)
      }
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      if (!popupOpen) show()
      const now = event.timeStamp
      const char = normalizeText(key)
      const previous = search.current
      const prefix = popupOpen && now - previous.at < 650 ? previous.text + char : char
      search.current = { text: prefix, at: now }
      const offset = enabled.indexOf(activeIndex) + 1
      const match = [...enabled.slice(offset), ...enabled.slice(0, offset)]
        .find(index => normalizeText(choices[index].label).startsWith(prefix))
      if (match !== undefined) setActive(match)
    }
  }

  if (multiple || (size ?? 1) > 1) {
    return <select {...props} className={className} disabled={disabled} multiple={multiple} size={size}
      onChange={onChange} onBlur={onBlur} onKeyDown={onKeyDown}>{children}</select>
  }

  let index = 0
  return (
    <div ref={popupRoot} className={cn(
      'relative inline-grid h-9 w-full grid-cols-[minmax(0,1fr)] items-stretch rounded-md border border-input bg-card text-sm',
      'focus-within:border-link focus-within:ring-2 focus-within:ring-ring/25',
      disabled && 'opacity-60', className,
    )}>
      <select {...props}
        ref={control}
        data-menu-anchor=""
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={popupOpen}
        aria-controls={popupOpen ? popupId : undefined}
        aria-activedescendant={popupOpen && activeIndex !== undefined ? `${popupId}-${activeIndex}` : undefined}
        className="h-full w-full min-w-0 cursor-pointer appearance-none truncate rounded-[inherit] border-0 bg-transparent py-0 pl-2.5 pr-8 text-inherit outline-none disabled:cursor-default"
        onChange={onChange}
        onBlur={event => {
          closePopup()
          onBlur?.(event)
        }}
        onPointerDown={event => {
          if (event.button !== 0 || disabled) return
          event.preventDefault()
          control.current?.focus({ preventScroll: true })
          if (popupOpen) closePopup()
          else show()
        }}
        onClick={event => {
          event.preventDefault()
          if (event.detail === 0 && !disabled && !popupOpen) show()
        }}
        onKeyDown={keyDown}
      >
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      {popupOpen && createPortal(
        <div ref={popupPanel} id={popupId} role="listbox" aria-label={props['aria-label'] ?? (fieldLabel || 'Opzioni')}
          style={popupStyle}
          className={cn(pickerPanelClass, 'w-max min-w-40 max-h-[min(22rem,calc(100dvh-1rem))] text-body')}>
          {groups.map((group, groupIndex) => (
            <div key={groupIndex} role={group.label ? 'group' : undefined} aria-label={group.label}>
              {group.label && (
                <div className="px-2.5 pb-1 pt-2 text-meta font-semibold text-muted-foreground" aria-hidden>{group.label}</div>
              )}
              {group.options.map(option => {
                const optionIndex = index++
                const selected = optionIndex === selectedIndex
                const highlighted = optionIndex === activeIndex
                return (
                  <div key={optionIndex} id={`${popupId}-${optionIndex}`} ref={highlighted ? cursor : undefined}
                    role="option" aria-selected={selected} aria-disabled={option.disabled || undefined}
                    onMouseDown={event => event.preventDefault()}
                    onMouseMove={() => { if (!option.disabled) setActive(optionIndex) }}
                    onClick={() => { if (!option.disabled) choose(optionIndex) }}
                    className={cn('flex min-h-9 items-center gap-2 rounded-md px-2.5 py-1.5 wrap-anywhere',
                      option.disabled ? 'opacity-50' : 'cursor-pointer',
                      selected ? 'bg-accent font-medium text-accent-foreground' : highlighted && 'bg-muted',
                    )}>
                    <Check aria-hidden className={cn('size-4 shrink-0', !selected && 'invisible')} />
                    {option.label}
                  </div>
                )
              })}
            </div>
          ))}
        </div>,
        popupHost,
      )}
    </div>
  )
}
