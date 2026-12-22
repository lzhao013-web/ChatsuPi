import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { resolveDrawingOptions, extraParameters, mediaRoot, framePixels, maxDrawingBytes, type Drawing, type ImagePreset } from '@chatsupi/core/illustration'
import { bytes, json, jsonBody, request } from './http'

const text = z.string().min(1)
const images = z.object({ data: z.array(z.object({ b64_json: text.optional(), url: text.optional() })).length(1) })
const googleResult = z.object({ candidates: z.array(z.object({ content: z.object({ parts: z.array(z.object({ inlineData: z.object({ data: text }).optional() })) }) })) })
const qwenResult = z.object({ output: z.object({ choices: z.array(z.object({ message: z.object({ content: z.array(z.object({ image: text.optional() })) }) })) }) })
const oss = /^[-\w]+\.oss[-.][\w-]+\.aliyuncs\.com$/i
const chatMessage = z.object({ choices: z.array(z.object({ message: z.object({
  images: z.array(z.object({ image_url: z.object({ url: text }) })).optional(),
  content: z.union([z.string(), z.array(z.object({ image_url: z.object({ url: text }).optional() }))]).nullish(),
}) })).min(1) })
export type DownloadImage = (signal: AbortSignal) => Promise<Buffer>
export class CloudTaskFailure extends Error {}
const resultLimit = Math.ceil(maxDrawingBytes / 3) * 4 + 1024 * 1024
function decode(value: string) {
  const data = value.replace(/^data:image\/(?:png|jpeg|jpg);base64,/i, '')
  if (!data || data.length > Math.ceil(maxDrawingBytes / 3) * 4 || /[^a-zA-Z0-9+/=\r\n]/.test(data)) throw new Error('成图编码无效或超出大小限制。')
  const buffer = Buffer.from(data, 'base64')
  if (!buffer.length || buffer.length > maxDrawingBytes) throw new Error('成图为空或超过 64 MiB。')
  return buffer
}
function checkedUrl(address: string | undefined, allowed: (url: URL) => boolean) {
  const url = address && URL.parse(address)
  if (!url || url.username || url.password || !allowed(url)) throw new Error('服务未返回受支持的图片下载地址。')
  return url
}
const hosts = (re: RegExp) => (url: URL) => url.protocol === 'https:' && !url.port && re.test(url.hostname)

export async function cloudImage(preset: Exclude<ImagePreset, { service: 'comfy' }>, drawing: Drawing, refs: Buffer[], key: string, signal: AbortSignal, proxyUrl?: string, onDownload?: (download: DownloadImage, polling?: boolean) => void) {
  const { model, service } = preset, { prompt, negative } = drawing
  const { limits, frame, params } = resolveDrawingOptions(preset, drawing, refs.length)
  const { ratio, tier } = frame, size = framePixels(limits, frame)
  const post = (url: string, value: unknown, auth: Record<string, string>) => request(url, signal, { ...jsonBody(value), headers: { 'Content-Type': 'application/json', ...auth } }, key, proxyUrl).then(response => json(response, resultLimit))
  const bearer: Record<string,string> = key ? { Authorization: `Bearer ${key}` } : {}
  const inline = () => refs.map(data => `data:image/png;base64,${data.toString('base64')}`)
  const asImage = (url: string) => ({ type: 'image_url', image_url: { url } })
  const download = (address: string | undefined, allowed: (url: URL) => boolean, current = signal) => {
    const url = checkedUrl(address, allowed)
    const fetchResult: DownloadImage = async s => bytes(await request(url, s, {}, undefined, proxyUrl), maxDrawingBytes)
    onDownload?.(fetchResult)
    return fetchResult(current)
  }
  const extra = service === 'compatible' ? extraParameters(preset.extra) : {}
  if (service === 'webui') {
    const result = await post(`http://127.0.0.1:${preset.port}/sdapi/v1/${refs.length ? 'img2img' : 'txt2img'}`, {
      ...params, prompt, negative_prompt: negative, width: size?.[0], height: size?.[1], batch_size: 1, n_iter: 1,
      init_images: refs.length ? inline() : undefined, override_settings: model ? { sd_model_checkpoint: model } : undefined,
      override_settings_restore_afterwards: true, save_images: false,
    }, {})
    return decode(z.object({ images: z.array(text).length(1) }).parse(result).images[0])
  }
  if (service === 'novelai') {
    const [width, height] = size ?? [1024, 1024]
    const caption = (base_caption: string) => ({ caption: { base_caption, char_captions: [] }, use_coords: false, use_order: true })
    const v4 = model.startsWith('nai-diffusion-4')
    const result = await post('https://image.novelai.net/ai/generate-image', { model, action: 'generate', input: prompt, parameters: {
      params_version: v4 ? 3 : 1, n_samples: 1, width, height, sampler: 'k_euler_ancestral', steps: 28, scale: 5,
      image_format: 'png', negative_prompt: negative, ...params,
      ...(v4 && { v4_prompt: caption(prompt), v4_negative_prompt: caption(negative) }),
    } }, { ...bearer, Accept: 'application/json' })
    return decode(z.object({ images: z.array(z.object({ image: text })).length(1) }).parse(result).images[0].image)
  }
  if (service === 'openrouter') {
    const result = await post('https://openrouter.ai/api/v1/images', { model, prompt, ...params, aspect_ratio: ratio, size: size?.join('x'), n: 1,
      response_format: 'b64_json', input_references: refs.length ? inline().map(asImage) : undefined }, bearer)
    return decode(text.parse(images.parse(result).data[0].b64_json))
  }
  if (service === 'fal') {
    const [width, height] = size ?? [1024, 1024]
    const result = await post(`https://fal.run/${model}`, { prompt, ...params, num_images: 1, sync_mode: true, image_size: { width, height } }, { Authorization: `Key ${key}` })
    const { url } = z.object({ images: z.array(z.object({ url: text })).length(1) }).parse(result).images[0]
    return url.startsWith('data:') ? decode(url) : download(url, hosts(/(^|\.)fal\.media$/))
  }
  if (service === 'replicate') {
    const root = 'https://api.replicate.com/v1'
    const task = await post(`${root}/models/${model}/predictions`, { input: { prompt, aspect_ratio: ratio, num_outputs: 1, output_format: 'png', ...params } }, bearer)
    const { id } = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]+$/) }).parse(task)
    const collect: DownloadImage = async s => {
      for (;;) {
        const result = await json(await request(`${root}/predictions/${id}`, s, { headers: bearer }, key, proxyUrl))
        const { status, output } = z.object({ status: text, output: z.unknown().optional() }).parse(result)
        if (status === 'succeeded') return download(z.array(text).length(1).parse(output)[0], hosts(/(^|\.)replicate\.delivery$/), s)
        if (!['starting', 'processing'].includes(status)) throw new CloudTaskFailure('Replicate 未能完成绘图，请在服务端核对任务状态。')
        await setTimeout(1200, undefined, { signal: s })
      }
    }
    onDownload?.(collect, true)
    return collect(signal)
  }
  if (service === 'bfl') {
    const headers = { 'x-key': key }
    const inputs = Object.fromEntries(refs.map((b, i) => [i ? `input_image_${i+1}` : 'input_image', b.toString('base64')]))
    const task = await post(`https://api.bfl.ai/v1/${model}`, { prompt, width: size?.[0], height: size?.[1], ...inputs, ...params }, headers)
    const poll = checkedUrl(z.object({ polling_url: text }).parse(task).polling_url, hosts(/^api(?:\.[\w-]+)*\.bfl\.ai$/))
    const collect: DownloadImage = async s => {
      for (;;) {
        const data = await json(await request(poll, s, { headers }, key, proxyUrl))
        const { status, result } = z.object({ status: text, result: z.unknown().optional() }).parse(data)
        if (status === 'Ready') return download(z.object({ sample: text }).parse(result).sample, hosts(/^delivery\.[\w-]+\.bfl\.ai$/), s)
        if (status !== 'Pending') throw new CloudTaskFailure('FLUX 未能完成绘图，请在服务端核对任务状态。')
        await setTimeout(1200, undefined, { signal: s })
      }
    }
    onDownload?.(collect, true)
    return collect(signal)
  }
  if (service === 'seedream') {
    const result = await post('https://ark.cn-beijing.volces.com/api/v3/images/generations', { model, prompt, ...params, size: tier ?? size?.join('x'), response_format: 'b64_json', image: refs.length ? inline() : undefined }, bearer)
    return decode(text.parse(images.parse(result).data[0].b64_json))
  }
  if (service === 'siliconflow') {
    const [image, image2, image3] = inline()
    const result = await post('https://api.siliconflow.cn/v1/images/generations', { model, prompt, ...params, negative_prompt: negative || undefined,
      image_size: size?.join('x'), image, image2, image3 }, bearer)
    const item = z.object({ images: z.array(z.object({ url: text })).length(1) }).parse(result).images[0]
    return download(item.url, url => url.protocol === 'https:' && !url.port && (oss.test(url.hostname) || url.hostname.endsWith('.siliconflow.cn')))
  }
  if (service === 'google' || (service === 'compatible' && preset.protocol === 'gemini')) {
    const root = service === 'compatible' ? mediaRoot(preset.baseUrl) : 'https://generativelanguage.googleapis.com/v1beta'
    const { imageSize, ...custom } = params
    const result = await post(`${root}/models/${encodeURIComponent(model)}:generateContent`, {
      contents: [{ role: 'user', parts: [...refs.map(data => ({ inlineData: { mimeType: 'image/png', data: data.toString('base64') } })), { text: prompt }] }],
      generationConfig: { ...extra, ...custom, responseModalities: ['TEXT', 'IMAGE'], imageConfig: ratio || imageSize ? { aspectRatio: ratio, imageSize } : undefined },
    }, key ? { 'x-goog-api-key': key } : {})
    const image = googleResult.parse(result).candidates[0]?.content.parts.find(p => p.inlineData)?.inlineData
    if (!image) throw new Error('Gemini 没有返回图像，请检查模型和提示词。')
    return decode(image.data)
  }
  if (service === 'compatible' && preset.protocol === 'chat') {
    const root = mediaRoot(preset.baseUrl)
    const content = refs.length ? [...inline().map(asImage), { type: 'text', text: prompt }] : prompt
    const { modalities, image_size, ...custom } = params
    const result = await post(`${root}/chat/completions`, { ...extra, ...custom, model, messages: [{ role: 'user', content }], stream: false,
      modalities: typeof modalities === 'string' ? modalities.split(',') : undefined,
      image_config: ratio || image_size ? { aspect_ratio: ratio, image_size } : undefined }, bearer)
    const message = chatMessage.parse(result).choices[0].message
    const link = message.images?.[0]?.image_url.url ?? (typeof message.content === 'string'
      ? /^!\[[^\]]*\]\(([^\s]+)\)$/.exec(message.content.trim())?.[1] ?? message.content.trim()
      : message.content?.find(p => p.image_url)?.image_url?.url)
    return link?.startsWith('data:') ? decode(link) : download(link, url => url.origin === new URL(root).origin)
  }
  if (service === 'openai' || service === 'compatible') {
    const root = service === 'compatible' ? mediaRoot(preset.baseUrl) : 'https://api.openai.com/v1'
    const fields = { ...extra, ...params, model, prompt, size: tier ?? size?.join('x') }
    let result: unknown
    if (!refs.length) result = await post(`${root}/images/generations`, { ...fields, n: 1 }, bearer)
    else {
      const form = new FormData()
      for (const [name, value] of Object.entries(fields)) if (value !== undefined) form.set(name, String(value))
      refs.forEach((data, i) => form.append('image[]', new Blob([new Uint8Array(data)], { type: 'image/png' }), `ref-${i+1}.png`))
      result = await json(await request(`${root}/images/edits`, signal, { method: 'POST', headers: bearer, body: form }, key, proxyUrl), resultLimit)
    }
    const item = images.parse(result).data[0]
    if (item.b64_json) return decode(item.b64_json)
    if (service === 'compatible') return download(item.url, url => url.origin === new URL(root).origin)
    throw new Error('OpenAI 未返回图片数据。')
  }
  const host = service === 'dashscope' ? `${preset.workspace}.cn-beijing.maas.aliyuncs.com` : 'token-plan.cn-beijing.maas.aliyuncs.com'
  const result = await post(`https://${host}/api/v1/services/aigc/multimodal-generation/generation`, { model, input: { messages: [{ role: 'user', content: [...inline().map(image => ({ image })), { text: prompt }] }] }, parameters: { ...params, n: 1, size: size?.join('*'), ...(negative ? { negative_prompt: negative } : {}) } }, bearer)
  return download(qwenResult.parse(result).output.choices[0]?.message.content.find(p => p.image)?.image, url => url.protocol === 'https:' && !url.port && oss.test(url.hostname))
}
