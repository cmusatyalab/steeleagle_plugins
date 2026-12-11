import { describe, it, expect, afterEach, vi } from 'vitest';
import {
    buildMission,
    compileMission,
    deployMission,
    fetchDefaultFlow,
    fetchSchema,
    parseDsl,
    pushFlowTemplate,
    renderDsl,
} from './api.js';

afterEach(() => {
    vi.unstubAllGlobals();
});

function stubFetch(status, body) {
    const fetch = vi.fn(async () => ({
        status,
        ok: status < 300,
        json: async () => body,
        blob: async () => new Blob(['x']),
    }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

describe('fetchSchema', () => {
    it("asks for the vehicle's schema only when a vehicle is given", async () => {
        const fetch = stubFetch(200, { actions: {} });
        expect(await fetchSchema(null)).toEqual({ data: { actions: {} }, error: null, aborted: false });
        expect(fetch.mock.calls[0][0]).toBe('/api/schema');
        await fetchSchema('100.64.0.2.alpha');
        expect(fetch.mock.calls[1][0]).toBe('/api/schema?vehicle=100.64.0.2.alpha');
    });
});

describe('the mission routes', () => {
    it('compileMission posts the graph and returns the answer', async () => {
        const fetch = stubFetch(200, { errors: [{ message: 'm' }] });
        expect(await compileMission({ nodes: [] })).toEqual({ data: { errors: [{ message: 'm' }] }, error: null });
        expect(fetch.mock.calls[0][0]).toBe('/api/compile');
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ nodes: [] });
    });

    it('buildMission returns the binary', async () => {
        const fetch = stubFetch(200, null);
        const { data, error } = await buildMission({ arch: 'arm64' });
        expect(error).toBeNull();
        expect(data).toBeInstanceOf(Blob);
        expect(fetch.mock.calls[0][0]).toBe('/api/build');
    });

    it("renderDsl returns the DSL, or the server's reason", async () => {
        stubFetch(200, { dsl: 'Task {}' });
        expect(await renderDsl({ nodes: [] })).toEqual({ data: 'Task {}', error: null, aborted: false });
        stubFetch(422, { detail: 'bad graph' });
        expect(await renderDsl({ nodes: [] })).toEqual({ data: null, error: 'bad graph', aborted: false });
    });

    it('renderDsl says when it was aborted', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => {
                throw Object.assign(new Error('x'), { name: 'AbortError' });
            }),
        );
        const controller = new AbortController();
        controller.abort();
        expect(await renderDsl({}, controller.signal)).toEqual({ data: null, error: null, aborted: true });
    });

    it('parseDsl posts the text with the planning context', async () => {
        const fetch = stubFetch(200, { nodes: [] });
        expect(await parseDsl('Task {}', { geojson: '{}' })).toEqual({ data: { nodes: [] }, error: null });
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
            dsl: 'Task {}',
            planning_context: { geojson: '{}' },
        });
    });

    it("deployMission throws the server's reason when the deploy is refused", async () => {
        stubFetch(409, { detail: 'an upload is running' });
        await expect(deployMission({ vehicles: ['a'] }, () => {})).rejects.toThrow('an upload is running');
    });
});

describe('the flow routes', () => {
    it("fetchDefaultFlow and pushFlowTemplate return the answer or the server's reason", async () => {
        stubFetch(200, { configured: false });
        expect(await fetchDefaultFlow()).toEqual({ data: { configured: false }, error: null });
        const fetch = stubFetch(404, { detail: 'Vehicle alpha is not running' });
        expect(await pushFlowTemplate({ vehicle: 'alpha' })).toEqual({
            data: null,
            error: 'Vehicle alpha is not running',
        });
        expect(fetch.mock.calls[0][0]).toBe('/api/flows/push');
    });
});
