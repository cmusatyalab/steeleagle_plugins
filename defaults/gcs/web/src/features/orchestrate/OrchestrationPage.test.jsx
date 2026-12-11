// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import OrchestrationPage from './OrchestrationPage.jsx';
import DaemonList from './DaemonList.jsx';
import { fetchDaemons } from './api.js';

const show = vi.hoisted(() => vi.fn());
vi.mock('../../shared/toast.jsx', () => ({ useToast: () => show }));
vi.mock('./api.js', () => ({
    fetchDaemons: vi.fn(),
    restartDaemon: vi.fn(),
    restartService: vi.fn(),
    stopService: vi.fn(),
    fetchPackages: vi.fn(async () => ({ data: [], error: null })),
    installPackage: vi.fn(),
    removePackage: vi.fn(),
    fetchConfig: vi.fn(),
    convertConfig: vi.fn(),
    checkConfig: vi.fn(),
    applyConfig: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const up = {
    ip: '100.64.0.1',
    hostname: 'gcs-host',
    arch: 'amd64',
    os: 'linux',
    state: 'up',
    error: '',
    services: [],
    local: true,
};
const down = {
    ip: '100.64.0.2',
    hostname: 'drone-host',
    arch: '',
    os: '',
    state: 'unreachable',
    error: 'no route',
    services: [],
    local: false,
};

let root;
let container;

beforeEach(() => {
    fetchDaemons.mockResolvedValue({ data: [up, down], error: null });
});

afterEach(() => {
    act(() => root.unmount());
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

async function render(element) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root.render(element));
    await act(async () => {});
}

const byText = (text) => [...container.querySelectorAll('div')].reverse().find((el) => el.textContent.includes(text));
const button = (label) => [...container.querySelectorAll('button')].find((b) => b.textContent.includes(label));

describe('OrchestrationPage', () => {
    it('lists the daemons and asks for a selection', async () => {
        await render(<OrchestrationPage />);
        expect(container.textContent).toContain('gcs-host (this GCS)');
        expect(container.textContent).toContain('drone-host');
        expect(container.textContent).toContain('Select a daemon on the left');
    });

    it("shows the selected daemon's info", async () => {
        await render(<OrchestrationPage />);
        await act(async () => byText('gcs-host').click());
        expect(container.textContent).toContain("This GCS's daemon (the orchestrator)");
        expect(container.textContent).toContain('amd64');
        expect(button('Configure').disabled).toBe(false);
    });

    it("can't configure or restart an unreachable daemon", async () => {
        await render(<OrchestrationPage />);
        await act(async () => byText('drone-host').click());
        expect(container.textContent).toContain('Unavailable: no route');
        expect(button('Configure').disabled).toBe(true);
        expect(button('Restart Daemon').disabled).toBe(true);
    });
});

describe('DaemonList', () => {
    it('shows why the list failed', async () => {
        await render(<DaemonList daemons={null} error="down" selectedIp={null} onSelect={() => {}} follows={{}} />);
        expect(container.textContent).toContain('down');
        expect(container.textContent).not.toContain('Loading daemons');
    });
});
