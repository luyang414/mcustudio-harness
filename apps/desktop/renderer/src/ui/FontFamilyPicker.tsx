import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import css from './FontFamilyPicker.module.css'
import { cx } from './cx'

/** Props for the first-party font-family combobox used by the DSH font settings row. */
export interface FontFamilyPickerProps {
  defaultValue: string
  placeholder: string
  ariaLabel: string
  className?: string
  /** Commit a font-family list (already normalized by the caller). */
  onCommit: (value: string) => void
}

interface PopupRect {
  top: number
  left: number
  width: number
}

/**
 * Font-family input with an installed-font dropdown. Reads the family list the
 * Host hydrates at boot (`window.__MCU_FONT_FAMILIES__`), renders its own
 * scrollable listbox so long lists are fully browsable, and reuses the app's
 * chevron so the control matches the other selects. Typing filters; the value
 * still accepts any comma-separated font list.
 */
export function FontFamilyPicker({ defaultValue, placeholder, ariaLabel, className, onCommit }: FontFamilyPickerProps) {
  const [text, setText] = useState(defaultValue)
  const [open, setOpen] = useState(false)
  const [searching, setSearching] = useState(false)
  const [highlight, setHighlight] = useState(-1)
  const [rect, setRect] = useState<PopupRect>()
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  const families = (globalThis as { __MCU_FONT_FAMILIES__?: readonly string[] }).__MCU_FONT_FAMILIES__ ?? []
  const query = text.trim().toLowerCase()
  const options = open && searching && query !== ''
    ? families.filter(family => family.toLowerCase().includes(query))
    : families

  const openList = (filter: boolean): void => {
    const input = inputRef.current
    if (input === null) return
    const box = input.getBoundingClientRect()
    setRect({ top: box.bottom + 4, left: box.left, width: box.width })
    setOpen(true)
    setSearching(filter)
    setHighlight(filter ? 0 : -1)
  }

  const closeList = (): void => {
    setOpen(false)
    setSearching(false)
    setHighlight(-1)
  }

  const select = (family: string): void => {
    setText(family)
    onCommit(family)
    closeList()
    inputRef.current?.focus()
  }

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) === true) return
      if (document.getElementById(listId)?.contains(target) === true) return
      closeList()
    }
    const onReposition = (event: Event): void => {
      // Ignore scrolling inside the popup itself; only close when the page behind moves.
      const list = document.getElementById(listId)
      if (list !== null && event.target instanceof Node && list.contains(event.target)) return
      closeList()
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('resize', onReposition)
    window.addEventListener('scroll', onReposition, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('resize', onReposition)
      window.removeEventListener('scroll', onReposition, true)
    }
  }, [open, listId])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) openList(false)
      else setHighlight(index => Math.min(options.length - 1, index + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setHighlight(index => Math.max(0, index - 1))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (open && highlight >= 0 && highlight < options.length) {
        const chosen = options[highlight]
        if (chosen !== undefined) select(chosen)
      } else {
        onCommit(text)
        closeList()
      }
    } else if (event.key === 'Escape') {
      if (open) { event.preventDefault(); closeList() }
    } else if (event.key === 'Tab') {
      closeList()
    }
  }

  return (
    <div ref={rootRef} className={cx(css.root, className)}>
      <input
        ref={inputRef}
        className={css.input}
        value={text}
        placeholder={placeholder}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        onChange={event => {
          setText(event.currentTarget.value)
          if (open) setSearching(true)
          else openList(true)
        }}
        onFocus={() => { if (!open) openList(false) }}
        onBlur={() => { onCommit(text) }}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className={css.chevron}
        aria-label={ariaLabel}
        aria-expanded={open}
        tabIndex={-1}
        onMouseDown={event => { event.preventDefault(); if (open) closeList(); else openList(false); inputRef.current?.focus() }}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 6.5 8 10.5 12 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? createPortal(
        <ul
          id={listId}
          role="listbox"
          className={css.popup}
          style={{ top: rect?.top ?? 0, left: rect?.left ?? 0, width: rect?.width ?? 240 }}
        >
          {options.length === 0 ? <li className={css.empty}>没有匹配的字体</li> : options.map((family, index) => (
            <li
              key={family}
              role="option"
              aria-selected={index === highlight}
              className={cx(css.option, index === highlight && css.optionActive)}
              onMouseDown={event => { event.preventDefault(); select(family) }}
              onMouseEnter={() => setHighlight(index)}
            >
              {family}
            </li>
          ))}
        </ul>,
        document.body,
      ) : null}
    </div>
  )
}
