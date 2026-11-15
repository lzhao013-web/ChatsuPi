import { describe, expect, it } from 'vitest'
import { storagePaths } from './paths'

describe('三平台 XDG 路径约定（纯规则验证，不替代实机）', () => {
  it.each(['linux', 'darwin'] as const)('%s 使用 XDG 默认目录', (platform) => {
    expect(storagePaths('/home/test', platform, {}, '/legacy')).toEqual({ config: '/home/test/.config/chatsupi', data: '/home/test/.local/share/chatsupi', state: '/home/test/.local/state/chatsupi', cache: '/home/test/.cache/chatsupi', legacy: '/legacy/chatsupi.sqlite' })
  })
  it('Windows 使用原生路径分隔符，不依赖 APPDATA 保存业务数据', () => {
    expect(storagePaths('C:\\Users\\测试', 'win32', {}, 'C:\\old')).toEqual({ config: 'C:\\Users\\测试\\.config\\chatsupi', data: 'C:\\Users\\测试\\.local\\share\\chatsupi', state: 'C:\\Users\\测试\\.local\\state\\chatsupi', cache: 'C:\\Users\\测试\\.cache\\chatsupi', legacy: 'C:\\old\\chatsupi.sqlite' })
  })
  it.each(['linux', 'darwin'] as const)('%s 尊重各个绝对 XDG 变量，忽略相对路径和空值', (platform) => {
    const paths = storagePaths('/home/a', platform, { XDG_CONFIG_HOME: '/volume/settings', XDG_DATA_HOME: '/volume/data', XDG_STATE_HOME: 'relative', XDG_CACHE_HOME: '' }, '/legacy')
    expect(paths.config).toBe('/volume/settings/chatsupi'); expect(paths.data).toBe('/volume/data/chatsupi')
    expect(paths.state).toBe('/home/a/.local/state/chatsupi'); expect(paths.cache).toBe('/home/a/.cache/chatsupi')
  })
  it('Windows 尊重绝对 XDG 变量，拒绝把相对路径作为测试根目录', () => {
    expect(storagePaths('C:\\Users\\A', 'win32', { XDG_CONFIG_HOME: 'D:\\Settings' }, 'C:\\old').config).toBe('D:\\Settings\\chatsupi')
    expect(() => storagePaths('C:\\Users\\A', 'win32', { CHATSUPI_USER_DATA: 'relative' }, 'C:\\old')).toThrow('绝对路径')
  })
  it('测试根目录同时隔离配置、数据、状态和缓存，不接触真实 XDG 目录', () => {
    expect(storagePaths('/home/a', 'linux', { CHATSUPI_USER_DATA: '/tmp/isolated', XDG_DATA_HOME: '/real/data' }, '/real/old')).toEqual({ config: '/tmp/isolated/config', data: '/tmp/isolated/data', state: '/tmp/isolated/state', cache: '/tmp/isolated/cache', legacy: '/tmp/isolated/chatsupi.sqlite' })
  })
})
