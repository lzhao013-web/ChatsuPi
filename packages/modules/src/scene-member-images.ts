import { z } from 'zod'
import type { MemberScope } from '@chatsupi/core/chat'
import { imageLibrarySchema } from '@chatsupi/core/illustration'
import { ToolError, type ToolContribution } from '@chatsupi/core/modules'
import type { ConfigurationActions } from './configuration-tools'
import { change, output } from './configuration-changes'
import { parseToolArguments } from './tool-arguments'
import { publicUrl } from './web-tools/http'

const labels = { avatar: '头像', portrait: '立绘', background: '氛围背景' }
const entityId = z.uuid()
const target = z.enum(['scene', 'entity']).optional().describe('默认修改专属实体原件或通用实体的场景覆盖。scene 只改本场景。entity 仅限本场景专属实体。')
const resourceId = z.uuid().optional().describe('消息附图或本会话工具生成图片的资源 ID，不是本机素材 ID。')
const imageUrl = z.string().min(1).max(8192).optional().describe('没有可用附图或资源时才提供的公开图片地址。')
const picture = z.strictObject({
  entityId, imageField: z.enum(['avatar', 'portrait', 'background']),
  target, action: z.enum(['set', 'clear', 'follow']).optional(),
  resourceId, assetId: z.uuid().optional().describe('仅可复用该成员素材库中已有的图片。'), imageUrl,
})
const asset = imageLibrarySchema.element.omit({ id: true }).partial().extend({ group: imageLibrarySchema.element.shape.group.nullable() })
const library = z.strictObject({
  entityId, action: z.enum(['add', 'update', 'remove', 'follow']),
  target, resourceId, assetId: z.uuid().optional(), imageUrl, ...asset.shape,
})

function imageScope(access: ConfigurationActions['members'], source: MemberScope, args: z.infer<typeof picture | typeof library>) {
  const { exclusive } = access.inspectMember(source, args.entityId)
  if (args.target === 'entity' && !exclusive) throw new ToolError('通用实体只允许修改本场景覆盖。')
  if (args.action === 'follow' && args.target === 'entity') throw new ToolError('只有场景覆盖可以恢复跟随。')
  const pick = !args.action || args.action === 'set' || args.action === 'add'
  if ((args.resourceId || args.imageUrl) && (!pick || args.assetId)) throw new ToolError('只有选取新图片时才可指定来源。')
  return `修改场景成员图片（${args.entityId}）${args.imageUrl ? `，从 ${publicUrl(args.imageUrl).origin} 下载图片` : ''}`
}
export function sceneMemberImages(access: ConfigurationActions['members'], source: MemberScope): ToolContribution[] {
  return [{ toolId: 'image', scope: async raw => imageScope(access, source, parseToolArguments(picture, raw)), tool: {
    name: 'set_scene_member_image', label: '设置成员图片', parameters: z.toJSONSchema(picture),
    description: '设置成员头像、立绘或氛围背景。默认 set。使用本会话生成的图片时，直接填写绘图结果中对应的 resourceId，无需用户重新选图。省略来源不会自动选用生成图，而是使用可用的消息附图或让用户从本机选图。resourceId、该成员素材库的 assetId 和 imageUrl 最多填一项。clear 清空，follow 恢复跟随原实体。',
    imageInput: raw => {
      const { action = 'set', imageField, resourceId, imageUrl, assetId } = parseToolArguments(picture, raw)
      if (action !== 'set' && assetId) throw new ToolError('清空或恢复跟随时不能指定素材。')
      if (action === 'set' && !assetId) return { shape: imageField, label: labels[imageField], resourceId, url: imageUrl }
    },
    prepareChange: async (raw, _signal, imageId) => {
      const { entityId, action = 'set', imageField, assetId, target } = parseToolArguments(picture, raw)
      const label = labels[imageField], selected = assetId ?? imageId
      if (action === 'set' && !selected) throw new ToolError('请先选择图片。')
      const plan = access.prepareProfile(source, entityId, (member, before) => {
        if (assetId && !(before.imageLibrary ?? member.imageLibrary)?.some(a => a.id === assetId)) throw new ToolError('assetId 只能引用该成员素材库中已有的图片。若要使用刚生成的图片，请改传 resourceId，不要传 assetId。')
        const profile = { ...before }
        if (action === 'follow') delete profile[imageField]
        else profile[imageField] = action === 'clear' ? null : selected
        return { profile, summary: action === 'follow' ? `${label}恢复跟随实体` : action === 'clear' ? `清空${label}` : `将下图设为${label}` }
      }, action === 'follow' ? 'scene' : target ?? 'auto')
      return change(`设置成员${label}`, plan.text, () => {
        plan.apply()
        return output(`已安排更新${label}，发言结束后生效。`)
      }, selected ? { id: selected, label, shape: imageField } : undefined)
    },
  } }, { toolId: 'image-library', scope: async raw => imageScope(access, source, parseToolArguments(library, raw)), tool: {
    name: 'edit_scene_member_image_library', label: '管理成员图片素材', parameters: z.toJSONSchema(library),
    description: 'add 添加图片，必须指定 name。update 修改名称、分组、标签、用途，remove 移除素材，两者都要传 inspect_scene_member 返回的 assetId。follow 恢复跟随实体素材库。用途 visual 视觉联动、drawing 绘图、gallery 图库。',
    imageInput: raw => {
      const { action, name, resourceId, imageUrl, assetId } = parseToolArguments(library, raw)
      if (action === 'add') {
        if (!name || assetId) throw new ToolError('添加素材需要名称，不要提供已有素材 ID。')
        return { shape: 'portrait', label: name, resourceId, url: imageUrl }
      }
    },
    prepareChange: async (raw, _signal, imageId) => {
      const { action, entityId, target, assetId, name, group, tags, uses } = parseToolArguments(library, raw)
      const plan = access.prepareProfile(source, entityId, (member, before) => {
        const profile = { ...before }
        if (action === 'follow') {
          delete profile.imageLibrary
          return { profile, summary: '放弃本场景独立素材库，恢复跟随实体。' }
        }
        const assets = [...before.imageLibrary ?? member.imageLibrary ?? []]
        const index = assets.findIndex(a => a.id === assetId)
        if (action !== 'add' && index < 0) throw new ToolError('找不到该成员的素材，请先核对素材 ID。')
        let summary: string
        if (action === 'remove') {
          const [removed] = assets.splice(index, 1)
          summary = `移除素材「${removed.name}」，不删除图片文件。`
        } else if (action === 'add') {
          if (!name || !imageId || assets.some(a => a.id === imageId)) throw new ToolError('请提供名称和尚未添加的图片。')
          const next = { id: imageId, name, group: group ?? undefined, tags, uses }
          assets.push(next)
          summary = '新增素材：' + JSON.stringify(next)
        } else {
          if (name === undefined && group === undefined && tags === undefined && uses === undefined) throw new ToolError('请指定要修改的素材字段。')
          const old = assets[index]
          const next = { ...old, name: name ?? old.name, group: group === null ? undefined : group ?? old.group, tags: tags ?? old.tags, uses: uses ?? old.uses }
          assets[index] = next
          summary = `修改素材「${old.name}」：${JSON.stringify(next)}`
        }
        profile.imageLibrary = assets
        return { profile, summary }
      }, action === 'follow' ? 'scene' : target ?? 'auto')
      return change('管理成员图片素材', plan.text, () => {
        plan.apply()
        return output('已安排修改成员图片素材，发言结束后生效。', { entityId }, { status: 'scheduled', assetId: imageId ?? assetId })
      }, imageId && name ? { id: imageId, label: name, shape: 'portrait' } : undefined)
    },
  } }]
}
