/** 只从状态码或已知网络错误码生成提示，服务商正文和地址不进入聊天记录。 */
export function modelHttpError(status: number, action = '模型请求失败'): string {
  const reason = status === 401 ? '认证失败，请检查 API Key、登录状态或免鉴权设置。'
    : status === 403 ? '访问被拒绝，请检查账户和模型权限。'
    : status === 404 ? '未找到接口或模型，请检查接口地址和模型 ID。'
    : status === 429 ? '请求频率过高或额度不足，请检查额度或稍后重试。'
    : status === 408 || status === 504 ? '模型服务响应超时，请检查服务状态。'
    : status >= 500 ? '模型服务异常，请稍后重试。' : '请检查模型 ID、参数和请求方式。'
  return `${action}（HTTP ${status}），${reason}`
}

export function modelNetworkError(error: unknown): string {
  const cause = error instanceof Error ? error.cause : undefined
  const failure = cause ?? error
  const code = failure && typeof failure === 'object' && 'code' in failure ? failure.code : null
  switch (code) {
    case 'ECONNREFUSED': return '连接被拒绝，请检查模型服务是否已启动，以及地址和端口是否正确。'
    case 'ENOTFOUND': case 'EAI_AGAIN': return '无法解析服务地址，请检查域名和网络连接。'
    case 'ETIMEDOUT': case 'UND_ERR_CONNECT_TIMEOUT': case 'UND_ERR_HEADERS_TIMEOUT': case 'UND_ERR_BODY_TIMEOUT':
      return '模型请求超时，请检查网络、模型服务和超时设置。'
    default: return '无法完成模型请求，请检查服务地址、网络和代理设置。'
  }
}
