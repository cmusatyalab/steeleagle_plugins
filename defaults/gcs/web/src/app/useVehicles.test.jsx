// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { useVehicles } from './useVehicles.js';
import { get } from '../shared/api.js';

const show = vi.hoisted(() => vi.fn());
vi.mock('../shared/toast.jsx', () => ({ useToast: () => show }));
vi.mock('../shared/api.js', () => ({ get: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;
let seen;

const vehicle = (name, alerts = {}) => ({ name, alerts, last_updated: 0 });
const answer = (data) => ({ ok: true, status: 200, data, error: null });
const failure = (error) => ({ ok: false, status: 502, data: null, error });

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

function Probe({ onValue }) {
    onValue(useVehicles());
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

const tick = () =>
    act(async () => {
        await vi.advanceTimersByTimeAsync(500);
    });

describe('useVehicles', () => {
    it('returns the vehicles the GCS lists, polling every 500 ms', async () => {
        get.mockResolvedValue(answer([vehicle('a')]));
        await start();
        expect(get).toHaveBeenCalledWith('/api/remote/vehicles');
        expect(seen).toEqual([vehicle('a')]);
        await tick();
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('toasts the same failure once, and again after a success', async () => {
        get.mockResolvedValue(failure('down'));
        await start();
        await tick();
        await tick();
        expect(show.mock.calls.filter(([m]) => m.detail === 'down')).toHaveLength(1);
        get.mockResolvedValue(failure('other'));
        await tick();
        expect(show).toHaveBeenLastCalledWith(
            expect.objectContaining({ severity: 'error', summary: 'Failed to Load Vehicles', detail: 'other' }),
        );
        get.mockResolvedValue(answer([]));
        await tick();
        get.mockResolvedValue(failure('down'));
        await tick();
        expect(show.mock.calls.filter(([m]) => m.detail === 'down')).toHaveLength(2);
    });

    it('says so when the answer is not a list of vehicles', async () => {
        get.mockResolvedValue(answer({ oops: 1 }));
        await start();
        expect(show).toHaveBeenCalledWith(
            expect.objectContaining({ severity: 'error', summary: 'Failed to Load Vehicles' }),
        );
        expect(seen).toEqual([]);
    });

    it('toasts an alert once when it appears', async () => {
        get.mockResolvedValue(answer([vehicle('100.64.0.1.alpha', { battery: 'LOW' })]));
        await start();
        await tick();
        const alerts = show.mock.calls.filter(([m]) => m.summary.startsWith('alpha:'));
        expect(alerts).toHaveLength(1);
    });

    it('keeps the same array while the answer is unchanged', async () => {
        get.mockResolvedValue(answer([vehicle('a')]));
        await start();
        const first = seen;
        await tick();
        expect(seen).toBe(first);
    });
});
