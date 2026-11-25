import type { CountText } from '@chatsupi/core/context-token-count'

// 只下载发布方的分词数据，不下载模型权重或执行仓库代码。修订号同时用于本地缓存版本。
const assets = {
  qwen: ['Qwen/Qwen3.5-9B', 'c202236235762e1c871ad0ccb60c8ee5ba337b9a', 12_807_982],
  deepseek: ['deepseek-ai/DeepSeek-V4.1-Flash', '314113f8a7dadb388215396ba5fbee2c610a04d6', 6_367_257],
  glm: ['zai-org/GLM-5', 'c183ef8c61faee82855eca1ed9bb3a9a7ce3b0b2', 20_217_442],
  kimi: ['moonshotai/Kimi-K3.1-Pro', 'd9e99b0792a5e93b78ea9bea62a68167e36ddd9e', 2_795_286, 'tiktoken.model'],
  minimax: ['MiniMaxAI/MiniMax-M3.1-Flash', 'ce7f4df87d2e05262f5775f373dac4772f134041', 9_731_500],
  gemma: ['google/gemma_pytorch', '014acb7ac4563a5f77c76d7ff98f31b568c16508', 4_689_074, 'gemma3_cleaned_262144_v2.spiece.model'],
  llama: ['deepseek-ai/DeepSeek-R1-Distill-Llama-8B', '6a6f4aa4197940add57724a7707d069478df56b1', 9_084_480],
  mistral: ['mistralai/Ministral-3-8B-Instruct-2512', 'd2ff65a33fc5f72d77a65a2bc366feefd44ca320', 17_077_420],
  mimo: ['XiaomiMiMo/MiMo-V2.6-Pro-RL', 'a066ba0057192126bd5d255f37138265fc1a435e', 11_423_823],
} as const

type Family = keyof typeof assets
export function tokenizerFamily(modelId: string): Family | null {
  // 命名空间不是底座。用名称边界匹配，先处理名称同时包含两个家族的蒸馏版。
  const name = modelId.toLowerCase().split('/').at(-1) ?? ''
  if (/(?:^|[^a-z0-9])(?:deepseek|mimo)[-_.].*(?:distill[-_.]qwen|r1[-_.]0528[-_.]qwen)/.test(name)) return 'qwen'
  if (/(?:^|[^a-z0-9])deepseek[-_.].*distill[-_.]llama/.test(name)) return 'llama'
  if (/(?:^|[^a-z0-9])qwen(?=\d|[^a-z0-9]|$)/.test(name)) return 'qwen'
  if (/(?:^|[^a-z0-9])deepseek(?=[^a-z0-9]|$)/.test(name)) return 'deepseek'
  if (/(?:^|[^a-z0-9])glm(?=\d|[^a-z0-9]|$)/.test(name)) return 'glm'
  if (/(?:^|[^a-z0-9])kimi(?=[^a-z0-9]|$)/.test(name)) return 'kimi'
  if (/(?:^|[^a-z0-9])minimax(?=[^a-z0-9]|$)/.test(name)) return 'minimax'
  if (/(?:^|[^a-z0-9])(?:gemini|gemma)(?=\d|[^a-z0-9]|$)/.test(name)) return 'gemma'
  if (/(?:^|[^a-z0-9])llama(?=\d|[^a-z0-9]|$)/.test(name)) return 'llama'
  if (/(?:^|[^a-z0-9])(?:mistral|ministral|mixtral|devstral|magistral|codestral|pixtral)(?=[^a-z0-9]|$)/.test(name)) return 'mistral'
  if (/(?:^|[^a-z0-9])mimo(?=[^a-z0-9]|$)/.test(name)) return 'mimo'
  return null
}

export function tokenizerAsset(family: Family) {
  const [repo, revision, bytes, file = 'tokenizer.json'] = assets[family]
  const url = family === 'gemma' ? `https://raw.githubusercontent.com/${repo}/${revision}/tokenizer/${file}`
    : `https://huggingface.co/${repo}/resolve/${revision}/${file}`
  return { url, cacheName: `${family}-${revision.slice(0, 12)}.${file}`, bytes }
}

export const tokenizerCacheNames = new Set((Object.keys(assets) as Family[]).map((family) => tokenizerAsset(family).cacheName))

// Kimi 官方预分词规则，转换成 JavaScript Unicode 正则。特殊标记按普通文本计数。
const nonHanUpper = String.raw`(?:(?!\p{Script=Han})[\p{Lu}\p{Lt}\p{Lm}\p{Lo}\p{M}])`
const nonHanLower = String.raw`(?:(?!\p{Script=Han})[\p{Ll}\p{Lm}\p{Lo}\p{M}])`
const contraction = "(?:'[sStTdD]|'[rR][eE]|'[vV][eE]|'[mM]|'[lL][lL])?"
const kimiPattern = [String.raw`\p{Script=Han}+`,
  String.raw`[^\r\n\p{L}\p{N}]?${nonHanUpper}*${nonHanLower}+${contraction}`,
  String.raw`[^\r\n\p{L}\p{N}]?${nonHanUpper}+${nonHanLower}*${contraction}`,
  String.raw`\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+`,
].join('|')

export async function loadFamilyCounter(family: Family, data: Buffer): Promise<CountText> {
  if (family === 'gemma') {
    const { SentencePieceProcessor } = await import('@sctg/sentencepiece-js')
    const tokenizer = new SentencePieceProcessor()
    await tokenizer.loadFromB64StringModel(data.toString('base64'))
    return (text) => tokenizer.encodeIds(text).length
  }
  if (family === 'kimi') {
    const { Tiktoken } = await import('js-tiktoken/lite')
    const rows = data.toString('utf8').trim().split(/\r?\n/)
    const vocab = rows.map((row, index) => {
      const [token, rank] = row.split(' ')
      if (!token || Number(rank) !== index) throw new Error('Kimi 词表格式不合法')
      return token
    })
    const tokenizer = new Tiktoken({ pat_str: kimiPattern, special_tokens: {}, bpe_ranks: `! 0 ${vocab.join(' ')}` })
    return (text) => tokenizer.encode(text, [], []).length
  }
  const { Tokenizer } = await import('@huggingface/tokenizers')
  const tokenizer = new Tokenizer(JSON.parse(data.toString('utf8')) as object, {})
  return (text) => tokenizer.encode(text, { add_special_tokens: false }).ids.length
}
