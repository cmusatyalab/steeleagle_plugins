import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearKey, fetchChatStatus, fetchCredentials, saveKey } from './api.js';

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

describe('the AI settings calls', () => {
    it('reads the chat status', async () => {
        const fetch = stubFetch(200, { configured: true });
        expect(await fetchChatStatus()).toEqual({ data: { configured: true }, error: null, aborted: false });
        expect(call(fetch)).toEqual({ url: '/api/chat/status', method: 'GET', body: undefined });
    });

    it('reads the credential status', async () => {
        const fetch = stubFetch(200, { can_manage: false });
        expect((await fetchCredentials()).data).toEqual({ can_manage: false });
        expect(call(fetch)).toEqual({ url: '/api/ai/credentials', method: 'GET', body: undefined });
    });

    it('saves a key with PUT', async () => {
        const fetch = stubFetch(200, { openai: {} });
        expect((await saveKey('openai', 'sk-x')).data).toEqual({ openai: {} });
        expect(call(fetch)).toEqual({ url: '/api/ai/credentials/openai', method: 'PUT', body: { key: 'sk-x' } });
    });

    it('clears a key with DELETE', async () => {
        const fetch = stubFetch(200, { anthropic: {} });
        await clearKey('anthropic');
        expect(call(fetch)).toEqual({ url: '/api/ai/credentials/anthropic', method: 'DELETE', body: undefined });
    });

    it("gives the server's reason, and no data, on failure", async () => {
        stubFetch(400, { detail: 'bad key' });
        expect(await saveKey('openai', 'x')).toEqual({ data: null, error: 'bad key', aborted: false });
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
        expect(await fetchCredentials(controller.signal)).toEqual({ data: null, error: null, aborted: true });
    });
});
