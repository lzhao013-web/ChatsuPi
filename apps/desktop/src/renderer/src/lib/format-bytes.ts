const format = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
export function formatBytes(bytes: number) {
  const index = bytes ? Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024))) : 0
  return `${format.format(bytes / 1024 ** index)} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][index]}`
}
