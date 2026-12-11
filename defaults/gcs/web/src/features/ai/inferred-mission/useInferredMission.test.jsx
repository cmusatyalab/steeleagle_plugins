// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RunEvents, renderHook, stubGCS } from './hookTestKit.js';
import { useInferredMission } from './useInferredMission.js';

const API = '/api/inferred-mission';
const config = { configured: true, media_available: true, settings: {}, models: {} };
const runs = [
    { id: 'old', archived_at: 50, status: 'completed', revision: 1, sections: [] },
    { id: 'live', status: 'analyzing', revision: 2, sections: [] },
    { id: 'done', status: 'completed', revision: 1, sections: [] },
];

let hook;
beforeEach(() => {
    vi.stubGlobal('EventSource', RunEvents);
    stubGCS({
        [`${API}/status`]: config,
        [`${API}/sessions?include_archived=true`]: runs,
        [`${API}/sessions/live`]: runs[1],
        [`${API}/sessions/old`]: runs[0],
    });
});

afterEach(async () => {
    await hook?.unmount();
    hook = null;
    vi.unstubAllGlobals();
});

it('selects the first unarchived run on mount', async () => {
    hook = await renderHook(useInferredMission, { activeTab: false });
    expect(hook.current.config).toEqual(config);
    expect(hook.current.sessionId).toBe('live');
    expect(hook.current.session.id).toBe('live');
    expect(hook.current.active).toBe(true);
    expect(hook.current.visibleRuns.map((run) => run.id)).toEqual(['live', 'done']);
});

it('switches to the archived runs and selects the first one', async () => {
    hook = await renderHook(useInferredMission, { activeTab: false });
    await act(async () => hook.current.switchArchiveView());
    expect(hook.current.showArchived).toBe(true);
    expect(hook.current.sessionId).toBe('old');
    expect(hook.current.visibleRuns.map((run) => run.id)).toEqual(['old']);
});

it('ignores a run update older than the snapshot it has', async () => {
    hook = await renderHook(useInferredMission, { activeTab: false });
    expect(RunEvents.last.url).toContain(`${API}/sessions/live/events`);
    await act(async () => RunEvents.last.update({ ...runs[1], revision: 5, error: 'newer' }));
    expect(hook.current.session.error).toBe('newer');
    await act(async () => RunEvents.last.update({ ...runs[1], revision: 4, error: 'older' }));
    expect(hook.current.session.error).toBe('newer');
});

it('shows no error when unmounted while loading (smoke)', async () => {
    let unblock;
    vi.stubGlobal(
        'fetch',
        vi.fn(
            (url, init) =>
                new Promise((resolve, reject) => {
                    unblock = resolve;
                    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
                }),
        ),
    );
    hook = await renderHook(useInferredMission, { activeTab: false });
    const last = hook.current;
    await hook.unmount();
    hook = null;
    unblock?.({ status: 500, json: async () => ({ detail: 'boom' }) });
    expect(last.error).toBe('');
});

it('puts a failed task in error and clears busy', async () => {
    hook = await renderHook(useInferredMission, { activeTab: false });
    let done;
    await act(async () => {
        done = await hook.current.task(async () => {
            throw new Error('nope');
        });
    });
    expect(done).toBe(false);
    expect(hook.current.error).toBe('nope');
    expect(hook.current.busy).toBe(false);
});

it('shows no error from a status refresh answered after the tab was hidden', async () => {
    const held = [];
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => {
            const { pathname, search } = new URL(url, 'http://gcs.test');
            if (pathname.endsWith('/status') && held.length === 0) {
                held.push(null);
                return { status: 200, json: async () => config };
            }
            if (pathname.endsWith('/status')) return new Promise((resolve) => held.push(resolve));
            if (search === '?include_archived=true') return { status: 200, json: async () => [] };
            return { status: 404, json: async () => ({ detail: 'not found' }) };
        }),
    );
    hook = await renderHook(useInferredMission, { activeTab: true });
    expect(held).toHaveLength(2);
    await hook.rerender({ activeTab: false });
    // The answer arrives anyway, after the abort, as a server error.
    await act(async () => held[1]({ status: 500, json: async () => ({ detail: 'boom' }) }));
    expect(hook.current.error).toBe('');
});
