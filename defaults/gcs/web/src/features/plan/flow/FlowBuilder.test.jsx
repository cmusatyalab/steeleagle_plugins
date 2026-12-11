// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import FlowBuilder from './FlowBuilder.jsx';
import { emptyFlow } from '../../../shared/flows/flowModel.js';

const show = vi.hoisted(() => vi.fn());
vi.mock('../../../shared/toast.jsx', () => ({ useToast: () => show }));
vi.mock('../api.js', () => ({
    fetchDefaultFlow: vi.fn(async () => ({ data: null, error: 'default flow x.toml: bad' })),
    pushFlowTemplate: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;

beforeEach(() => {
    globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
    };
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ status: 200, json: async () => ({ daemons: [], unavailable: [] }) })),
    );
});

afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

describe('FlowBuilder', () => {
    it('says why the default flow was not loaded', async () => {
        const container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        await act(async () =>
            root.render(
                <FlowBuilder theme="dark" flow={emptyFlow()} setFlow={() => {}} catalog={null} setCatalog={() => {}} />,
            ),
        );
        await act(async () => {});
        expect(show).toHaveBeenCalledWith({
            severity: 'error',
            summary: 'Default flow not loaded',
            detail: 'default flow x.toml: bad',
        });
    });
});
