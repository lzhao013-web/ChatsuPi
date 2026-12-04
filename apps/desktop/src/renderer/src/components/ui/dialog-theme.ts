import { createContext, type CSSProperties } from 'react'

export const DialogTheme = createContext<{ mode: 'light' | 'dark'; style: CSSProperties | undefined }>({ mode: 'light', style: undefined })
