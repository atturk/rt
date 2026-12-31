import { Check } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'

import { normalizeText } from '@/lib/lessonSearch'
import { cn } from '@/lib/utils'
import { Input } from './input'
import { pickerPanelClass, usePickerPopover } from './usePickerPopover'

type Props = Omit<ComponentProps<'input'>, 'onChange' | 'value' | 'list'> & {
  value: string
  options: readonly string[]
  onValueChange: (value: string) => void
  containerClassName?: string
}

export function SuggestionInput({ options, value, onValueChange, onKeyDown, onClick, onBlur, containerClassName, ...props }: Props) {
  const [active, setActive] = useState(-1)
  const [typing, setTyping] = useState(false)
  const optionRef = useRef<HTMLDivElement>(null)
  const search = typing ? normalizeText(value.trim()) : ''
  const choices = [...new Set(options)].filter(option => normalizeText(option).includes(search))
  const { root: popupRoot, panel: popupPanel, open, style: popupStyle, host: popupHost, id: popupId, setOpen: setPopupOpen, close: closePopup } = usePickerPopover(true, choices.length > 0 && !props.disabled)
  const activeIndex = active < choices.length ? active : -1

  useLayoutEffect(() => {
    if (open) optionRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex])

  function choose(choice: string) {
    onValueChange(choice)
    setTyping(false)
    closePopup(true)
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setTyping(false)
      closePopup()
    } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && choices.length) {
      event.preventDefault()
      const from = open && activeIndex >= 0 ? activeIndex : event.key === 'ArrowDown' ? -1 : 0
      setActive((from + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length)
      setPopupOpen(true)
    } else if (event.key === 'Enter' && open && activeIndex >= 0) {
      event.preventDefault()
      choose(choices[activeIndex])
    } else {
      onKeyDown?.(event)
    }
  }

  return (
    <div ref={popupRoot} className={cn('relative min-w-0', containerClassName)}>
      <Input {...props} data-menu-anchor="" role="combobox" aria-haspopup="listbox" aria-autocomplete="list"
        aria-expanded={open} aria-controls={open ? popupId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${popupId}-${activeIndex}` : undefined}
        value={value}
        autoComplete="off"
        onClick={event => {
          onClick?.(event)
          if (!event.defaultPrevented) setPopupOpen(true)
        }}
        onChange={event => {
          onValueChange(event.target.value)
          setTyping(true)
          setActive(-1)
          setPopupOpen(true)
        }}
        onBlur={event => {
          closePopup()
          setActive(-1)
          setTyping(false)
          onBlur?.(event)
        }}
        onKeyDown={keyDown} />
      {open && createPortal(
        <div ref={popupPanel} id={popupId} role="listbox" aria-label="Suggerimenti" style={popupStyle}
          className={cn(pickerPanelClass, 'w-max max-h-[min(16rem,calc(100dvh-1rem))] text-body')}>
          {choices.map((choice, index) => {
            const selected = choice === value
            return (
              <div id={`${popupId}-${index}`} key={choice} ref={index === activeIndex ? optionRef : undefined}
                role="option" aria-selected={selected}
                onMouseDown={event => event.preventDefault()}
                onMouseMove={() => setActive(index)}
                onClick={() => choose(choice)}
                className={cn('flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 wrap-anywhere',
                  selected ? 'bg-accent text-accent-foreground' : index === activeIndex && 'bg-muted',
                )}>
                <Check aria-hidden className={cn('size-4 shrink-0', !selected && 'invisible')} />
                {choice}
              </div>
            )
          })}
        </div>,
        popupHost,
      )}
    </div>
  )
}
