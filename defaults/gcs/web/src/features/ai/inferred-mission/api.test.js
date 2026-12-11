// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    changeRun,
    fetchRun,
    fetchSection,
    fetchStatus,
    listDetectors,
    listRuns,
    listStreams,
    runEventsUrl,
    sectionUrl,
    startRun,
    updateRun,
    uploadVideo,
    videoMediaUrl,
} from './api.js';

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

const API = '/api/inferred-mission';

describe('the Inferred Mission calls', () => {
    it.each([
        ['fetchStatus', () => fetchStatus(), 'GET', `${API}/status`, undefined],
        ['listRuns', () => listRuns(), 'GET', `${API}/sessions?include_archived=true`, undefined],
        ['fetchRun', () => fetchRun('r1'), 'GET', `${API}/sessions/r1`, undefined],
        ['fetchSection', () => fetchSection('r1', 7), 'GET', `${API}/sessions/r1/sections/7`, undefined],
        ['listDetectors', () => listDetectors('alpha one'), 'GET', `${API}/detectors?vehicle=alpha+one`, undefined],
        ['listStreams', () => listStreams(), 'GET', '/api/streams', undefined],
        ['startRun', () => startRun({ source_type: 'live' }), 'POST', `${API}/sessions`, { source_type: 'live' }],
        ['changeRun', () => changeRun('r1', 'pause'), 'POST', `${API}/sessions/r1/pause`, undefined],
        ['updateRun', () => updateRun('r1', { archived: true }), 'PATCH', `${API}/sessions/r1`, { archived: true }],
    ])('%s sends the right request', async (_name, send, method, url, body) => {
        const fetch = stubFetch(200, { ok: 1 });
        expect(await send()).toEqual({ data: { ok: 1 }, error: null, aborted: false });
        expect(call(fetch)).toEqual({ url, method, body });
    });

    it("gives the server's reason, and no data, on failure", async () => {
        stubFetch(409, { detail: 'Run is not active.' });
        expect(await changeRun('r1', 'stop')).toEqual({ data: null, error: 'Run is not active.', aborted: false });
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
        expect(await fetchRun('r1', controller.signal)).toEqual({ data: null, error: null, aborted: true });
    });

    it('builds the media, section and event URLs on the page host', () => {
        const origin = window.location.origin;
        expect(runEventsUrl('r1')).toBe(`${origin}${API}/sessions/r1/events`);
        expect(sectionUrl('r1', 3)).toBe(`${origin}${API}/sessions/r1/sections/3`);
        expect(videoMediaUrl('v9')).toBe(`${origin}${API}/videos/v9/media`);
    });
});

describe('uploadVideo', () => {
    let xhr;
    class FakeXHR {
        constructor() {
            xhr = this;
            this.upload = {};
        }
        open(method, url) {
            this.method = method;
            this.url = url;
        }
        send(form) {
            this.form = form;
        }
        answer(status, text) {
            this.status = status;
            this.responseText = text;
            this.onload();
        }
    }

    it('reports progress and resolves to the stored video', async () => {
        vi.stubGlobal('XMLHttpRequest', FakeXHR);
        const progress = vi.fn();
        const done = uploadVideo(new File(['x'], 'a.mp4'), progress);
        expect(xhr.method).toBe('POST');
        expect(xhr.url).toBe(`${window.location.origin}${API}/videos`);
        expect(xhr.form.get('file').name).toBe('a.mp4');
        xhr.upload.onprogress({ lengthComputable: true, loaded: 5, total: 10 });
        expect(progress).toHaveBeenCalledWith(50);
        xhr.answer(201, JSON.stringify({ id: 'v1' }));
        await expect(done).resolves.toEqual({ id: 'v1' });
    });

    it("rejects with the server's reason", async () => {
        vi.stubGlobal('XMLHttpRequest', FakeXHR);
        const done = uploadVideo(new File(['x'], 'a.mp4'), () => {});
        xhr.answer(400, JSON.stringify({ detail: 'Not an MP4.' }));
        await expect(done).rejects.toThrow('Not an MP4.');
    });

    it('rejects a non-JSON answer with its status', async () => {
        vi.stubGlobal('XMLHttpRequest', FakeXHR);
        const done = uploadVideo(new File(['x'], 'a.mp4'), () => {});
        xhr.answer(502, '<html>');
        await expect(done).rejects.toThrow('The upload returned an unexpected response (502).');
    });

    it('rejects an interrupted upload', async () => {
        vi.stubGlobal('XMLHttpRequest', FakeXHR);
        const done = uploadVideo(new File(['x'], 'a.mp4'), () => {});
        xhr.onerror();
        await expect(done).rejects.toThrow('The video upload was interrupted.');
    });
});
