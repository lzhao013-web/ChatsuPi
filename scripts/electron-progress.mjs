import { subscribe } from 'node:diagnostics_channel'
import { setInterval } from 'node:timers'

// 只在官方安装器子进程中观察 Node fetch 的传输量，不读取响应正文、记录地址或改变下载行为。
const start = Date.now()
let active, total, received = 0
const size = bytes => `${(bytes / 1048576).toFixed(1)} MiB`
subscribe('undici:request:headers', ({ request, response }) => {
  if (response.statusCode !== 200 || !Array.isArray(response.headers)) return
  const headers = response.headers
  const index = headers.findIndex((value, i) => i % 2 === 0 && String(value).toLowerCase() === 'content-length')
  active = request
  received = 0
  total = index < 0 ? 0 : Number(headers[index + 1])
})
subscribe('undici:request:bodyChunkReceived', ({ request, chunk }) => {
  if (request === active) received += chunk.byteLength
})
subscribe('undici:request:trailers', ({ request }) => {
  if (request !== active) return
  if (received) console.log(`已接收 ${size(received)}，等待安装器校验和解压。`)
  active = undefined
})
setInterval(() => {
  const elapsed = Math.round((Date.now() - start) / 1000)
  const progress = active && received ? `已接收 ${size(received)}${total > 0 ? ` / ${size(total)}` : ''}` : '仍在安装'
  console.log(`Electron ${progress}，已等待 ${elapsed} 秒。`)
}, 15000).unref()
