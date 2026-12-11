import { afterEach, expect, it, vi } from 'vitest';
import { fetchFlowMetrics } from './api.js';

afterEach(() => vi.unstubAllGlobals());

const stubFetch = (status, body) => {
    const fetch = vi.fn(async () => ({ status, json: async () => body }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
};

it("reads a vehicle's flow with its numbers over a window", async () => {
    const fetch = stubFetch(200, { state: 'ok' });
    expect(await fetchFlowMetrics('alpha one', '5m')).toEqual({ data: { state: 'ok' }, error: null, aborted: false });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/metrics/flow?vehicle=alpha+one&window=5m');
    expect(init.method).toBe('GET');
});

it("gives the server's reason on failure", async () => {
    stubFetch(404, { detail: 'no vehicle alpha' });
    expect(await fetchFlowMetrics('alpha', '1m')).toEqual({ data: null, error: 'no vehicle alpha', aborted: false });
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
    expect(await fetchFlowMetrics('alpha', '1m', controller.signal)).toEqual({
        data: null,
        error: null,
        aborted: true,
    });
});
