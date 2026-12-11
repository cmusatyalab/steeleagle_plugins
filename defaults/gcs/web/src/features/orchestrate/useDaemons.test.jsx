// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { useDaemons } from './useDaemons.js';
import { fetchDaemons, restartDaemon } from './api.js';
import { FOLLOW_GRACE_MS, FOLLOW_TIMEOUT_MS } from './restart.js';

const show = vi.hoisted(() => vi.fn());
vi.mock('../../shared/toast.jsx', () => ({ useToast: () => show }));
vi.mock('./api.js', () => ({ fetchDaemons: vi.fn(), restartDaemon: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const daemon = (ip, props) => ({
    ip,
    hostname: `host-${ip.split('.').pop()}`,
    state: 'up',
    error: '',
    services: [],
    local: false,
    ...props,
});
const A = daemon('100.64.0.1', { local: true });
const B = daemon('100.64.0.2');
const listed = (...daemons) => ({ data: daemons, error: null });

let root;
let seen;

beforeEach(() => {
    vi.useFakeTimers();
    fetchDaemons.mockResolvedValue(listed(A, B));
});

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

function Probe({ onValue }) {
    onValue(useDaemons());
    return null;
}

async function start() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
        root.render(
            <Probe
                onValue={(v) => {
                    seen = v;
                }}
            />,
        ),
    );
}

const advance = (ms) =>
    act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
    });

describe('useDaemons', () => {
    it('lists the daemons, then polls every 5 s', async () => {
        await start();
        expect(seen.daemons).toEqual([A, B]);
        expect(fetchDaemons).toHaveBeenCalledTimes(1);
        await advance(5000);
        expect(fetchDaemons).toHaveBeenCalledTimes(2);
    });

    it('keeps the last list when a poll fails, and says why', async () => {
        await start();
        fetchDaemons.mockResolvedValue({ data: null, error: 'down' });
        await advance(5000);
        expect(seen.daemons).toEqual([A, B]);
        expect(seen.error).toBe('down');
    });

    it('polls every second while following a restart, and says when the daemon is back', async () => {
        await start();
        act(() => seen.addPending(B.ip, 'github.com/a/pkg', 'install'));
        act(() => seen.follow(B));
        await advance(0);
        const before = fetchDaemons.mock.calls.length;
        await advance(1000);
        expect(fetchDaemons.mock.calls.length).toBe(before + 1);
        await advance(FOLLOW_GRACE_MS);
        expect(show).toHaveBeenCalledWith({ severity: 'success', summary: 'host-2', detail: 'host-2 is back.' });
        expect(seen.follows).toEqual({});
        expect(seen.pending[B.ip]).toBeUndefined();
        const settled = fetchDaemons.mock.calls.length;
        await advance(1000);
        expect(fetchDaemons.mock.calls.length).toBe(settled);
        await advance(4000);
        expect(fetchDaemons.mock.calls.length).toBe(settled + 1);
    });

    it("says when a followed daemon's services failed", async () => {
        await start();
        act(() => seen.follow(B));
        fetchDaemons.mockResolvedValue(listed(A, { ...B, state: 'services_failed', error: 'bad args' }));
        await advance(FOLLOW_GRACE_MS + 1000);
        expect(show).toHaveBeenCalledWith(
            expect.objectContaining({
                severity: 'error',
                sticky: true,
                detail: 'host-2 is back, but its services failed to start: bad args',
            }),
        );
    });

    it("says when a followed daemon hasn't come back", async () => {
        await start();
        act(() => seen.follow(B));
        fetchDaemons.mockResolvedValue(listed(A));
        await advance(FOLLOW_TIMEOUT_MS + 2000);
        expect(show).toHaveBeenCalledWith(
            expect.objectContaining({ severity: 'warn', sticky: true, summary: 'host-2' }),
        );
        expect(seen.follows).toEqual({});
    });

    it("shows no list error while the GCS's own daemon restarts", async () => {
        await start();
        act(() => seen.follow(A));
        fetchDaemons.mockResolvedValue({ data: null, error: 'Request failed: network' });
        await advance(1000);
        expect(seen.error).toBeNull();
    });

    it('drops a slow answer once a newer one has arrived', async () => {
        await start();
        let resolveSlow;
        fetchDaemons.mockImplementationOnce(
            () =>
                new Promise((r) => {
                    resolveSlow = r;
                }),
        );
        await advance(5000);
        fetchDaemons.mockResolvedValueOnce(listed(B));
        await act(async () => seen.refresh());
        expect(seen.daemons).toEqual([B]);
        await act(async () => resolveSlow(listed(A)));
        expect(seen.daemons).toEqual([B]);
    });

    it('restarts a daemon and follows it, or says why not', async () => {
        await start();
        restartDaemon.mockResolvedValueOnce({ error: null, networkError: false });
        await act(async () => seen.restart(B));
        expect(show).toHaveBeenCalledWith({ severity: 'info', summary: 'host-2', detail: 'Restarting...' });
        expect(Object.keys(seen.follows)).toEqual([B.ip]);

        restartDaemon.mockResolvedValueOnce({ error: 'denied', networkError: false });
        await act(async () => seen.restart(A));
        expect(show).toHaveBeenCalledWith({ severity: 'error', summary: 'Restart host-1', detail: 'denied' });
        expect(Object.keys(seen.follows)).toEqual([B.ip]);
    });
});
