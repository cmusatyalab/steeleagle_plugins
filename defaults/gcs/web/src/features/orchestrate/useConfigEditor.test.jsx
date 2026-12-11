// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { useConfigEditor } from './useConfigEditor.js';
import { applyConfig, checkConfig, convertConfig, fetchConfig, fetchPackages } from './api.js';

vi.mock('./api.js', () => ({
    fetchConfig: vi.fn(),
    fetchPackages: vi.fn(),
    convertConfig: vi.fn(),
    checkConfig: vi.fn(),
    applyConfig: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const service = (name) => ({
    name,
    type: 'engine',
    auth: '',
    simulate: false,
    plugin: { plugin: name, package: 'github.com/org/repo', isolation: '', environment: '', args: null, extra: null },
    extra: null,
});
const form = {
    daemon: { port: 9000, lcs: null, hostname: 'swap', cert: '', orchestrator: null, extra: null },
    simulator: null,
    services: [service('decoder'), service('yolo')],
    extra: null,
};
const config = { raw_toml: 'x = 1', config_hash: 'h1', own: false, self_service: '', form_error: null, form };
const daemon = { ip: '100.64.0.2', hostname: 'swap' };

let root;
let seen;
let onApplied;

beforeEach(() => {
    fetchConfig.mockResolvedValue({ data: config, error: null });
    fetchPackages.mockResolvedValue({ data: [], error: null });
    checkConfig.mockResolvedValue({ data: { errors: [], warnings: [], blocking: false }, error: null });
    onApplied = vi.fn();
});

afterEach(() => {
    act(() => root.unmount());
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

function Probe({ focus, onValue }) {
    onValue(useConfigEditor(daemon, focus, onApplied));
    return null;
}

async function open(focus = null) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
        root.render(
            <Probe
                focus={focus}
                onValue={(v) => {
                    seen = v;
                }}
            />,
        ),
    );
    await act(async () => {});
}

describe('useConfigEditor', () => {
    it('loads the config as a form, with the daemon packages', async () => {
        await open();
        expect(fetchConfig).toHaveBeenCalledWith('100.64.0.2');
        expect(seen.loading).toBe(false);
        expect(seen.mode).toBe('form');
        expect(seen.state.services.map((s) => s.name)).toEqual(['decoder', 'yolo']);
        expect(seen.notice).toBeNull();
    });

    it("falls back to raw TOML for a config the form can't show", async () => {
        fetchConfig.mockResolvedValue({ data: { ...config, form: null, form_error: 'odd key' }, error: null });
        await open();
        expect(seen.mode).toBe('raw');
        expect(seen.raw).toBe('x = 1');
        expect(seen.notice).toContain('odd key');
    });

    it("says when the packages or the focused service can't be shown", async () => {
        fetchPackages.mockResolvedValue({ data: null, error: 'no route' });
        await open('missing');
        expect(seen.notice).toContain("Couldn't list this daemon's packages (no route)");
        expect(seen.notice).toContain("missing isn't in this daemon's config.");
    });

    it('says why the config could not be loaded', async () => {
        fetchConfig.mockResolvedValue({ data: null, error: 'denied' });
        await open();
        expect(seen.loadError).toBe('denied');
    });

    it("won't switch to raw TOML while the form has errors", async () => {
        await open();
        act(() =>
            seen.setState((s) => ({ ...s, services: s.services.map((x, i) => (i === 0 ? { ...x, name: '' } : x)) })),
        );
        await act(async () => seen.switchMode('raw'));
        expect(seen.showErrors).toBe(true);
        expect(seen.error).toBe('Fix the errors in the form first.');
        expect(convertConfig).not.toHaveBeenCalled();
        expect(seen.mode).toBe('form');
    });

    it('switches to raw TOML through the GCS', async () => {
        convertConfig.mockResolvedValue({ data: { raw_toml: 'y = 2' }, error: null });
        await open();
        await act(async () => seen.switchMode('raw'));
        expect(convertConfig).toHaveBeenCalledWith({ to: 'raw', form: seen.form });
        expect(seen.mode).toBe('raw');
        expect(seen.raw).toBe('y = 2');
    });

    it('lists the check errors, or asks to confirm', async () => {
        checkConfig.mockResolvedValueOnce({
            data: { errors: ['bad port'], warnings: [], blocking: false },
            error: null,
        });
        await open();
        await act(async () => seen.review());
        expect(seen.errorList).toEqual(['bad port']);
        expect(seen.confirm).toBeNull();
        await act(async () => seen.review());
        expect(seen.errorList).toBeNull();
        expect(seen.confirm).toMatchObject({ errors: [], blocking: false, confirmations: [] });
    });

    it('shows a conflict, which Reload clears', async () => {
        applyConfig.mockResolvedValue({ error: 'changed', conflict: true, errors: null, networkError: false });
        await open();
        await act(async () => seen.review());
        await act(async () => seen.apply());
        expect(applyConfig).toHaveBeenCalledWith('100.64.0.2', 'h1', { form: seen.form });
        expect(seen.conflict).toBe(true);
        expect(seen.confirm).toBeNull();
        await act(async () => seen.load());
        expect(seen.conflict).toBe(false);
        expect(fetchConfig).toHaveBeenCalledTimes(2);
    });

    it('shows why the daemon refused the config', async () => {
        applyConfig.mockResolvedValue({
            error: 'the config is invalid',
            conflict: false,
            errors: ['e1'],
            networkError: false,
        });
        await open();
        await act(async () => seen.review());
        await act(async () => seen.apply());
        expect(seen.error).toBe('the config is invalid');
        expect(seen.errorList).toEqual(['e1']);
    });

    it('hands an applied config to the page', async () => {
        applyConfig.mockResolvedValue({ error: null, conflict: false, errors: null, networkError: false });
        await open();
        await act(async () => seen.review());
        await act(async () => seen.apply());
        expect(onApplied).toHaveBeenCalledWith('100.64.0.2', 'applied');
    });
});
