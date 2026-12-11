// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import PlanPage from './PlanPage.jsx';
import { compileMission } from './api.js';
import { MISSION_DRAFT_KEY, MISSION_DRAFT_VERSION } from './mission/missionDraft.js';

const show = vi.hoisted(() => vi.fn());
vi.mock('../../shared/toast.jsx', () => ({ useToast: () => show }));
vi.mock('./api.js', () => ({
    fetchSchema: vi.fn(async () => ({
        data: { actions: { TakeOff: { fields: [] } }, events: {}, enums: {} },
        error: null,
        aborted: false,
    })),
    compileMission: vi.fn(),
    buildMission: vi.fn(),
    renderDsl: vi.fn(async () => ({ data: 'Actions:\n', error: null, aborted: false })),
    parseDsl: vi.fn(),
    deployMission: vi.fn(),
    fetchDefaultFlow: vi.fn(async () => ({ data: { configured: false }, error: null })),
    pushFlowTemplate: vi.fn(),
}));
vi.mock('../ai/chat/ChatPage.jsx', () => ({ default: () => <div>chat stub</div> }));
vi.mock('../ai/inferred-mission/InferredMissionPage.jsx', () => ({ default: () => <div>inferred stub</div> }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;
let container;

beforeEach(() => {
    localStorage.clear();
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

// A draft with one action, the start state
function seedDraft() {
    localStorage.setItem(
        MISSION_DRAFT_KEY,
        JSON.stringify({
            version: MISSION_DRAFT_VERSION,
            nodes: [
                {
                    id: 'node-1',
                    type: 'taskNode',
                    position: { x: 0, y: 0 },
                    data: { type_name: 'TakeOff', instance_id: 'take_off_1', params: {}, isStart: true },
                },
            ],
            edges: [],
            eventInstances: [],
            startNodeId: 'node-1',
            features: '{"type":"FeatureCollection","features":[]}',
        }),
    );
}

async function render() {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
        root.render(
            <PlanPage theme="dark" vehicles={[]} squadList={[]} uploadState={null} setUploadState={() => {}} visible />,
        ),
    );
    await act(async () => {});
}

const button = (label) => [...container.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const click = (label) =>
    act(async () => {
        button(label).click();
    });

describe('PlanPage', () => {
    it('shows its six tabs', async () => {
        await render();
        for (const tab of ['Mission Builder', 'Flow Builder', 'Map', 'DSL', 'Chat', 'Inferred Mission']) {
            expect(container.textContent).toContain(tab);
        }
    });

    it("won't compile without a start state", async () => {
        await render();
        await click('Compile');
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warn', summary: 'No start state' }));
        expect(compileMission).not.toHaveBeenCalled();
    });

    it('compiles, then allows Download and Deploy', async () => {
        seedDraft();
        compileMission.mockResolvedValue({ data: {}, error: null });
        await render();
        expect(button('Deploy').disabled).toBe(true);
        await click('Compile');
        expect(compileMission).toHaveBeenCalledWith(expect.objectContaining({ start_id: 'take_off_1' }));
        expect(show).toHaveBeenCalledWith({
            severity: 'success',
            summary: 'Compiled',
            detail: 'Mission is valid — ready to build.',
        });
        expect(button('Deploy').disabled).toBe(false);
        expect(button('Download amd64').disabled).toBe(false);
    });

    it("shows the compiler's first error", async () => {
        seedDraft();
        compileMission.mockResolvedValue({
            data: { errors: [{ node_id: 'take_off_1', message: 'Altitude is required' }] },
            error: null,
        });
        await render();
        await click('Compile');
        expect(show).toHaveBeenCalledWith({
            severity: 'error',
            summary: 'Compile error',
            detail: 'Altitude is required',
        });
        expect(button('Deploy').disabled).toBe(true);
    });
});
