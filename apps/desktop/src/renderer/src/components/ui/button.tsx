import type { ComponentProps } from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cn } from '../../lib/utils'

// 按 shadcn/ui 的本地组件方式维护，主题由应用统一提供。
export function Button({ className, asChild = false, ...props }: ComponentProps<'button'> & { asChild?: boolean }) {
  const Component = asChild ? Slot : 'button'
  return <Component className={cn(
    'inline-flex items-center justify-center gap-2 rounded-xl bg-brand-accent px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-45',
    className,
  )} {...props} />
}
