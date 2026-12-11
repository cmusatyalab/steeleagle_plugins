// @vitest-environment jsdom
import React, { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { ToastProvider, useToast } from './toast.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;

afterEach(() => {
    if (root) act(() => root.unmount());
    root = null;
    document.body.innerHTML = '';
});

async function render(element) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(element));
    return container;
}

describe('useToast', () => {
    it("shows a message on the provider's toast", async () => {
        function Shower() {
            const show = useToast();
            return <button onClick={() => show({ severity: 'info', summary: 'hello' })}>go</button>;
        }
        const container = await render(
            <ToastProvider>
                <Shower />
            </ToastProvider>,
        );
        await act(async () => container.querySelector('button').click());
        expect(document.body.textContent).toContain('hello');
    });

    it('shows a message sent from a mount effect', async () => {
        function OnMount() {
            const show = useToast();
            useEffect(() => {
                show({ severity: 'warn', summary: 'from mount' });
            }, [show]);
            return null;
        }
        await render(
            <ToastProvider>
                <OnMount />
            </ToastProvider>,
        );
        expect(document.body.textContent).toContain('from mount');
    });

    it('keeps the same show across renders', async () => {
        const seen = [];
        function Probe({ n }) {
            seen.push(useToast());
            return <span>{n}</span>;
        }
        await render(
            <ToastProvider>
                <Probe n={1} />
            </ToastProvider>,
        );
        await act(async () =>
            root.render(
                <ToastProvider>
                    <Probe n={2} />
                </ToastProvider>,
            ),
        );
        expect(seen.length).toBeGreaterThan(1);
        expect(new Set(seen).size).toBe(1);
    });

    it('needs a provider', async () => {
        function Lonely() {
            useToast();
            return null;
        }
        const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
        await expect(render(<Lonely />)).rejects.toThrow('useToast needs a ToastProvider');
        spy.mockRestore();
    });
});
