// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import PackagesTab from './PackagesTab.jsx';

vi.mock('../../shared/toast.jsx', () => ({ useToast: () => () => {} }));
// Every confirmation is accepted at once
vi.mock('primereact/confirmdialog', () => ({ confirmDialog: ({ accept }) => accept() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
});

const flush = () =>
    act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });

describe('PackagesTab', () => {
    it("doesn't show the last daemon's packages after switching to one whose list fails", async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url) =>
                String(url).includes('ip=100.64.0.1')
                    ? {
                          status: 200,
                          json: async () => ({
                              packages: [{ uri: 'github.com/a/only-on-a', plugins: [], modified: '' }],
                          }),
                      }
                    : { status: 502, json: async () => ({ detail: 'daemon B is down' }) },
            ),
        );
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const tab = (ip) => (
            <PackagesTab daemon={{ ip, state: 'up' }} pending={{}} onPending={() => {}} onRestartNow={() => {}} />
        );

        await act(async () => root.render(tab('100.64.0.1')));
        await flush();
        expect(container.textContent).toContain('github.com/a/only-on-a');

        await act(async () => root.render(tab('100.64.0.2')));
        await flush();
        expect(container.textContent).toContain('daemon B is down');
        expect(container.textContent).not.toContain('github.com/a/only-on-a');
        await act(async () => root.unmount());
    });

    it('lists the packages again after a removal, which shows as pending', async () => {
        const fetch = vi.fn(async (url) =>
            String(url).includes('/remove')
                ? { status: 200, json: async () => ({ ok: true }) }
                : {
                      status: 200,
                      json: async () => ({ packages: [{ uri: 'github.com/a/pkg', plugins: [], modified: '' }] }),
                  },
        );
        vi.stubGlobal('fetch', fetch);
        function Page() {
            const [pending, setPending] = useState({});
            return (
                <PackagesTab
                    daemon={{ ip: '100.64.0.1', state: 'up' }}
                    pending={pending}
                    onPending={(uri, action) => setPending((p) => ({ ...p, [uri]: action }))}
                    onRestartNow={() => {}}
                />
            );
        }
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        await act(async () => root.render(<Page />));
        await flush();
        const remove = [...container.querySelectorAll('button')].find((b) => b.textContent.includes('Remove'));
        await act(async () => remove.click());
        await flush();

        const listings = fetch.mock.calls.filter(([url]) => String(url).includes('/api/daemons/packages?'));
        expect(listings).toHaveLength(2);
        expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/api/daemons/packages/remove'))).toBe(true);
        expect(container.textContent).toContain('pending removal');
        await act(async () => root.unmount());
    });
});
