import type { DesktopApi } from '@chatsupi/core/contracts'
import type { ChatApi } from '@chatsupi/core/chat-contracts'

declare global {
  interface Window { chatsupi: DesktopApi; chatsupiChat: ChatApi }
}
