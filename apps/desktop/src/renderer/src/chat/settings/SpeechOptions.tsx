import { speechCapabilities, speechEmotions, speechInputLimit, speechPresetSchema, type SpeechPreset } from '@chatsupi/core/speech'
import { SettingSelect } from '../../components/ui/settings'

export function SpeechOptions({ preset, save }: { preset: SpeechPreset; save: (p: SpeechPreset) => void }) {
  const caps = speechCapabilities(preset), result = speechPresetSchema.safeParse(preset)
  const fields = (['speed','volume','pitch'] as const).filter(key => caps[key] || preset[key] !== undefined)
  const { language, emotion, instructions } = preset
  const count = fields.filter(k => preset[k] !== undefined).length + Number(!!language) + Number(!!emotion) + Number(!!instructions) + Number(preset.provider === 'compatible' && !!preset.extra)
  const options = fields.length > 0 || caps.languages || caps.emotions || caps.instructions || count > 0
  return <>
    {!result.success && <p className="warning-box wrap-anywhere" role="alert">{result.error.issues[0].message}</p>}
    {options && <details className="settings-disclosure settings-fold"><summary><span>朗读设置</span><small>{count ? `已设置 ${count} 项` : '模型默认'}</small></summary><div className="settings-rows">
      {(caps.emotions || emotion) && <label className="setting-row">情绪<SettingSelect value={emotion ?? ''} onChange={e => save({ ...preset, emotion: e.target.value as keyof typeof speechEmotions || undefined })}>
        <option value="">模型默认</option>{emotion && !caps.emotions?.includes(emotion) && <option disabled value={emotion}>{speechEmotions[emotion]}（不支持）</option>}
        {caps.emotions?.map(id => <option key={id} value={id}>{speechEmotions[id]}</option>)}
      </SettingSelect></label>}
      {(caps.languages || language) && <label className="setting-row">{preset.provider === 'minimax' ? '语种增强' : '台词语种'}<SettingSelect value={language ?? ''} onChange={e => save({ ...preset, language: e.target.value || undefined })}>
        {preset.provider !== 'sovits' && <option value="">模型默认</option>}{language && !caps.languages?.[language] && <option disabled value={language}>{language}（不支持）</option>}
        {Object.entries(caps.languages ?? {}).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </SettingSelect></label>}
      {fields.map(key => {
        const rule = caps[key]
        return <label className="setting-row" key={key}>{rule?.label ?? `${{ speed: '语速', volume: '音量', pitch: '音调' }[key]}（不支持）`}
          <input type="number" min={rule?.min} max={rule?.max} step={rule?.step} placeholder={rule && `${rule.min} – ${rule.max}`} value={preset[key] ?? ''} onChange={e => save({ ...preset, [key]: e.target.value ? e.target.valueAsNumber : undefined })} />
        </label>
      })}
      {(caps.instructions || instructions) && <label>朗读指令<textarea maxLength={1000} value={instructions ?? ''} placeholder="例如：放慢语速，轻声读出最后一句。" onChange={e => save({ ...preset, instructions: e.target.value || undefined })} /></label>}
      {preset.provider === 'compatible' && <><label>额外参数（JSON 对象）<textarea maxLength={8192} spellCheck={false} value={preset.extra ?? ''} placeholder={'{"temperature": 0.7}'} onChange={e => save({ ...preset, extra: e.target.value || undefined })} /></label>
        <p className="hint">仅填写服务支持的字符串、数字或布尔值。参数随预设分享，不要填写凭据。</p></>}
      <p className="hint">留空使用模型默认值。每次最多 {speechInputLimit} 字符，服务可能有更低的限制。{caps.tagExample && `台词中可写表演标签，如 ${caps.tagExample}。`}</p>
    </div></details>}
  </>
}
