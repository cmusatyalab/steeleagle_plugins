// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderHook, stubGCS } from './hookTestKit.js';
import { useNewRun } from './useNewRun.js';

const config = { configured: true, media_available: true, settings: { section_seconds: 5 }, models: {} };
const NOW = Date.parse('2026-12-10T12:00:00Z');
const seen = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();
const streams = [
    { kind: 'video', producer: 'alpha/front', vehicle: 'alpha', last_seen: seen(1) },
    { kind: 'video', producer: 'beta/front', vehicle: 'beta', last_seen: seen(31) },
    { kind: 'telemetry', producer: 'alpha/tel', vehicle: 'alpha', last_seen: seen(1) },
];

let hook;
let fetch;
const props = (over) => ({
    activeTab: true,
    config,
    busy: false,
    task: async (fn) => {
        await fn();
        return true;
    },
    showError: vi.fn(),
    ...over,
});
const streamCalls = () => fetch.mock.calls.filter(([url]) => url.startsWith('/api/streams')).length;

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(NOW);
    fetch = stubGCS({
        '/api/streams': streams,
        '/api/inferred-mission/detectors?vehicle=alpha': [{ engine: 'local.yolo', name: 'local.yolo', evidence: true }],
    });
});

afterEach(async () => {
    await hook?.unmount();
    hook = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

it('polls the live video streams every 2 s and lists those seen in the last 30 s', async () => {
    hook = await renderHook(useNewRun, props());
    expect(hook.current.streams.map((stream) => stream.producer)).toEqual(['alpha/front']);
    expect(streamCalls()).toBe(1);
    await act(async () => vi.advanceTimersByTime(2000));
    expect(streamCalls()).toBe(2);
});

it('stops polling when the tab is hidden', async () => {
    hook = await renderHook(useNewRun, props());
    await hook.rerender(props({ activeTab: false }));
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(streamCalls()).toBe(1);
});

it('builds a live start body from the camera, detector and takeoff time', async () => {
    hook = await renderHook(useNewRun, props());
    await act(async () => hook.current.setProducer('alpha/front'));
    expect(hook.current.detectors).toEqual([{ engine: 'local.yolo', name: 'local.yolo', evidence: true }]);
    await act(async () => {
        hook.current.setDetector('local.yolo');
        hook.current.setTakeoff('2026-12-10T12:00');
        hook.current.setHistoryMode('uniform');
    });
    expect(hook.current.canStart).toBe(true);
    expect(hook.current.startBody({ flow: 'f' })).toEqual({
        source_type: 'live',
        planning_context: { flow: 'f' },
        history_mode: 'uniform',
        vehicle_id: 'alpha',
        producer: 'alpha/front',
        detector: 'local.yolo',
        flight_started_at: new Date('2026-12-10T12:00').getTime() / 1000,
    });
});

it('builds a video start body from the uploaded asset and takeoff offset', async () => {
    vi.stubGlobal(
        'XMLHttpRequest',
        class {
            constructor() {
                this.upload = {};
            }
            open() {}
            send() {
                this.status = 201;
                this.responseText = JSON.stringify({ id: 'v1', name: 'a.mp4', duration: 12 });
                this.onload();
            }
        },
    );
    hook = await renderHook(useNewRun, props());
    await act(async () => hook.current.setSource('uploaded_video'));
    await act(async () => hook.current.chooseFile(new File(['x'], 'a.mp4')));
    expect(hook.current.asset.id).toBe('v1');
    expect(hook.current.videoSections).toBe(3);
    await act(async () => {
        hook.current.setVideoTakeoff('2.5');
        hook.current.setSectionMode('sliding');
    });
    expect(hook.current.startBody(undefined)).toEqual({
        source_type: 'uploaded_video',
        planning_context: undefined,
        section_mode: 'sliding',
        video_asset_id: 'v1',
        video_takeoff_offset: 2.5,
    });
});

it('refuses a live start with no camera', async () => {
    hook = await renderHook(useNewRun, props());
    expect(hook.current.canStart).toBe(false);
    expect(() => hook.current.startBody()).toThrow('Select a streaming camera.');
});
