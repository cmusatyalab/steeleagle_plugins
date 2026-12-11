// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach } from 'vitest';
import { useLatest } from './useLatest.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
    document.body.innerHTML = '';
});

// A fetcher whose answers the test releases one at a time
function controlled() {
    const pending = [];
    const fetcher = (key) => new Promise((resolve) => pending.push({ key, resolve }));
    return { fetcher, pending };
}

function mount(fetcher, initialKey) {
    const seenRef = { current: null };
    const report = (value) => {
        seenRef.current = value;
    };
    function Probe({ k, onValue }) {
        onValue(useLatest(() => fetcher(k), [k]));
        return null;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = (k) => act(async () => root.render(<Probe k={k} onValue={report} />));
    return { seenRef, root, render: render, ready: render(initialKey) };
}

describe('useLatest', () => {
    it('loads on mount, saying it is loading until the answer comes', async () => {
        const { fetcher, pending } = controlled();
        const { seenRef, root, ready } = mount(fetcher, 'a');
        await ready;
        expect(seenRef.current).toMatchObject({ data: null, error: null, loading: true });
        await act(async () => pending[0].resolve({ data: ['a'], error: null }));
        expect(seenRef.current).toMatchObject({ data: ['a'], error: null, loading: false });
        await act(async () => root.unmount());
    });

    it('ignores an older answer that arrives after a newer one', async () => {
        const { fetcher, pending } = controlled();
        const { seenRef, root, ready, render } = mount(fetcher, 'a');
        await ready;
        await render('b');
        expect(pending.map((p) => p.key)).toEqual(['a', 'b']);
        await act(async () => pending[1].resolve({ data: ['b'], error: null }));
        await act(async () => pending[0].resolve({ data: ['a'], error: null }));
        expect(seenRef.current.data).toEqual(['b']);
        await act(async () => root.unmount());
    });

    it('replaces the data with each answer, failures included', async () => {
        const { fetcher, pending } = controlled();
        const { seenRef, root, ready } = mount(fetcher, 'a');
        await ready;
        await act(async () => pending[0].resolve({ data: ['a'], error: null }));
        await act(async () => {
            seenRef.current.reload();
        });
        expect(seenRef.current.loading).toBe(true);
        await act(async () => pending[1].resolve({ data: null, error: 'down' }));
        expect(seenRef.current).toMatchObject({ data: null, error: 'down', loading: false });
        await act(async () => root.unmount());
    });

    it('reports a fetcher that rejects as an error, not a load that never ends', async () => {
        const { seenRef, root, ready } = mount(() => Promise.reject(new Error('boom')), 'a');
        await ready;
        await act(async () => {});
        expect(seenRef.current).toMatchObject({ data: null, error: 'boom', loading: false });
        await act(async () => root.unmount());
    });
});
