// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { useMissionActions } from './useMissionActions.js';
import { buildMission, compileMission, deployMission, parseDsl } from '../api.js';
import { initialUploadState } from '../../../shared/missionUpload/missionUpload.js';
import { emptyFlow } from '../../../shared/flows/flowModel.js';

const show = vi.hoisted(() => vi.fn());
vi.mock('../../../shared/toast.jsx', () => ({ useToast: () => show }));
vi.mock('../api.js', () => ({
    compileMission: vi.fn(),
    buildMission: vi.fn(),
    renderDsl: vi.fn(),
    parseDsl: vi.fn(),
    deployMission: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const graph = {
    nodes: [{ id: 'n1', data: { instance_id: 'take_off', type_name: 'TakeOff', params: {} } }],
    edges: [],
    eventInstances: [],
    startNodeId: 'n1',
    features: '{}',
    highlightErrorNodes: vi.fn(),
    clearErrorNodes: vi.fn(),
    loadFromParsed: vi.fn(),
    newMission: vi.fn(),
};

let root;
let seen;

afterEach(() => {
    act(() => root.unmount());
    vi.clearAllMocks();
    document.body.innerHTML = '';
});

function Probe({ onValue, ...args }) {
    onValue(useMissionActions(args));
    return null;
}

async function start(args) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const props = {
        graph,
        flow: emptyFlow(),
        catalog: null,
        dslFlow: null,
        uploadState: null,
        setUploadState: vi.fn(),
        onCanvasReplaced: vi.fn(),
        onShowMission: vi.fn(),
        ...args,
    };
    await act(async () =>
        root.render(
            <Probe
                onValue={(v) => {
                    seen = v;
                }}
                {...props}
            />,
        ),
    );
    return props;
}

describe('useMissionActions', () => {
    it("won't start a deploy while an upload is running", async () => {
        const props = await start({ uploadState: initialUploadState(['alpha']) });
        const accepted = vi.fn();
        await act(async () => seen.deploy(['alpha'], 'survey', accepted));
        expect(accepted).toHaveBeenCalled();
        expect(show).toHaveBeenCalledWith(
            expect.objectContaining({ severity: 'warn', summary: 'Upload already in progress' }),
        );
        expect(deployMission).not.toHaveBeenCalled();
        expect(props.setUploadState).not.toHaveBeenCalled();
    });

    it('sends nothing while the flow catalog is unavailable', async () => {
        const flow = { ...emptyFlow(), nodes: [{ id: 'p', kind: 'producer' }] };
        await start({ flow, catalog: { daemons: [], unavailable: [], error: 'down' } });
        await act(async () => seen.compile());
        expect(show).toHaveBeenCalledWith(
            expect.objectContaining({ severity: 'warn', summary: 'Flow catalog unavailable' }),
        );
        expect(compileMission).not.toHaveBeenCalled();
    });

    it('says why a compile failed unexpectedly, and is ready to compile again', async () => {
        compileMission.mockRejectedValue(new Error('boom'));
        await start();
        await act(async () => seen.compile());
        expect(show).toHaveBeenCalledWith({ severity: 'error', summary: 'Compile failed', detail: 'boom' });
        expect(seen.compiling).toBe(false);
    });

    it('says why a build failed unexpectedly, and is ready to build again', async () => {
        compileMission.mockResolvedValue({ data: {}, error: null });
        buildMission.mockRejectedValue(new Error('boom'));
        await start();
        await act(async () => seen.compile());
        await act(async () => seen.downloadBinary('arm64'));
        expect(show).toHaveBeenCalledWith({ severity: 'error', summary: 'Build failed', detail: 'boom' });
        expect(seen.building).toBe(null);
    });

    it('says why an AI reply has no draft to apply', async () => {
        await start();
        let failure;
        await act(async () => {
            await seen.applyAIArtifact('fsm-builder', { payload: {} }).catch((e) => {
                failure = e;
            });
        });
        expect(failure.message).toBe('This reply has no DSL draft to apply.');
        expect(show).toHaveBeenCalledWith({
            severity: 'error',
            summary: 'Could not apply draft',
            detail: 'This reply has no DSL draft to apply.',
        });
        expect(parseDsl).not.toHaveBeenCalled();
    });

    it('loads an applied DSL, shows the Mission Builder, and drops the DSL edit', async () => {
        const parsed = { nodes: [{ instance_id: 'a' }], edges: [], events: [], start_id: 'a' };
        parseDsl.mockResolvedValue({ data: parsed, error: null });
        const props = await start();
        await act(async () => seen.applyDsl('Task {}'));
        expect(graph.loadFromParsed).toHaveBeenCalledWith(parsed);
        expect(props.onCanvasReplaced).toHaveBeenCalled();
        expect(props.onShowMission).toHaveBeenCalled();
        expect(show).toHaveBeenCalledWith({
            severity: 'success',
            summary: 'DSL applied',
            detail: '1 actions, 0 events',
        });
    });
});
