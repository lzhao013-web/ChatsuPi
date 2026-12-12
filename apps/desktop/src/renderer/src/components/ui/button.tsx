import type { ComponentProps } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from '../../lib/utils'

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger'

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-brand-accent text-primary-foreground',
  secondary: 'secondary-button',
  quiet: 'quiet-button',
  danger: 'danger-solid-button',
}

// 按 shadcn/ui 的本地组件方式维护，主题由应用统一提供。
export function Button({ className, variant = 'primary', asChild = false, ...props }: ComponentProps<'button'> & {
  variant?: ButtonVariant; asChild?: boolean
}) {
  const Component = asChild ? Slot : 'button'
  return <Component data-ui-button="" className={cn(
    'inline-flex items-center justify-center gap-2 disabled:pointer-events-none',
    variants[variant],
    className,
  )} {...props} />
}
