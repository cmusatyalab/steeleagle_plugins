// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach } from 'vitest';
import PageHost from './PageHost.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;
let container;

afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = '';
});

const page = (id, mount) => ({
    id,
    label: id,
    icon: '',
    mount,
    render: (ctx, { shown }) => <span data-page={id}>{`${id}:${ctx.n}:${shown}`}</span>,
});
const pages = [page('a', 'always'), page('l', 'lazy'), page('s', 'shown'), page('home', 'always')];

async function show(selected, ctx = { n: 1 }) {
    if (!root) {
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    }
    await act(async () => root.render(<PageHost pages={pages} selected={selected} ctx={ctx} />));
}

const el = (id) => container.querySelector(`[data-page="${id}"]`);
const visible = (id) => el(id) !== null && el(id).parentElement.style.display !== 'none';

describe('PageHost', () => {
    it('keeps an always page mounted while hidden', async () => {
        root = null;
        await show('home');
        expect(el('a')).not.toBeNull();
        expect(visible('a')).toBe(false);
        expect(visible('home')).toBe(true);
    });

    it('mounts a lazy page on its first visit and keeps it', async () => {
        root = null;
        await show('home');
        expect(el('l')).toBeNull();
        await show('l');
        expect(visible('l')).toBe(true);
        await show('home');
        expect(el('l')).not.toBeNull();
        expect(visible('l')).toBe(false);
    });

    it('mounts a shown page only while it is shown', async () => {
        root = null;
        await show('s');
        expect(el('s')).not.toBeNull();
        await show('home');
        expect(el('s')).toBeNull();
    });

    it('gives each page the context and whether it is shown', async () => {
        root = null;
        await show('home', { n: 7 });
        expect(el('home').textContent).toBe('home:7:true');
        expect(el('a').textContent).toBe('a:7:false');
    });
});

describe('PageHost with pages whose code loads on demand', () => {
    function lazyPage(id, mount) {
        let load;
        const Page = React.lazy(
            () =>
                new Promise((resolve) => {
                    load = () => resolve({ default: Counter });
                }),
        );
        function Counter() {
            const [n, setN] = React.useState(0);
            return <button data-page={id} onClick={() => setN(n + 1)}>{`${id}:${n}`}</button>;
        }
        return {
            page: { id, label: id, icon: '', mount, render: () => <Page /> },
            load: () => act(async () => load()),
        };
    }

    it("shows Loading… until the page's code arrives, then the page, which keeps its state", async () => {
        const lazy = lazyPage('m', 'always');
        const others = [lazy.page, page('home', 'always')];
        root = null;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        const show2 = (selected) =>
            act(async () => root.render(<PageHost pages={others} selected={selected} ctx={{ n: 1 }} />));
        await show2('m');
        expect(container.textContent).toContain('Loading…');
        await lazy.load();
        expect(el('m').textContent).toBe('m:0');
        await act(async () => el('m').click());
        await show2('home');
        await show2('m');
        expect(el('m').textContent).toBe('m:1');
    });
});
