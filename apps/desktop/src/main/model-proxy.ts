import { Dispatcher1Wrapper, ProxyAgent } from 'undici'

/** 只为当前连接的请求指定代理，不修改进程的默认网络。 */
export function modelProxyFetch(proxyUrl: string): typeof fetch {
  return async (input, init) => {
    const dispatcher = new ProxyAgent(proxyUrl)
    // Electron 内置 fetch 使用旧版分发回调，不能直接传入 Undici 8 的代理。
    const request = { ...init, dispatcher: new Dispatcher1Wrapper(dispatcher) }
    try {
      return await fetch(input, request)
    } finally {
      // 等待流结束再回收连接，但不能阻塞调用方读取响应流。
      void dispatcher.close()
    }
  }
}
