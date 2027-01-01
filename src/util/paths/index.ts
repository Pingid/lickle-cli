import os from 'node:os'
import path from 'node:path'

export const cache_dir = (appName: string): string => {
  const env = typeof Bun !== 'undefined' ? Bun.env : process.env
  const home = os.homedir()

  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Caches', appName)
  }
  if (process.platform === 'win32') {
    const localAppData = env['LOCALAPPDATA'] ?? path.join(home, 'AppData', 'Local')
    return path.join(localAppData, appName, 'Cache')
  }
  const xdgCache = env['XDG_CACHE_HOME'] ?? path.join(home, '.cache')
  return path.join(xdgCache, appName)
}

export const config_dir = (appName: string): string => {
  const home = os.homedir()

  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Preferences', appName)
  }
  if (process.platform === 'win32') {
    const appData = Bun.env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming')
    return path.join(appData, appName, 'Config')
  }
  // Linux / Unix (XDG)
  const xdgConfig = Bun.env['XDG_CONFIG_HOME'] ?? path.join(home, '.config')
  return path.join(xdgConfig, appName)
}
