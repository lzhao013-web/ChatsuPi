import { useEffect, useState } from 'react'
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
export function ServiceCredential({ kind, service, address, ...props }: CredentialProps & Service & { address?: string }) {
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
  const status = !valid ? '请先填写有效的服务根地址。' : saved === 'unknown' ? '无法读取凭据状态。'
    : saved === undefined ? '' : saved ? '已保存 API Key。' : '未保存 API Key。'
  return <MediaCredential {...props} kind={kind} name={kind === '语音' ? speechProviders[service] : imageServices[service]} address={address} disabled={!valid}
    status={status} removable={saved === true} save={async value => {
      if (kind === '语音') await window.chatsupiSpeech.saveKey(service, value, address)
      else await window.drawing.saveKey(service, value, address)
      setSaved(!!value.trim())
    }} />
}

export function MediaCredential({ kind, name, address, value, update, save, act, status, disabled = false, removable = true }: CredentialProps & {
  kind: '语音' | '绘图'; name: string; address?: string; status?: string; disabled?: boolean; removable?: boolean; save: (s: string) => Promise<void>
}) {
  const { ask, confirmDialog } = useConfirm()
  return <SettingsSection title={`${name} 服务凭据`} action={<span className="settings-tag">独立保存</span>}>
    <div className="settings-credential-row">
      <label><span className="sr-only">{name} API Key</span><input type="password" disabled={disabled} autoComplete="off" value={value} placeholder={address !== undefined ? 'API Key，无需鉴权可留空' : '输入新 API Key，不回显已保存凭据'} onChange={e => update(e.target.value)} /></label>
      <Button type="button" variant="secondary" disabled={disabled || !value.trim() || address === ''} onClick={() => void act(async () => { await save(value); update('') }, `${kind}凭据已保存`)}>保存此服务凭据</Button>
      {removable && <button type="button" className="text-button danger-button" disabled={disabled || address === ''} onClick={async () => { if (await ask({ title: `移除${kind}服务凭据？`, description: `确定移除 ${name} 已保存的 API Key 吗？`, impact: address === undefined ? `所有使用 ${name} 的${kind}预设都需要重新设置凭据。` : '移除后立即生效，所有使用此地址的同类预设都可能请求失败。', confirmLabel: '移除凭据', destructiveIcon: true })) await act(() => save(''), `${kind}凭据已移除`) }}>移除此服务凭据</button>}
    </div>
    <p className="hint">{status}{address !== undefined ? '凭据只用于此兼容接口地址。' : `使用 ${name} 的同类配置共用此凭据。`}</p>
    {confirmDialog}
  </SettingsSection>
}
