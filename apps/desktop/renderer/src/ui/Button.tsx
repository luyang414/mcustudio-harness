import type { ButtonHTMLAttributes, ReactNode } from 'react'
import css from './primitives.module.css'
import { cx } from './cx'

/** Visual weight of a button. */
export type ButtonVariant = 'default' | 'primary' | 'ghost' | 'danger'

/** Control height tier. */
export type ControlSize = 'sm' | 'md'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ControlSize
  children?: ReactNode
}

/** Token-styled text button shared by every first-party page. */
export function Button({ variant = 'default', size = 'md', className, type = 'button', children, ...rest }: ButtonProps) {
  return (
    <button {...rest} type={type} className={cx(css.button, css[variant], css[size], className)}>
      {children}
    </button>
  )
}
