import { posix, win32 } from 'node:path'

export interface StoragePaths { config: string; data: string; state: string; cache: string; legacy: string }
/** XDG 是三平台共用的产品约定，环境变量中的相对路径按规范忽略。 */
export function storagePaths(home: string, platform: NodeJS.Platform, env: Record<string, string | undefined>, legacyUserData: string): StoragePaths {
  const path = platform === 'win32' ? win32 : posix
  if (env.CHATSUPI_USER_DATA) {
    const root = env.CHATSUPI_USER_DATA
    if (!path.isAbsolute(root)) throw new Error('CHATSUPI_USER_DATA 必须是绝对路径')
    return { config: path.join(root, 'config'), data: path.join(root, 'data'), state: path.join(root, 'state'), cache: path.join(root, 'cache'), legacy: path.join(root, 'chatsupi.sqlite') }
  }
  const base = (key: string, fallback: string) => env[key] && path.isAbsolute(env[key]!) ? env[key]! : path.join(home, fallback)
  return { config: path.join(base('XDG_CONFIG_HOME', '.config'), 'chatsupi'), data: path.join(base('XDG_DATA_HOME', '.local/share'), 'chatsupi'),
    state: path.join(base('XDG_STATE_HOME', '.local/state'), 'chatsupi'), cache: path.join(base('XDG_CACHE_HOME', '.cache'), 'chatsupi'), legacy: path.join(legacyUserData, 'chatsupi.sqlite') }
}
