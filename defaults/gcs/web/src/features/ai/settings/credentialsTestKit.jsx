// Shared setup for the GCSCredentials tests: a stubbed GCS answering the
// credentials and chat status routes, and a mounted panel.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';
import GCSCredentials from './GCSCredentials.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export const savedOpenAI = {
    can_manage: true,
    openai: { configured: true, source: 'saved' },
    anthropic: { configured: false, source: 'none' },
};

const answer = (status, body) => ({ ok: status < 400, status, json: async () => body });

// routes maps "METHOD /path" to [status, body]; anything else answers 404.
export function stubGCS(routes) {
    const fetch = vi.fn(async (url, init = {}) => {
        const { pathname } = new URL(url, 'http://localhost');
        const route = routes[`${init.method || 'GET'} ${pathname}`];
        return route ? answer(...route) : answer(404, { detail: 'not found' });
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

export async function mount() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<GCSCredentials />));
    return {
        container,
        unmount: async () => {
            await act(async () => root.unmount());
            container.remove();
        },
    };
}

export const text = (container) => container.textContent;
export const button = (container, label) => container.querySelector(`button[aria-label="${label}"]`);
