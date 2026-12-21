import type { ComponentProps } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from '../../lib/utils'

export type ButtonVariant = 'primary' | 'tinted' | 'secondary' | 'quiet' | 'danger' | 'danger-soft' | 'danger-quiet'
export type ButtonSize = 'sm' | 'md' | 'lg'
export type IconButtonSize = 'sm' | 'md' | 'lg'
export type IconButtonTone = 'default' | 'danger'

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-brand-accent text-primary-foreground',
  tinted: 'tinted-button',
  secondary: 'secondary-button',
  quiet: 'quiet-button',
  danger: 'danger-solid-button',
  'danger-soft': 'danger-soft-button',
  'danger-quiet': 'danger-quiet-button',
}

// 按 shadcn/ui 的本地组件方式维护，主题由应用统一提供。
export function Button({ className, variant = 'primary', size = 'md', type, asChild = false, ...props }: ComponentProps<'button'> & {
  variant?: ButtonVariant; size?: ButtonSize; asChild?: boolean
}) {
  const Component = asChild ? Slot : 'button'
  return <Component data-ui-button="" data-variant={variant} data-size={size} type={asChild ? type : type ?? 'button'} className={cn(
    'inline-flex items-center justify-center gap-2 disabled:pointer-events-none',
    variants[variant],
    className,
  )} {...props} />
}

export function IconButton({ className, size = 'sm', tone = 'default', type = 'button', ...props }: ComponentProps<'button'> & {
  size?: IconButtonSize; tone?: IconButtonTone
}) {
  return <button type={type} className={cn(
    'icon-button',
    size !== 'sm' && `is-${size}`,
    tone === 'danger' && 'danger-button',
    className,
  )} {...props} />
}
