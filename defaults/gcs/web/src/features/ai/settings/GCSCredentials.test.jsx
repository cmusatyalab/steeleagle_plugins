// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { button, mount, savedOpenAI, stubGCS, text } from './credentialsTestKit.jsx';

let page;
afterEach(async () => {
    await page?.unmount();
    page = null;
    vi.unstubAllGlobals();
});

function type(input, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

it('shows a saved key and lets a local operator replace or clear it', async () => {
    stubGCS({ 'GET /api/ai/credentials': [200, savedOpenAI], 'GET /api/chat/status': [200, { model: 'gpt-x' }] });
    page = await mount();
    expect(text(page.container)).toContain('OpenAI key configured (saved on this GCS)');
    expect(text(page.container)).toContain('Anthropic key missing');
    expect(button(page.container, 'Replace OpenAI key')).not.toBeNull();
    expect(button(page.container, 'Clear saved OpenAI key')).not.toBeNull();
    expect(text(page.container)).toContain('Running Chat model: gpt-x');
});

it('saves a typed key with PUT and reports it', async () => {
    const fetch = stubGCS({
        'GET /api/ai/credentials': [200, savedOpenAI],
        'PUT /api/ai/credentials/openai': [200, savedOpenAI],
    });
    page = await mount();
    const input = page.container.querySelector('input[type=password]');
    await act(async () => type(input, ' sk-x '));
    await act(async () => input.form.requestSubmit());
    const put = fetch.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(new URL(put[0], 'http://localhost').pathname).toBe('/api/ai/credentials/openai');
    expect(JSON.parse(put[1].body)).toEqual({ key: 'sk-x' });
    expect(text(page.container)).toContain('OpenAI key saved.');
});

it('reports a failed clear as an alert', async () => {
    stubGCS({
        'GET /api/ai/credentials': [200, savedOpenAI],
        'DELETE /api/ai/credentials/openai': [500, { detail: 'disk full' }],
    });
    page = await mount();
    await act(async () => button(page.container, 'Clear saved OpenAI key').click());
    const alert = page.container.querySelector('[role=alert]');
    expect(alert?.textContent).toBe('Could not clear the OpenAI key.');
});

it('says so when the credential status cannot be read', async () => {
    stubGCS({ 'GET /api/ai/credentials': [503, { detail: 'down' }] });
    page = await mount();
    expect(text(page.container)).toContain('Credential status unavailable.');
});
