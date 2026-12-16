import type { ChatApi } from '@chatsupi/core/chat-contracts'
import type { ImageAssetApi } from '@chatsupi/core/appearance'
import type { DesktopApi } from '../../shared/desktop'

declare global {
  interface Window {
    drawing: import('@chatsupi/core/illustration').IllustrationApi
    chatsupiMediaModels: import('@chatsupi/core/media-models').MediaModelsApi
    chatsupiSpeech: import('@chatsupi/core/speech').SpeechApi
    chatsupiChat: ChatApi
    chatsupiImages: ImageAssetApi
    chatsupiDesktop?: DesktopApi
    queryLocalFonts?: () => Promise<{ family: string }[]>
  }
}
