// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { useMissionGraph } from './useMissionGraph.js';
import { MISSION_DRAFT_KEY } from './missionDraft.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const schema = { actions: { TakeOff: { fields: [] }, Land: { fields: [] } }, events: {}, enums: {} };
const node = (id, type_name) => ({
    id,
    type: 'taskNode',
    position: { x: 0, y: 0 },
    data: { type_name, instance_id: id, params: {}, isStart: false },
});
const parsed = {
    nodes: [
        { instance_id: 'take_off', type_name: 'TakeOff', params: {} },
        { instance_id: 'land', type_name: 'Land', params: {} },
    ],
    edges: [{ source: 'take_off', event_id: 'done', target: 'land' }],
    events: [],
    start_id: 'take_off',
};

let root;
let seen;

beforeEach(() => {
    localStorage.clear();
});

afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    document.body.innerHTML = '';
});

function Probe({ onValue }) {
    onValue(useMissionGraph(schema));
    return null;
}

async function start() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () =>
        root.render(
            <Probe
                onValue={(v) => {
                    seen = v;
                }}
            />,
        ),
    );
}

const ids = () => seen.nodes.map((n) => n.id);

describe('useMissionGraph', () => {
    it('undoes and redoes a change made after a snapshot', async () => {
        await start();
        act(() => {
            seen.pushSnapshot();
            seen.setNodes([node('a', 'TakeOff')]);
        });
        expect(ids()).toEqual(['a']);
        expect(seen.canUndo).toBe(true);
        act(() => seen.undo());
        expect(ids()).toEqual([]);
        expect(seen.canRedo).toBe(true);
        act(() => seen.redo());
        expect(ids()).toEqual(['a']);
        expect(seen.nodes[0].data.schema).toBe(schema.actions.TakeOff);
    });

    it('keeps the last 50 snapshots', async () => {
        await start();
        for (let i = 0; i < 60; i++)
            act(() => {
                seen.pushSnapshot();
                seen.setNodes([node(`n${i}`, 'Land')]);
            });
        for (let i = 0; i < 60; i++) act(() => seen.undo());
        expect(ids()).toEqual(['n9']);
        expect(seen.canUndo).toBe(false);
    });

    it('loads a parsed DSL graph laid out from its start, undoable in one step', async () => {
        await start();
        act(() => seen.setNodes([node('a', 'TakeOff')]));
        act(() => seen.loadFromParsed(parsed));
        expect(ids()).toEqual(['take_off', 'land']);
        expect(seen.startNodeId).toBe('take_off');
        expect(seen.nodes[1].position).toEqual({ x: 260, y: 0 });
        expect(seen.edges[0]).toMatchObject({ id: 'e-take_off-done-land', type: 'smoothstep', label: 'done' });
        act(() => seen.undo());
        expect(ids()).toEqual(['a']);
    });

    it('undoes with Ctrl+Z and redoes with Ctrl+Shift+Z', async () => {
        await start();
        act(() => {
            seen.pushSnapshot();
            seen.setNodes([node('a', 'TakeOff')]);
        });
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
        });
        expect(ids()).toEqual([]);
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true }));
        });
        expect(ids()).toEqual(['a']);
    });

    it('writes the draft on pagehide before the debounce has', async () => {
        vi.useFakeTimers();
        await start();
        act(() => seen.setNodes([node('a', 'TakeOff')]));
        expect(localStorage.getItem(MISSION_DRAFT_KEY)).toBeNull();
        act(() => {
            window.dispatchEvent(new Event('pagehide'));
        });
        expect(JSON.parse(localStorage.getItem(MISSION_DRAFT_KEY)).nodes.map((n) => n.id)).toEqual(['a']);
    });

    it('marks and clears the nodes with errors, by instance id', async () => {
        await start();
        act(() => seen.setNodes([node('a', 'TakeOff'), node('b', 'Land')]));
        act(() => seen.highlightErrorNodes([{ node_id: 'b' }]));
        expect(seen.nodes.map((n) => n.data._hasError)).toEqual([false, true]);
        act(() => seen.clearErrorNodes());
        expect(seen.nodes.map((n) => n.data._hasError)).toEqual([false, false]);
    });
});
