import { SettingsSection } from '../../components/ui/settings'
import { VoiceLibrarySettings } from './VoiceLibrarySettings'
import type { ModuleSettingsProps } from './ModuleSettings'

export function SpeechServiceSettings({ state, config, change }: ModuleSettingsProps) {
  const current = config.speechService ?? { baseUrl: '', model: '' }
  return <div className="grid gap-6"><SettingsSection title="音色克隆服务">
    <p className="hint">使用 audio.cpp 的语音合成接口。可以填写 llama-swap 的地址，或直连 audio.cpp。语音服务与聊天模型各自配置。</p>
    <label>语音服务地址<input spellCheck={false} maxLength={2048} value={current.baseUrl} placeholder="http://127.0.0.1:8080"
      onChange={(event) => change({ ...config, speechService: { ...current, baseUrl: event.target.value } })} /></label>
    <label>语音模型 ID<input spellCheck={false} maxLength={256} value={current.model} placeholder="fish-drama3-q4-k-experts-q8-backbone"
      onChange={(event) => change({ ...config, speechService: { ...current, model: event.target.value } })} /></label>
    <p className="hint">语音请求会发送参考音频、逐字稿和待朗读的台词。请只连接你信任的服务。HTTP 不加密，建议只在受信任的本机或私有网络使用。更改地址后，已有会话需重新开启自动生成。</p>
  </SettingsSection><VoiceLibrarySettings {...{ state, config, change }} /></div>
}
