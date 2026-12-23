import { useEffect, useRef, useState } from 'react'
import { mediaBaseUrl, imageServices, type ImagePreset } from '@chatsupi/core/illustration'
import { speechProviders, type CloudSpeechProvider } from '@chatsupi/core/speech'
import { Button } from '../../components/ui/button'
import { SettingsSection } from '../../components/ui/settings'
import { useConfirm } from '../../components/ui/confirm-dialog'
import type { ModuleSettingsProps } from './module-settings-props'

interface CredentialProps {
  value: string; update: (s: string) => void; act: ModuleSettingsProps['act']
}

export function DrawingCredential({ preset, ...props }: CredentialProps & { preset: Exclude<ImagePreset, { service: 'comfy' | 'webui' }> }) {
  const service = preset.service, address = service === 'compatible' ? preset.baseUrl : undefined
  return <ServiceCredential {...props} kind="绘图" service={service} address={address} />
}

type Service = { kind: '语音'; service: CloudSpeechProvider } | { kind: '绘图'; service: Exclude<ImagePreset['service'], 'comfy' | 'webui'> }
export function ServiceCredential({ kind, service, address, value, update, act }: CredentialProps & Service & { address?: string }) {
  const { ask, confirmDialog } = useConfirm()
  const summary = useRef<HTMLElement>(null)
  const name = kind === '语音' ? speechProviders[service] : imageServices[service]
  const valid = address === undefined || mediaBaseUrl.safeParse(address).success
  const [saved, setSaved] = useState<boolean | 'unknown'>()
  useEffect(() => {
    if (!valid) return
    let active = true
    const check = kind === '语音' ? window.chatsupiSpeech.hasKey(service, address) : window.drawing.hasKey(service, address)
    void check.then(value => {
      if (active) setSaved(value)
    }, () => { if (active) setSaved('unknown') })
    return () => { active = false }
  }, [kind, service, address, valid])
  async function save(key: string) {
    if (kind === '语音') await window.chatsupiSpeech.saveKey(service, key, address)
    else await window.drawing.saveKey(service, key, address)
    setSaved(!!key.trim())
    if (key.trim()) summary.current?.focus({ preventScroll: true })
  }
  const status = !valid ? '请先填写有效的服务根地址' : saved === 'unknown' ? '无法读取凭据状态'
    : saved === undefined ? '' : saved ? '已保存 API Key' : '未保存 API Key'
  const scope = address !== undefined ? '凭据只用于此兼容接口地址。' : `使用 ${name} 的同类配置共用此凭据。`
  const controls = <>
    <div className="settings-credential-row">
      <label><span className="sr-only">{name} API Key</span><input type="password" disabled={!valid} autoComplete="off" value={value} placeholder={address !== undefined ? 'API Key，无需鉴权可留空' : '输入新 API Key，不回显已保存凭据'} onChange={e => update(e.target.value)} /></label>
      <Button type="button" variant="secondary" disabled={!valid || !value.trim()} onClick={() => void act(async () => { await save(value); update('') }, `${kind}凭据已保存`)}>保存此服务凭据</Button>
      {saved === true && <button type="button" className="text-button danger-button" disabled={!valid} onClick={async () => { if (await ask({ title: `移除${kind}服务凭据？`, description: `确定移除 ${name} 已保存的 API Key 吗？`, impact: address === undefined ? `所有使用 ${name} 的${kind}预设都需要重新设置凭据。` : '移除后立即生效，所有使用此地址的同类预设都可能请求失败。', confirmLabel: '移除凭据', destructiveIcon: true })) await act(() => save(''), `${kind}凭据已移除`) }}>移除此服务凭据</button>}
    </div>
    {confirmDialog}
  </>
  if (kind === '语音') return <SettingsSection aria-label={`${name} 服务凭据`}>
    <details className="settings-disclosure settings-fold" open={saved === false || saved === 'unknown'}>
      <summary ref={summary}><span>服务凭据</span><small>{value ? '待保存' : status || '正在检查…'}</small></summary>
      <div className="grid gap-2 pt-2">
        {controls}
        <p className="hint">凭据独立保存。{scope}</p>
      </div>
    </details>
  </SettingsSection>
  return <SettingsSection title={`${name} 服务凭据`} action={<span className="settings-tag">独立保存</span>}>
    {controls}
    <p className="hint">{status && `${status}。`}{scope}</p>
  </SettingsSection>
}
