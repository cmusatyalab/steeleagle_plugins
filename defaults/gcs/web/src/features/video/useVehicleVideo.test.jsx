// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createVideoSession, startStreamMonitor } from './webrtcVideo.js';
import { useVehicleVideo } from './useVehicleVideo.js';

vi.mock('./webrtcVideo.js', () => ({ createVideoSession: vi.fn(), startStreamMonitor: vi.fn() }));
vi.mock('./api.js', () => ({ fetchStreams: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;
let seen;
let sessions;
let stops;

function Probe({ vehicle, onValue }) {
    onValue(useVehicleVideo(vehicle));
    return null;
}

const show = (vehicle) =>
    act(async () =>
        root.render(
            createElement(Probe, {
                vehicle,
                onValue: (v) => {
                    seen = v;
                },
            }),
        ),
    );

beforeEach(() => {
    vi.stubGlobal('RTCPeerConnection', class {});
    sessions = [];
    stops = [];
    createVideoSession.mockImplementation((options) => {
        const session = { options, close: vi.fn(), setResultsEngine: vi.fn() };
        sessions.push(session);
        return session;
    });
    startStreamMonitor.mockImplementation(() => {
        const stop = vi.fn();
        stops.push(stop);
        return stop;
    });
    root = createRoot(document.createElement('div'));
});

afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

it('is idle with no vehicle, and connects nothing', async () => {
    await show(null);
    expect(seen).toEqual({ stream: null, status: 'idle', error: null });
    expect(createVideoSession).not.toHaveBeenCalled();
});

it('waits for a vehicle, then shows what its session reports', async () => {
    await show('alpha');
    expect(seen).toEqual({ stream: null, status: 'waiting', error: null });
    expect(sessions).toHaveLength(1);
    const stream = {};
    await act(async () => sessions[0].options.onChange({ stream, status: 'playing', error: null }));
    expect(seen).toEqual({ stream, status: 'playing', error: null });
});

it('closes the old session and waits again on switching vehicles', async () => {
    await show('alpha');
    await act(async () => sessions[0].options.onChange({ stream: {}, status: 'playing', error: null }));
    await show('beta');
    expect(sessions[0].close).toHaveBeenCalled();
    expect(stops[0]).toHaveBeenCalled();
    expect(seen).toEqual({ stream: null, status: 'waiting', error: null });
    expect(sessions).toHaveLength(2);
});

it('ignores a closed session, and is idle again with no vehicle', async () => {
    await show('alpha');
    const old = sessions[0];
    await show(null);
    expect(seen).toEqual({ stream: null, status: 'idle', error: null });
    await act(async () => old.options.onChange({ stream: {}, status: 'playing', error: null }));
    expect(seen.status).toBe('idle');
});

it('waits again, not on the old stream, when the same vehicle comes back', async () => {
    await show('alpha');
    await act(async () => sessions[0].options.onChange({ stream: {}, status: 'playing', error: null }));
    await show(null);
    await show('alpha');
    expect(seen).toEqual({ stream: null, status: 'waiting', error: null });
});
