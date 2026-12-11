import { afterEach, expect, it, vi } from 'vitest';
import { fetchStreams } from './api.js';

afterEach(() => vi.unstubAllGlobals());

it('lists the streams the GCS receives', async () => {
    const fetch = vi.fn(async () => ({ status: 200, json: async () => [{ producer: 'a.front' }] }));
    vi.stubGlobal('fetch', fetch);
    expect(await fetchStreams()).toEqual({ data: [{ producer: 'a.front' }], error: null, aborted: false });
    expect(fetch.mock.calls[0][0]).toBe('/api/streams');
});

it('gives no data on failure', async () => {
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ status: 503, json: async () => ({ detail: 'down' }) })),
    );
    expect(await fetchStreams()).toEqual({ data: null, error: 'down', aborted: false });
});

it('resolves an aborted call with no error', async () => {
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
            throw new DOMException('aborted', 'AbortError');
        }),
    );
    expect(await fetchStreams(controller.signal)).toEqual({ data: null, error: null, aborted: true });
});
