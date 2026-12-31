import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSonicMemoryCacheForTest } from '../functions/_lib/sonic/cache';
import { getObservabilitySnapshot } from '../functions/_lib/sonic/observability';
import { resolvePlayableStream } from '../functions/_lib/sonic/native-protocols';
import { onRequest as stream } from '../functions/api/music/stream';
import { handleUpstreamEndpoint } from '../functions/_lib/sonic/upstream';
import { toCanonicalTrack, canonicalToSonicTrack } from '../functions/_lib/sonic/recommend/track-canonical';
import { normalizeAccountMutation } from '../functions/_lib/account/library';
import { onRequest as resolveStream } from '../functions/api/sonic/resolve/stream';
import type { AppEnv } from '../functions/_lib/types';

const env: AppEnv = {
  SONIC_ENV: 'test', SONIC_CONTENT_POLICY: 'strict-allowlist',
  SONIC_ALLOWED_SOURCES: 'netease,kugou,kuwo', SONIC_ENABLE_FREE_CROSS_MATCH: '1',
  SONIC_ENABLE_GDSTUDIO: '0', SONIC_CROSS_BUDGET_MS: '500', SONIC_TIMEOUT_MS: '2000',
};
const track = { id: '1234', source: 'netease', title: 'Track', artist: 'Artist', durationSec: 180 };
const mediaUrl = 'https://audio.kuwo.cn/track.mp3';
const searchHit = () => Response.json({ abslist: [{ MUSICRID: 'MUSIC_777', SONGNAME: track.title, ARTIST: track.artist, DURATION: '180' }] });
const media = (total: number | '*' = 6000000) => new Response(null, { status: 206, headers: {
  'Content-Type': 'audio/mpeg', 'Content-Range': `bytes 0-0/${total}`, 'Content-Length': '1',
} });
const upstream = vi.fn<typeof fetch>();
beforeEach(() => {
  clearSonicMemoryCacheForTest();
  upstream.mockReset();
  vi.stubGlobal('fetch', upstream);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearSonicMemoryCacheForTest();
});

describe('playable stream resolution under partial upstream failure', () => {
  it('preserves the verified recording and duration through legacy song search', async () => {
    upstream.mockImplementation(async () => Response.json({ code: 200, result: { songs: [] } }));
    const url = new URL('http://127.0.0.1/api/cloudsearch?keywords=sonic&type=1');
    const response = await handleUpstreamEndpoint('cloudsearch', url, new Request(url), {
      ...env, SONIC_ALLOWED_SOURCES: 'synthetic,netease', SONIC_ENABLE_SYNTHETIC_TEST_SOURCE: '1',
    });
    const body = await response.json();
    const song = body.result.songs.find((item: { id: string }) => item.id === 'syn-440hz');
    expect(song).toMatchObject({
      dt: 12000, platformId: 'syn-440hz', sources: [{ platform: 'synthetic', platformId: 'syn-440hz' }],
    });
    expect(Object.fromEntries(new URL(song.streamUrl, url).searchParams)).toMatchObject({
      source: 'synthetic', id: 'syn-440hz', duration: '12',
    });
  });

  it('uses the known short recording duration for recommendations and quality options', async () => {
    const canonical = toCanonicalTrack({ id: 'short', platform: 'kugou', title: 'Track', artist: 'Artist', duration: 60 })!;
    const song = canonicalToSonicTrack(canonical);
    for (const path of [song.streamUrl, ...song.qualities!.map(option => option.streamUrl)]) {
      expect(new URL(path!, 'http://127.0.0.1').searchParams.get('duration')).toBe('60');
    }
    upstream.mockResolvedValueOnce(Response.json({ url: 'https://audio.kugou.com/short.mp3', bitRate: '128' }))
      .mockResolvedValueOnce(media(960000));
    const params = new URL(song.streamUrl!, 'http://127.0.0.1').searchParams;
    const result = await resolvePlayableStream({
      source: params.get('source')!, id: params.get('id')!, durationSec: Number(params.get('duration')), allowTrial: false,
    }, { ...env, SONIC_ALLOWED_SOURCES: 'kugou' });
    expect(result).toMatchObject({ streamType: 'full', size: 960000, resolvedId: 'short' });
  });

  it('syncs only bounded source bindings, never file contents or temporary playback links', () => {
    const normalize = (extra: object) => normalizeAccountMutation({
      operationId: 'local-test', baseVersion: 1, operations: [{
        type: 'upsert', collection: 'likedSongs', id: '42', value: { id: '42', name: 'Track', ...extra },
      }],
    }).operations[0].value;
    const pair = { platform: 'qq', platformId: 'q1' };
    const sources = [{ ...pair, token: 'secret', url: 'blob:local' }, { platform: 'qq', platformId: 'data?token=secret' }];
    expect(normalize({ sources, fullOnly: true })).toEqual({ id: '42', name: 'Track', sources: [pair], fullOnly: true });
    expect(normalize({ sources, isLocal: true, file: 'ignored' })).toEqual({ id: '42', name: 'Track', isLocal: true });
    expect(normalize({ sources: [] })?.sources).toEqual([]);
    expect(normalize({ sources: Array(100).fill(pair) })?.sources).toHaveLength(16);
  });

  it('counts missing tracks separately from invalid media targets without recording parameters', async () => {
    const before = getObservabilitySnapshot(env).stream.errors;
    for (const [query, code] of [
      ['id=&title=%20', 'MISSING_TRACK'],
      ['target=invalid-private-fixture', 'INVALID_STREAM_TARGET'],
    ]) {
      const request = new Request(`http://127.0.0.1/api/music/stream?${query}`);
      const response = await stream({ request, env });
      expect(response.status).toBe(400);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toMatchObject({ ok: false, details: { code } });
    }
    const after = getObservabilitySnapshot(env).stream.errors;
    expect(after['400_missing_track']).toBe(before['400_missing_track'] + 1);
    expect(after['400_invalid_target']).toBe(before['400_invalid_target'] + 1);
    expect(JSON.stringify(after)).not.toContain('private-fixture');
    expect(upstream).not.toHaveBeenCalled();
  });

  it('accepts a full audio response to a one-byte size probe and cancels its body', async () => {
    const cancel = vi.fn();
    upstream.mockResolvedValueOnce(new Response(mediaUrl)).mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), {
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '6000000' },
    }));
    const result = await resolvePlayableStream({ source: 'kuwo', id: '777' }, env);
    expect(cancel).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ url: mediaUrl, streamType: 'full', size: 6000000 });
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it('returns the verified match without waiting for a stalled catalog and caches only that match', async () => {
    vi.useFakeTimers();
    let slow: AbortSignal | null | undefined;
    upstream.mockImplementation(async (input, init) => {
      const host = new URL(String(input)).hostname;
      if (host === 'mobilecdn.kugou.com') {
        slow = init?.signal;
        return new Promise((_resolve, reject) => slow!.addEventListener('abort', () => reject(slow!.reason)));
      }
      if (host === 'search.kuwo.cn') return searchHit();
      if (host === 'antiserver.kuwo.cn') return new Response(mediaUrl);
      if (String(input) === mediaUrl) return media();
      return Response.json({ code: 200, data: [{ url: null }] });
    });
    const done = vi.fn();
    const pending = resolvePlayableStream(track, env).then(done, done);
    await vi.advanceTimersByTimeAsync(100);
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ url: mediaUrl, resolvedId: '777' }));
    expect(slow?.aborted).toBe(true);
    await pending;
    const calls = upstream.mock.calls.length;
    expect(await resolvePlayableStream(track, env)).toMatchObject({ url: mediaUrl, resolvedId: '777' });
    expect(upstream).toHaveBeenCalledTimes(calls);
  });

  it('preserves the official preview when optional matching exceeds its budget', async () => {
    vi.useFakeTimers();
    upstream.mockResolvedValueOnce(Response.json({ code: 200, data: [{
      url: 'https://m1.music.126.net/preview.mp3', freeTrialInfo: { start: 0, end: 25 },
    }] })).mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signal.addEventListener('abort', () => reject(signal.reason));
    }));
    const done = vi.fn();
    const pending = resolvePlayableStream(track, env).then(done, done);
    await vi.advanceTimersByTimeAsync(550);
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ streamType: 'trial', trialDuration: 25 }));
    await pending;
  });

  it('does not remember a transport failure as a missing song', async () => {
    const single = { ...env, SONIC_ALLOWED_SOURCES: 'netease,kuwo' };
    upstream.mockImplementation(async input => {
      const host = new URL(String(input)).hostname;
      if (host === 'search.kuwo.cn') return new Response(null, { status: 503 });
      return Response.json({ code: 200, data: [{ url: null }] });
    });
    const request = new Request('http://127.0.0.1/api/music/stream?id=1234&source=netease&title=Track&artist=Artist&duration=180');
    const failed = await stream({ request, env: single });
    expect(failed.status).toBe(503);
    expect(failed.headers.get('cache-control')).toBe('no-store');
    upstream.mockResolvedValueOnce(Response.json({ code: 200, data: [{ url: 'https://m1.music.126.net/recovered.mp3' }] }));
    expect((await resolvePlayableStream(track, single))?.url).toContain('recovered.mp3');
  });

  it.each(['qq', 'kugou'])('retries a failed %s probe and uses the returned bitrate and range total', async source => {
    const single = { ...env, SONIC_ALLOWED_SOURCES: source };
    const urlResult = (name: string) => Response.json(source === 'qq'
      ? { req_0: { data: { midurlinfo: [{ purl: `${name}.m4a`, br: 128000 }] } } }
      : { url: `https://audio.kugou.com/${name}.mp3`, bitRate: '128' });
    upstream.mockResolvedValueOnce(urlResult('old'))
      .mockResolvedValueOnce(new Response(null, { status: source === 'qq' ? 503 : 429 }))
      .mockResolvedValueOnce(urlResult('fresh')).mockResolvedValueOnce(media(2_880_000));
    const allowTrial = source === 'kugou';
    const request = new Request(`http://127.0.0.1/api/music/stream?id=1234&source=${source}&duration=180&allowTrial=${Number(allowTrial)}`);
    const failed = await stream({ request, env: single });
    expect(failed.status).toBe(503);
    expect(failed.headers.get('cache-control')).toBe('no-store');
    const result = await resolvePlayableStream({ id: '1234', source, durationSec: 180, allowTrial }, single);
    expect(result).toMatchObject({ url: expect.stringContaining('/fresh.'), streamType: 'full', size: 2_880_000 });
    expect(upstream).toHaveBeenCalledTimes(4);
  });

  it('does not treat a 206 slice length or the catalog file size as a verified full stream', async () => {
    const opts = { id: 'kg', source: 'kugou', durationSec: 180 };
    const info = { url: 'https://audio.kugou.com/clip.mp3', fileSize: 6_000_000 };
    upstream.mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(media('*'))
      .mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(media(480_000))
      .mockResolvedValueOnce(Response.json({ ...info, isFreePart: 1 })).mockResolvedValueOnce(media());
    expect(await resolvePlayableStream(opts, env)).toMatchObject({ url: '', streamType: 'unavailable', transient: true });
    expect(await resolvePlayableStream(opts, env)).toMatchObject({ streamType: 'trial', size: 480_000 });
    expect(await resolvePlayableStream({ ...opts, allowTrial: false }, env)).toMatchObject({ url: '', streamType: 'unavailable' });
    expect(upstream).toHaveBeenCalledTimes(6);
  });

  it('leaves time to return an official preview when optional song details stall', async () => {
    vi.useFakeTimers();
    let details: AbortSignal | null | undefined;
    upstream.mockResolvedValueOnce(Response.json({ code: 200, data: [{
      url: 'https://m1.music.126.net/preview.mp3', freeTrialInfo: { start: 0, end: 25 },
    }] })).mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      details = init?.signal;
      details!.addEventListener('abort', () => reject(details!.reason));
    }));
    const pending = resolvePlayableStream({ id: track.id, source: track.source }, { ...env, SONIC_TIMEOUT_MS: '500' });
    const assertion = expect(pending).resolves.toMatchObject({ streamType: 'trial', trialDuration: 25 });
    await vi.advanceTimersByTimeAsync(500);
    expect(details?.aborted).toBe(true);
    await assertion;
  });

  it('searches the allowed catalog for a title without ID and upgrades its VOD media URL', async () => {
    const single = { ...env, SONIC_ALLOWED_SOURCES: 'netease' };
    upstream.mockResolvedValueOnce(Response.json({ result: { songs: [{
      id: 1234, name: track.title, ar: [{ name: track.artist }], dt: 180000,
    }] } })).mockResolvedValueOnce(Response.json({ code: 200, data: [{
      url: 'http://a.vod.126.net/example.mp3', br: 128000,
    }] })).mockResolvedValueOnce(media(2_880_000));
    expect(await resolvePlayableStream({ ...track, id: '' }, single)).toMatchObject({
      resolvedId: '1234', resolvedSource: 'netease', url: 'https://a.vod.126.net/example.mp3', streamType: 'full',
    });
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it('uses the prefixed identity at the engine policy gate, not the default provider', async () => {
    const engine = { ...env, SONIC_ENGINE_SECRET: 'test-only-engine-key-for-local-fixture', SONIC_ALLOWED_SOURCES: 'kuwo' };
    upstream.mockResolvedValueOnce(new Response(mediaUrl)).mockResolvedValueOnce(media());
    const request = new Request('http://127.0.0.1/api/sonic/resolve/stream?id=kuwo:777', {
      headers: { 'X-Sonic-Engine-Key': engine.SONIC_ENGINE_SECRET },
    });
    const result = await resolveStream({ request, env: engine });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ data: { resolvedSource: 'kuwo', resolvedId: '777' } });
  });
});
