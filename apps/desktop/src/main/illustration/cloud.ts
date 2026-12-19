import { z } from 'zod'
import { checkDrawingInputs, drawingLimits, mediaRoot, imageSizes, type Drawing, type ImagePreset } from '@chatsupi/core/illustration'
import { bytes, json, jsonBody, request } from './http'

const text = z.string().min(1)
const openAIResult = z.object({ data: z.array(z.object({ b64_json: text })).length(1) })
const googleResult = z.object({ candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({ inlineData: z.object({ data: text }).optional() })) }) })) })
const qwenResult = z.object({ output: z.object({ choices: z.array(z.object({ message: z.object({ content: z.array(z.object({ image: text.optional() })) }) })) }) })
const oss = /^[-\w]+\.oss[-.][\w-]+\.aliyuncs\.com$/i
export async function cloudImage(preset: Exclude<ImagePreset, { service: 'comfy' }>, drawing: Drawing, refs: Buffer[], key: string, signal: AbortSignal, proxyUrl?: string) {
  const { model, service } = preset, { prompt, negative } = drawing
  const ratio = drawing.ratio ?? preset.ratio, size = ratio && imageSizes[ratio]
  const limits = drawingLimits(preset)
  checkDrawingInputs(limits, refs.length, ratio, negative, drawing.size)
  const post = (url: string, value: unknown, auth: Record<string, string>) => request(url, signal, { ...jsonBody(value), headers: { 'Content-Type': 'application/json', ...auth } }, key, proxyUrl).then(json)
  const bearer: Record<string,string> = key ? { Authorization: `Bearer ${key}` } : {}
  const inline = () => refs.map(data => `data:image/png;base64,${data.toString('base64')}`)
  const download = async (address: string | undefined, allowed: (url: URL) => boolean) => {
    const url = address && URL.parse(address)
    if (!url || url.username || url.password || !allowed(url)) throw new Error('服务未返回受支持的图片下载地址。')
    return bytes(await request(url, signal, {}, undefined, proxyUrl), 16 * 1024 * 1024)
  }
  if (service === 'seedream') {
    const size = ratio && { '1:1': '2048x2048', '3:2': '2496x1664', '2:3': '1664x2496' }[ratio]
    const result = await post('https://ark.cn-beijing.volces.com/api/v3/images/generations', { model, prompt, size, response_format: 'b64_json', image: refs.length ? inline() : undefined }, bearer)
    return Buffer.from(openAIResult.parse(result).data[0].b64_json, 'base64')
  }
  if (service === 'siliconflow') {
    const sizes = model === 'Qwen/Qwen-Image' ? { '1:1': '1328x1328', '3:2': '1584x1056', '2:3': '1056x1584' } : { '1:1': '1024x1024', '3:2': '1152x768', '2:3': '768x1152' }
    const [image, image2, image3] = inline()
    const result = await post('https://api.siliconflow.cn/v1/images/generations', { model, prompt, negative_prompt: negative || undefined,
      image_size: limits.ratio ? sizes[ratio ?? '1:1'] : undefined, image, image2, image3 }, bearer)
    const { images } = z.object({ images: z.array(z.object({ url: text })).length(1) }).parse(result)
    return download(images[0].url, url => url.protocol === 'https:' && !url.port && (oss.test(url.hostname) || url.hostname.endsWith('.siliconflow.cn')))
  }
  if (service === 'openai' || service === 'compatible') {
    const root = service === 'compatible' ? mediaRoot(preset.baseUrl) : 'https://api.openai.com/v1'
    let result: unknown
    if (!refs.length) result = await post(`${root}/images/generations`, { model, prompt, n: 1, size: size?.join('x') }, bearer)
    else {
      const form = new FormData(); form.set('model', model); form.set('prompt', prompt); if (size) form.set('size', size.join('x'))
      refs.forEach((data, i) => form.append('image[]', new Blob([new Uint8Array(data)], { type: 'image/png' }), `ref-${i+1}.png`))
      result = await json(await request(`${root}/images/edits`, signal, { method: 'POST', headers: bearer, body: form }, key, proxyUrl))
    }
    if (service === 'compatible') {
      const item = z.object({ data: z.array(z.object({ b64_json: text.optional(), url: text.optional() })).length(1) }).parse(result).data[0]
      if (item.b64_json) return Buffer.from(item.b64_json, 'base64')
      return download(item.url, url => url.origin === new URL(root).origin)
    }
    return Buffer.from(openAIResult.parse(result).data[0].b64_json, 'base64')
  }
  if (service === 'google') {
    const result = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { contents: [{ role: 'user', parts: [...refs.map(data => ({ inlineData: { mimeType: 'image/png', data: data.toString('base64') } })), { text: prompt }] }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'], ...(ratio ? { imageConfig: { aspectRatio: ratio } } : {}) } }, { 'x-goog-api-key': key })
    const image = googleResult.parse(result).candidates[0]?.content.parts.find(p => p.inlineData)?.inlineData
    if (!image) throw new Error('Gemini 没有返回图像，请检查模型和提示词。')
    return Buffer.from(image.data, 'base64')
  }
  const result = await post('https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', { model, input: { messages: [{ role: 'user', content: [...inline().map(image => ({ image })), { text: prompt }] }] }, parameters: { n: 1, size: size?.join('*'), ...(negative ? { negative_prompt: negative } : {}) } }, bearer)
  return download(qwenResult.parse(result).output.choices[0]?.message.content.find(p => p.image)?.image, url => url.protocol === 'https:' && !url.port && oss.test(url.hostname))
}
