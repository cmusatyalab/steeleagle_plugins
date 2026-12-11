// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://gcs.example:8002/"}
import { afterEach, expect, it, vi } from 'vitest';
import { mount, savedOpenAI, stubGCS, text } from './credentialsTestKit.jsx';

let page;
afterEach(async () => {
    await page?.unmount();
    vi.unstubAllGlobals();
});

it('offers no key form to a page opened from another host', async () => {
    stubGCS({ 'GET /api/ai/credentials': [200, savedOpenAI] });
    page = await mount();
    expect(page.container.querySelector('input[type=password]')).toBeNull();
    expect(text(page.container)).toContain('http://localhost');
    expect(text(page.container)).toContain('OpenAI key configured (saved on this GCS)');
});
