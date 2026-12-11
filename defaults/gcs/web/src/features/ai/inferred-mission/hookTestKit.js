// Shared setup for the Inferred Mission hook tests: renders a hook in a probe
// component, and stubs the GCS and the run event stream.
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function Probe({ useHook, onValue, hookProps }) {
    onValue(useHook(hookProps));
    return null;
}

// Renders useHook(props) and returns { current, rerender, unmount }, where
// current is the hook's latest result.
export async function renderHook(useHook, props) {
    const container = document.createElement('div');
    const root = createRoot(container);
    const probe = { current: null };
    const keep = (value) => {
        probe.current = value;
    };
    await act(async () => root.render(createElement(Probe, { useHook, onValue: keep, hookProps: props })));
    probe.rerender = async (next) =>
        act(async () => root.render(createElement(Probe, { useHook, onValue: keep, hookProps: next })));
    probe.unmount = async () => act(async () => root.unmount());
    return probe;
}

// routes maps a path (with its query) to a body or to a function of
// (pathname, init) giving one; anything else answers 404.
export function stubGCS(routes) {
    const fetch = vi.fn(async (url, init = {}) => {
        const { pathname, search } = new URL(url, 'http://gcs.test');
        const route = routes[pathname + search] ?? routes[pathname];
        if (route === undefined) return { status: 404, json: async () => ({ detail: 'not found' }) };
        const body = typeof route === 'function' ? route(pathname, init) : route;
        return { status: 200, json: async () => body };
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

// A stand-in EventSource; RunEvents.last is the newest one opened.
export class RunEvents {
    static last = null;
    constructor(url) {
        this.url = url;
        RunEvents.last = this;
    }
    addEventListener(name, receive) {
        if (name === 'update') this.receive = receive;
    }
    removeEventListener() {
        this.receive = null;
    }
    close() {
        this.closed = true;
    }
    update(run) {
        this.receive({ data: JSON.stringify(run) });
    }
}
