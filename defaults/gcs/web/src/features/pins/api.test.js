import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPins, fetchPins, putPinSettings } from './api.js';

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status, body) {
    const fetch = vi.fn(async () => ({ status, json: async () => body }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

function call(fetch) {
    const [url, init] = fetch.mock.calls[0];
    return { url, method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(init.body) };
}

describe('the pins calls', () => {
    it('reads the pins and settings', async () => {
        const fetch = stubFetch(200, { settings: {}, pins: [] });
        expect(await fetchPins()).toEqual({ settings: {}, pins: [] });
        expect(call(fetch)).toEqual({ url: '/api/pins', method: 'GET', body: undefined });
    });

    it('replaces the settings with PUT', async () => {
        const fetch = stubFetch(200, { radius_m: 7 });
        expect(await putPinSettings({ radius_m: 7 })).toEqual({ radius_m: 7 });
        expect(call(fetch)).toEqual({ url: '/api/pins/settings', method: 'PUT', body: { radius_m: 7 } });
    });

    it('clears every pin with a JSON POST', async () => {
        const fetch = stubFetch(200, { cleared: 3 });
        expect(await clearPins()).toEqual({ cleared: 3 });
        expect(call(fetch)).toEqual({ url: '/api/pins/clear', method: 'POST', body: {} });
        expect(fetch.mock.calls[0][1].headers['Content-Type']).toBe('application/json');
    });

    it("throws the server's reason", async () => {
        stubFetch(415, { detail: 'content type must be application/json' });
        await expect(clearPins()).rejects.toThrow(/^content type must be application\/json$/);
        stubFetch(400, { detail: 'radius_m must be 1–20' });
        await expect(putPinSettings({ radius_m: 99 })).rejects.toThrow(/^radius_m must be 1–20$/);
    });
});
