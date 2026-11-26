import { z } from 'zod'
import { imageSizes, type Drawing, type ImagePreset } from '@chatsupi/core/illustration'
import { bytes, json, jsonBody, request } from './http'

const text = z.string().min(1)
const openAIResult = z.object({ data: z.array(z.object({ b64_json: text })).length(1) })
const googleResult = z.object({ candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({ inlineData: z.object({ data: text }).optional() })) }) })) })
const qwenResult = z.object({ output: z.object({ choices: z.array(z.object({ message: z.object({ content: z.array(z.object({ image: text.optional() })) }) })) }) })
export async function cloudImage(preset: Exclude<ImagePreset, { service: 'comfy' }>, drawing: Drawing, refs: Buffer[], key: string, signal: AbortSignal) {
  const { model, service } = preset, { prompt, negative } = drawing
  if (negative && service !== 'qwen') throw new Error('此接口不支持独立负面提示词，请修改本次提示词。')
  const ratio = drawing.ratio ?? preset.ratio, size = ratio && imageSizes[ratio]
  const post = (url: string, value: unknown, auth: Record<string, string>) => request(url, signal, { ...jsonBody(value), headers: { 'Content-Type': 'application/json', ...auth } }).then(json)
  const bearer = { Authorization: `Bearer ${key}` }
  if (service === 'openai') {
    let result: unknown
    if (!refs.length) result = await post('https://api.openai.com/v1/images/generations', { model, prompt, n: 1, size: size?.join('x') }, bearer)
    else {
      const form = new FormData(); form.set('model', model); form.set('prompt', prompt); if (size) form.set('size', size.join('x'))
      refs.forEach((data, i) => form.append('image[]', new Blob([new Uint8Array(data)], { type: 'image/png' }), `ref-${i+1}.png`))
      result = await json(await request('https://api.openai.com/v1/images/edits', signal, { method: 'POST', headers: bearer, body: form }))
    }
    return Buffer.from(openAIResult.parse(result).data[0].b64_json, 'base64')
  }
  if (service === 'google') {
    const result = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { contents: [{ role: 'user', parts: [...refs.map(data => ({ inlineData: { mimeType: 'image/png', data: data.toString('base64') } })), { text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(ratio ? { imageConfig: { aspectRatio: ratio } } : {}) } }, { 'x-goog-api-key': key })
    const image = googleResult.parse(result).candidates[0]?.content.parts.find(p => p.inlineData)?.inlineData
    if (!image) throw new Error('Gemini 没有返回图像，请检查模型和提示词。')
    return Buffer.from(image.data, 'base64')
  }
  const result = await post('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', { model, input: { messages: [{ role: 'user', content: [...refs.map(data => ({ image: `data:image/png;base64,${data.toString('base64')}` })), { text: prompt }] }] }, parameters: { n: 1, size: size?.join('*'), ...(negative ? { negative_prompt: negative } : {}) } }, bearer)
  const address = qwenResult.parse(result).output.choices[0]?.message.content.find(p => p.image)?.image
  const url = address && URL.parse(address)
  if (!url || url.protocol !== 'https:' || !/^[-\w]+\.oss[-.][\w-]+\.aliyuncs\.com$/i.test(url.hostname) || url.port || url.username || url.password) throw new Error('Token Plan 未返回受支持的阿里云 OSS 图片地址')
  return bytes(await request(url, signal), 16 * 1024 * 1024)
}
