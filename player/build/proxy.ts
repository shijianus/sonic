import type { ProxyOptions } from 'vite'

type ProxyItem = [string, string]

type ProxyList = ProxyItem[]

type ProxyTargetList = Record<string, ProxyOptions>

/**
 * 创建代理，用于解析 .env.development 代理配置
 * @param list
 */
export function createProxy(list: ProxyList = []) {
  const ret: ProxyTargetList = {}
  for (const [prefix, target] of list) {
    const httpsRE = /^https:\/\//
    const isHttps = httpsRE.test(target)

    // Sonic 网关本身挂在 /api；仅当目标已含该前缀时才剥离，避免 /api/api。
    const keepApi = prefix === '/api' && !new URL(target).pathname.replace(/\/+$/, '').endsWith('/api')
    ret[prefix] = {
      target,
      changeOrigin: true,
      ws: true,
      rewrite: path => keepApi ? path : path.slice(prefix.length),
      // https is require secure=false
      ...(isHttps ? { secure: false } : {}),
    }
  }
  return ret
}
