import type { ButtonHTMLAttributes, ReactNode } from 'react'
import css from './primitives.module.css'
import { cx } from './cx'
import type { ControlSize } from './Button'

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  /** Accessible name; required because the control shows only a glyph. */
  'aria-label': string
  size?: ControlSize
  children?: ReactNode
}

/** Square, icon-only button with a mandatory accessible name. */
export function IconButton({ size = 'md', className, type = 'button', children, ...rest }: IconButtonProps) {
  return (
    <button {...rest} type={type} className={cx(css.iconButton, css[size], className)}>
      {children}
    </button>
  )
}
