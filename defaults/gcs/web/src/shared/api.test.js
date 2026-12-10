import { describe, it, expect, afterEach, vi } from 'vitest';
import { get, post, put, request, wsUrl } from './api.js';

afterEach(() => {
    vi.unstubAllGlobals();
});

function stubFetch(impl) {
    const fetch = vi.fn(impl);
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

const reply = (status, body) => async () => ({ status, json: async () => body });
const notJSON = (status) => async () => ({ status, json: async () => { throw new SyntaxError('html'); } });

describe('request', () => {
    it('sends JSON to a relative path and resolves to the parsed answer', async () => {
        const fetch = stubFetch(reply(200, { ok: true }));
        expect(await put('/api/x', { a: 1 })).toEqual({ ok: true, status: 200, data: { ok: true }, error: null });
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe('/api/x');
        expect(init).toMatchObject({ method: 'PUT', body: '{"a":1}', headers: { 'Content-Type': 'application/json' } });
    });

    it('sends no body or content type for GET, and encodes the query without undefined values', async () => {
        const fetch = stubFetch(reply(200, {}));
        await get('/x', { ip: '1.2.3.4', a: undefined });
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe('/x?ip=1.2.3.4');
        expect(init.body).toBeUndefined();
        expect(init.headers).toBeUndefined();
    });

    it('treats 204 as success without data', async () => {
        stubFetch(notJSON(204));
        expect(await post('/x', {})).toEqual({ ok: true, status: 204, data: null, error: null });
    });

    it.each([
        ['a network failure', async () => { throw new Error('offline'); }, 0, 'Request failed: offline'],
        ['a non-JSON answer', notJSON(502), 502, 'Server returned a non-JSON response (status 502).'],
        ['a non-JSON success', notJSON(200), 200, 'Server returned a non-JSON response (status 200).'],
        ['a string detail', reply(403, { detail: 'needs admin' }), 403, 'needs admin'],
        ['a located detail', reply(422, { detail: { message: 'bad', line: 2, column: 5 } }), 422, 'bad (line 2, column 5)'],
        ['an unlocated detail', reply(422, { detail: { message: 'bad' } }), 422, 'bad'],
        ['no detail', reply(500, { other: 1 }), 500, 'Request rejected (HTTP 500).'],
    ])('never rejects: %s', async (_name, impl, status, error) => {
        stubFetch(impl);
        const result = await request('GET', '/x');
        expect(result).toMatchObject({ ok: false, status, error });
    });

    it('keeps the data of a failed answer, for routes with more to say', async () => {
        stubFetch(reply(409, { detail: 'changed', conflict: true }));
        expect(await post('/x', {})).toEqual({ ok: false, status: 409, data: { detail: 'changed', conflict: true }, error: 'changed' });
    });
});

describe('wsUrl', () => {
    it('follows the page protocol', () => {
        vi.stubGlobal('window', { location: { protocol: 'https:', host: 'gcs:8000' } });
        expect(wsUrl('/ws/x')).toBe('wss://gcs:8000/ws/x');
        vi.stubGlobal('window', { location: { protocol: 'http:', host: 'gcs:8000' } });
        expect(wsUrl('/ws/x')).toBe('ws://gcs:8000/ws/x');
    });
});
