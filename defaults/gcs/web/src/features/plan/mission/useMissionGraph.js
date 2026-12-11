// The Mission Builder's graph: its nodes (actions), edges (transitions),
// event instances and start state, the map features, which node's panel is
// open, undo/redo (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y, on whichever Plan tab is
// shown), and the draft kept in localStorage (see missionDraft.js).
//
// Nodes carry their type's schema and an onOpenPanel callback in data; the
// draft and the undo snapshots drop both, and hydrateNodes puts them back.
// schema is the action/event schema FsmPalette loaded.
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { loadMissionDraft, saveMissionDraft, highestNodeNumber } from './missionDraft.js';
import { bfsLayout, edgeAppearance } from './layout.js';

// Ids of new nodes: past every id restored from the draft
let nodeIdCounter = 1;
export function nextNodeId() {
    return `node-${nodeIdCounter++}`;
}

export function useMissionGraph(schema) {
    const [panelNodeId, setPanelNodeId] = useState(null);
    // Nodes keep a callback and their type's schema in data; neither is
    // stored, so put them back on nodes coming from a draft or snapshot.
    // A draft is hydrated before any schema has loaded (current null); the
    // schema effect below fills it in.
    const schemaRef = useRef(null);
    const hydrateNodes = (ns, current) =>
        ns.map((n) => ({
            ...n,
            data: {
                ...n.data,
                schema: current?.actions[n.data.type_name],
                onOpenPanel: () => setPanelNodeId(n.id),
            },
        }));
    const [missionDraft] = useState(() => {
        const draft = loadMissionDraft();
        nodeIdCounter = Math.max(nodeIdCounter, highestNodeNumber(draft.nodes) + 1);
        return draft;
    });
    const [nodes, setNodes] = useState(() => hydrateNodes(missionDraft.nodes, null));
    const [edges, setEdges] = useState(missionDraft.edges);
    const [eventInstances, setEventInstances] = useState(missionDraft.eventInstances);
    const [startNodeId, setStartNodeId] = useState(missionDraft.startNodeId);
    const [features, setFeatures] = useState(missionDraft.features);
    // Undo / redo history
    const pastRef = useRef([]);
    const futureRef = useRef([]);
    const [canUndo, setCanUndo] = useState(false);
    const [canRedo, setCanRedo] = useState(false);
    useEffect(() => {
        schemaRef.current = schema;
    }, [schema]);
    // The schema follows the vehicle's driver cap; nodes keep their own copy
    // of their type's schema, so refresh it.
    useEffect(() => {
        // Nodes are React Flow's state, which it changes too, so the schema
        // is copied in when it changes rather than derived during render
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, schema: schema.actions[n.data.type_name] } })));
    }, [schema]);

    function snapshotCurrent() {
        return {
            nodes: nodes.map((n) => ({
                id: n.id,
                type: n.type,
                position: n.position,
                data: {
                    type_name: n.data.type_name,
                    instance_id: n.data.instance_id,
                    params: n.data.params,
                    isStart: n.data.isStart,
                },
            })),
            edges,
            eventInstances,
            startNodeId,
        };
    }

    function applySnapshot(snap) {
        setNodes(hydrateNodes(snap.nodes, schemaRef.current));
        setEdges(snap.edges);
        setEventInstances(snap.eventInstances);
        setStartNodeId(snap.startNodeId);
    }

    function pushSnapshot() {
        const snap = snapshotCurrent();
        pastRef.current = [...pastRef.current.slice(-49), snap];
        futureRef.current = [];
        setCanUndo(true);
        setCanRedo(false);
    }

    function undo() {
        if (!pastRef.current.length) return;
        const snap = pastRef.current[pastRef.current.length - 1];
        futureRef.current = [snapshotCurrent(), ...futureRef.current.slice(0, 49)];
        pastRef.current = pastRef.current.slice(0, -1);
        applySnapshot(snap);
        setCanUndo(pastRef.current.length > 0);
        setCanRedo(true);
    }

    function redo() {
        if (!futureRef.current.length) return;
        const snap = futureRef.current[0];
        pastRef.current = [...pastRef.current.slice(-49), snapshotCurrent()];
        futureRef.current = futureRef.current.slice(1);
        applySnapshot(snap);
        setCanUndo(true);
        setCanRedo(futureRef.current.length > 0);
    }

    // Stable keyboard handler via refs so it doesn't re-register on every render
    const undoRef = useRef(undo);
    const redoRef = useRef(redo);
    useEffect(() => {
        undoRef.current = undo;
    });
    useEffect(() => {
        redoRef.current = redo;
    });
    useEffect(() => {
        function onKeyDown(e) {
            if (!(e.ctrlKey || e.metaKey)) return;
            if (e.key === 'z' && !e.shiftKey) {
                e.preventDefault();
                undoRef.current();
            }
            if (e.key === 'y' || (e.key === 'z' && e.shiftKey)) {
                e.preventDefault();
                redoRef.current();
            }
        }
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    // Debounced, since dragging a node changes it every frame; pagehide
    // flushes whatever the debounce hasn't written yet.
    const missionDraftRef = useRef(null);
    // An effect event: the draft is the graph the deps below describe
    const draftSnapshot = useEffectEvent(() => snapshotCurrent());
    useEffect(() => {
        missionDraftRef.current = { ...draftSnapshot(), features };
        const timer = setTimeout(() => saveMissionDraft(missionDraftRef.current), 500);
        return () => clearTimeout(timer);
    }, [nodes, edges, eventInstances, startNodeId, features]);
    useEffect(() => {
        const flush = () => {
            if (missionDraftRef.current) saveMissionDraft(missionDraftRef.current);
        };
        window.addEventListener('pagehide', flush);
        return () => window.removeEventListener('pagehide', flush);
    }, []);

    function highlightErrorNodes(errors) {
        const errorIds = new Set(errors.map((e) => e.node_id));
        setNodes((ns) =>
            ns.map((n) => ({
                ...n,
                data: { ...n.data, _hasError: errorIds.has(n.data.instance_id) },
            })),
        );
    }

    function clearErrorNodes() {
        setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, _hasError: false } })));
    }

    function updateNodeParams(nodeId, params) {
        pushSnapshot();
        setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, params } } : n)));
    }

    function updateNodeId(nodeId, newId) {
        pushSnapshot();
        setNodes((ns) => ns.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, instance_id: newId } } : n)));
    }

    function updateEventParams(instanceId, params) {
        pushSnapshot();
        setEventInstances((evs) => evs.map((ev) => (ev.instance_id === instanceId ? { ...ev, params } : ev)));
    }

    function deleteEdge(edgeId) {
        pushSnapshot();
        setEdges((es) => es.filter((e) => e.id !== edgeId));
    }

    function deleteNodeById(nodeId) {
        pushSnapshot();
        setNodes((ns) => ns.filter((n) => n.id !== nodeId));
        setEdges((es) => es.filter((e) => e.source !== nodeId && e.target !== nodeId));
        if (startNodeId === nodeId) setStartNodeId(null);
        setPanelNodeId(null);
    }

    // Clears the canvas, after asking; false if it was empty or the operator
    // said no.
    function newMission() {
        if (nodes.length === 0 && edges.length === 0) return false;
        if (!window.confirm('Start a new mission? The current canvas will be cleared.')) return false;
        pushSnapshot();
        setNodes([]);
        setEdges([]);
        setEventInstances([]);
        setStartNodeId(null);
        return true;
    }

    function loadFromParsed(parsed) {
        pushSnapshot();

        // Use instance_id as the React Flow node id for simplicity
        const rfNodes = parsed.nodes.map((n) => ({
            id: n.instance_id,
            type: 'taskNode',
            position: { x: 0, y: 0 },
            data: {
                type_name: n.type_name,
                instance_id: n.instance_id,
                params: n.params,
                isStart: n.instance_id === parsed.start_id,
                schema: schema.actions[n.type_name],
                onOpenPanel: () => setPanelNodeId(n.instance_id),
            },
        }));

        const rfEdges = parsed.edges.map((e) => {
            const isSelfLoop = e.source === e.target;
            const evId = e.event_id;
            return {
                id: `e-${e.source}-${evId}-${e.target}`,
                source: e.source,
                target: e.target,
                type: isSelfLoop ? 'selfLoop' : 'smoothstep',
                data: { eventId: evId },
                label: evId,
                ...edgeAppearance(evId),
            };
        });

        const nodeIds = rfNodes.map((n) => n.id);
        const positions = bfsLayout(nodeIds, parsed.start_id, parsed.edges);
        rfNodes.forEach((n) => {
            n.position = positions[n.id] || { x: 0, y: 0 };
        });

        setNodes(rfNodes);
        setEdges(rfEdges);
        setEventInstances(parsed.events);
        setStartNodeId(parsed.start_id ?? rfNodes[0]?.id ?? null);
    }

    return {
        nodes,
        setNodes,
        edges,
        setEdges,
        eventInstances,
        setEventInstances,
        startNodeId,
        setStartNodeId,
        features,
        setFeatures,
        panelNodeId,
        setPanelNodeId,
        canUndo,
        canRedo,
        undo,
        redo,
        pushSnapshot,
        loadFromParsed,
        newMission,
        highlightErrorNodes,
        clearErrorNodes,
        updateNodeParams,
        updateNodeId,
        updateEventParams,
        deleteEdge,
        deleteNodeById,
    };
}
