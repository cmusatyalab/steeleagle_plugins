import { describe, it, expect, afterEach, vi } from 'vitest';
import {
    applyConfig,
    checkConfig,
    convertConfig,
    fetchConfig,
    fetchDaemons,
    fetchPackages,
    installPackage,
    removePackage,
    restartDaemon,
    restartService,
    stopService,
} from './api.js';
import { daemonName } from './daemonName.js';

afterEach(() => {
    vi.unstubAllGlobals();
});

function stubFetch(status, body) {
    const fetch = vi.fn(async () => ({ status, json: async () => body }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

function call(fetch) {
    const [url, init] = fetch.mock.calls[0];
    return { url, method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(init.body) };
}

describe('fetchDaemons', () => {
    it('returns the daemons', async () => {
        stubFetch(200, { daemons: [{ ip: '100.64.0.1', local: true, services: [] }] });
        expect(await fetchDaemons()).toEqual({ data: [{ ip: '100.64.0.1', local: true, services: [] }], error: null });
    });

    it("returns the server's reason, and no daemons, on failure", async () => {
        stubFetch(503, { detail: 'the GCS has no connection to the daemon' });
        expect(await fetchDaemons()).toEqual({ data: null, error: 'the GCS has no connection to the daemon' });
    });

    it('treats an empty answer as no daemons, as fetchPackages does no packages', async () => {
        stubFetch(204, undefined);
        expect(await fetchDaemons()).toEqual({ data: [], error: null });
        stubFetch(204, undefined);
        expect(await fetchPackages('100.64.0.1')).toEqual({ data: [], error: null });
    });
});

describe('restartService and stopService', () => {
    it('post the full service name', async () => {
        let fetch = stubFetch(200, { ok: true });
        expect(await restartService('100.64.0.2.yolo')).toEqual({ error: null });
        expect(call(fetch)).toEqual({
            url: '/api/daemons/restart_service',
            method: 'POST',
            body: { name: '100.64.0.2.yolo' },
        });
        fetch = stubFetch(200, { ok: true });
        expect(await stopService('100.64.0.2.yolo')).toEqual({ error: null });
        expect(call(fetch)).toEqual({
            url: '/api/daemons/stop_service',
            method: 'POST',
            body: { name: '100.64.0.2.yolo' },
        });
    });

    it("return the server's reason on failure", async () => {
        stubFetch(404, { detail: 'no service "x"' });
        expect(await restartService('x')).toEqual({ error: 'no service "x"' });
        stubFetch(409, { detail: "the GCS can't stop itself: nothing could start it again from here" });
        expect(await stopService('100.64.0.1.gcs')).toEqual({
            error: "the GCS can't stop itself: nothing could start it again from here",
        });
    });
});

describe('daemonName', () => {
    it('prefers the hostname', () => {
        expect(daemonName({ ip: '100.64.0.2', hostname: 'swap03' })).toBe('swap03');
        expect(daemonName({ ip: '100.64.0.2', hostname: '' })).toBe('100.64.0.2');
    });
});

describe('config requests', () => {
    it('fetchConfig gets the config by daemon ip', async () => {
        const fetch = stubFetch(200, { raw_toml: 'x', config_hash: 'h', form: null });
        expect(await fetchConfig('100.64.0.2')).toEqual({
            data: { raw_toml: 'x', config_hash: 'h', form: null },
            error: null,
        });
        expect(call(fetch)).toEqual({ url: '/api/daemons/config?ip=100.64.0.2', method: 'GET', body: undefined });
    });

    it('convertConfig posts the body as is', async () => {
        const fetch = stubFetch(200, { raw_toml: 'x' });
        expect(await convertConfig({ to: 'raw', form: {} })).toEqual({ data: { raw_toml: 'x' }, error: null });
        expect(call(fetch)).toEqual({
            url: '/api/daemons/config/convert',
            method: 'POST',
            body: { to: 'raw', form: {} },
        });
    });

    it('convertConfig describes a TOML error, with its place', async () => {
        stubFetch(422, { detail: { message: 'bad', line: 1, column: 2 } });
        expect(await convertConfig({ to: 'form', raw_toml: '[' })).toEqual({
            data: null,
            error: 'bad (line 1, column 2)',
        });
    });

    it('checkConfig posts the ip and payload', async () => {
        const fetch = stubFetch(200, { errors: [], warnings: ['w'], blocking: false });
        expect(await checkConfig('100.64.0.2', { raw_toml: 'x' })).toEqual({
            data: { errors: [], warnings: ['w'], blocking: false },
            error: null,
        });
        expect(call(fetch)).toEqual({
            url: '/api/daemons/config/check',
            method: 'POST',
            body: { ip: '100.64.0.2', raw_toml: 'x' },
        });
    });

    it('applyConfig puts the ip, hash and payload', async () => {
        const fetch = stubFetch(200, { ok: true });
        expect(await applyConfig('100.64.0.2', 'h', { form: {} })).toEqual({
            error: null,
            conflict: false,
            errors: null,
            networkError: false,
        });
        expect(call(fetch)).toEqual({
            url: '/api/daemons/config',
            method: 'PUT',
            body: { ip: '100.64.0.2', config_hash: 'h', form: {} },
        });
    });

    it('applyConfig reports a conflict', async () => {
        stubFetch(409, { conflict: true, detail: 'the config changed since it was loaded' });
        expect(await applyConfig('ip', 'h', { form: {} })).toEqual({
            error: 'the config changed since it was loaded',
            conflict: true,
            errors: null,
            networkError: false,
        });
    });

    it('applyConfig reports a refusal with its errors', async () => {
        stubFetch(422, { detail: 'refused', errors: ['e'] });
        expect(await applyConfig('ip', 'h', { form: {} })).toEqual({
            error: 'refused',
            conflict: false,
            errors: ['e'],
            networkError: false,
        });
    });

    it('applyConfig reports a lost connection', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error('Failed to fetch');
            }),
        );
        expect(await applyConfig('ip', 'h', { form: {} })).toEqual({
            error: 'Request failed: Failed to fetch',
            conflict: false,
            errors: null,
            networkError: true,
        });
    });

    it('restartDaemon posts the ip, and says when no answer came', async () => {
        const fetch = stubFetch(200, { ok: true });
        expect(await restartDaemon('100.64.0.2')).toEqual({ error: null, networkError: false });
        expect(call(fetch)).toEqual({ url: '/api/daemons/restart', method: 'POST', body: { ip: '100.64.0.2' } });
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw new Error('Failed to fetch');
            }),
        );
        expect(await restartDaemon('100.64.0.2')).toEqual({
            error: 'Request failed: Failed to fetch',
            networkError: true,
        });
    });
});

describe('package requests', () => {
    it('fetchPackages gets the packages by daemon ip', async () => {
        const fetch = stubFetch(200, { packages: [{ uri: 'u', plugins: [] }] });
        expect(await fetchPackages('100.64.0.2')).toEqual({ data: [{ uri: 'u', plugins: [] }], error: null });
        expect(call(fetch).url).toBe('/api/daemons/packages?ip=100.64.0.2');
    });

    it('fetchPackages gives no packages on failure', async () => {
        stubFetch(403, { detail: 'denied (the GCS service needs auth = "admin" in this daemon\'s config)' });
        expect(await fetchPackages('100.64.0.2')).toEqual({
            data: null,
            error: 'denied (the GCS service needs auth = "admin" in this daemon\'s config)',
        });
    });

    it('installPackage and removePackage post the ip and uri', async () => {
        let fetch = stubFetch(200, { ok: true });
        expect(await installPackage('100.64.0.2', 'github.com/org/pkg')).toEqual({ error: null });
        expect(call(fetch)).toEqual({
            url: '/api/daemons/packages/install',
            method: 'POST',
            body: { ip: '100.64.0.2', uri: 'github.com/org/pkg' },
        });
        fetch = stubFetch(404, { detail: 'no package u' });
        expect(await removePackage('100.64.0.2', 'u')).toEqual({ error: 'no package u' });
        expect(call(fetch)).toEqual({
            url: '/api/daemons/packages/remove',
            method: 'POST',
            body: { ip: '100.64.0.2', uri: 'u' },
        });
    });
});
