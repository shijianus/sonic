import { describe, it, expect } from 'vitest'
import { getSonicConfig, ncmRealIpParam, SONIC_UA } from '../functions/_lib/sonic/config'
import { resolveSongSourceIdentity } from '../functions/_lib/sonic/licensing'
import type { AppEnv } from '../functions/_lib/types'

describe('Sonic configuration parity', () => {
  it('keeps the canonical cross-match switch authoritative', () => {
    const off = getSonicConfig({
      SONIC_ENABLE_FREE_CROSS_MATCH: '0',
      SONIC_ENABLE_FREE_MATCH: '1',
    } as AppEnv)
    expect(off.enableFreeCrossMatch).toBe(false)

    const on = getSonicConfig({
      SONIC_ENABLE_FREE_CROSS_MATCH: '1',
      SONIC_ENABLE_FREE_MATCH: '0',
    } as AppEnv)
    expect(on.enableFreeCrossMatch).toBe(true)
  })

  it('reads the legacy alias when the canonical name is absent or empty', () => {
    expect(getSonicConfig({ SONIC_ENABLE_FREE_MATCH: '0' } as AppEnv).enableFreeCrossMatch).toBe(false)
    expect(
      getSonicConfig({ SONIC_ENABLE_FREE_CROSS_MATCH: '', SONIC_ENABLE_FREE_MATCH: '0' } as AppEnv)
        .enableFreeCrossMatch,
    ).toBe(false)
  })

  it('leaves the optional NetEase egress address unset unless configured', () => {
    expect(getSonicConfig({} as AppEnv).realIp).toBe('')
    expect(ncmRealIpParam('')).toBe('')
    expect(ncmRealIpParam('198.51.100.9')).toBe('&realIP=198.51.100.9')
    expect(ncmRealIpParam('198.51.100.9&token=x')).toBe('&realIP=198.51.100.9%26token%3Dx')
  })

  it.each([
    ['qq:0039MnYb0qxYig', 'netease', { source: 'qq', id: '0039MnYb0qxYig' }],
    ['tencent:0039MnYb0qxYig', undefined, { source: 'qq', id: '0039MnYb0qxYig' }],
    ['ncm:186016', 'qq', { source: 'netease', id: '186016' }],
    ['0039MnYb0qxYig', 'qq', { source: 'qq', id: '0039MnYb0qxYig' }],
  ])('keeps provider and track identity paired for %s', (id, source, pair) => {
    expect(resolveSongSourceIdentity(source ?? null, id)).toEqual(pair)
  })

  it('keeps cross-source matching enabled by default', () => {
    expect(getSonicConfig({} as AppEnv).enableFreeCrossMatch).toBe(true)
  })

  it('reports a single 2.2.0 gateway user agent', () => {
    expect(SONIC_UA.startsWith('Sonic/2.2.0 ')).toBe(true)
  })
})
