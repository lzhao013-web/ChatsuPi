import type { DesktopApi } from '@chatsupi/core/contracts'
import type { ChatApi } from '@chatsupi/core/chat-contracts'
import type { ImageAssetApi } from '@chatsupi/core/appearance'

declare global {
  interface Window {
    drawing: import('@chatsupi/core/illustration').IllustrationApi
    chatsupi: DesktopApi
    chatsupiMediaModels: import('@chatsupi/core/media-models').MediaModelsApi
    chatsupiSpeech: import('@chatsupi/core/speech').SpeechApi
    chatsupiChat: ChatApi
    chatsupiImages: ImageAssetApi
    queryLocalFonts?: () => Promise<{ family: string }[]>
  }
}
