// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatHeader from './ChatHeader.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;
let container;

beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
});

function stubStatus(status, body) {
    const fetch = vi.fn(async () => ({ ok: status < 400, status, json: async () => body }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
}

const tag = () => container.querySelector('.se-chat-live-tag')?.textContent;

it('shows Offline when the chat status route fails', async () => {
    stubStatus(503, { detail: 'down' });
    await act(async () => root.render(<ChatHeader />));
    expect(tag()).toBe('Offline');
});

it('shows Live and the model when a key is configured', async () => {
    const fetch = stubStatus(200, { configured: true, label: 'OpenAI', model: 'gpt-x', temperature: 0.2 });
    await act(async () => root.render(<ChatHeader />));
    expect(new URL(fetch.mock.calls[0][0], 'http://localhost').pathname).toBe('/api/chat/status');
    expect(tag()).toBe('Live');
    expect(container.textContent).toContain('gpt-x · temperature 0.2');
});

it('shows Offline when no key is configured', async () => {
    stubStatus(200, { configured: false, label: 'Anthropic' });
    await act(async () => root.render(<ChatHeader />));
    expect(tag()).toBe('Offline');
});

it('asks nothing while hidden', async () => {
    const fetch = stubStatus(200, { configured: true });
    await act(async () => root.render(<ChatHeader active={false} />));
    expect(fetch).not.toHaveBeenCalled();
});
