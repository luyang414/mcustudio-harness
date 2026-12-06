import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react'
import css from './primitives.module.css'
import { cx } from './cx'

export interface FieldProps {
  label: ReactNode
  htmlFor?: string
  hint?: ReactNode
  error?: ReactNode
  className?: string | undefined
  children: ReactNode
}

/** Label + control + hint/error bundle. */
export function Field({ label, htmlFor, hint, error, className, children }: FieldProps) {
  return (
    <div className={cx(css.field, className)}>
      <label className={css.fieldLabel} {...(htmlFor === undefined ? {} : { htmlFor })}>{label}</label>
      {children}
      {hint === undefined ? null : <span className={css.fieldHint}>{hint}</span>}
      {error === undefined ? null : <span className={css.fieldError} role="alert">{error}</span>}
    </div>
  )
}

/** Token-styled text input. */
export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={cx(css.input, className)} />
}

export function Checkbox({ label, className, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode }) {
  return <label className={cx(css.checkbox, className)}>
    <input {...rest} type="checkbox" />
    <span>{label}</span>
  </label>
}

/** Token-styled multiline input. */
export function TextArea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cx(css.textarea, className)} />
}

/** Token-styled select. */
export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...rest} className={cx(css.select, className)} />
}
