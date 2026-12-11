// The Mission Builder canvas: React Flow with the actions as nodes and the
// transitions as edges. Dropping an action from the palette adds a node with
// its schema's defaults; drawing a connection asks for the event
// (ConnectModal); right-click sets the start state or deletes. Must be inside
// a ReactFlowProvider.
import { useState, useCallback, useEffect, useEffectEvent } from 'react';
import {
    ReactFlow,
    Background,
    Controls,
    MiniMap,
    applyNodeChanges,
    applyEdgeChanges,
    addEdge,
    useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import TaskNode from './TaskNode.jsx';
import SelfLoopEdge from './SelfLoopEdge.jsx';
import ConnectModal from './ConnectModal.jsx';
import CanvasContextMenu from '../CanvasContextMenu.jsx';
import { nextNodeId } from './useMissionGraph.js';
import { coerceDefault, edgeAppearance, getNamedAreas } from './layout.js';

const nodeTypes = { taskNode: TaskNode };
const edgeTypes = { selfLoop: SelfLoopEdge };

function FsmCanvas({
    nodes,
    edges,
    setNodes,
    setEdges,
    eventInstances,
    setEventInstances,
    startNodeId,
    setStartNodeId,
    schema,
    features,
    setPanelNode,
    setPanelEdgeId,
    pushSnapshot,
    theme,
    engines,
    active = true,
}) {
    const { screenToFlowPosition } = useReactFlow();
    const [connectModal, setConnectModal] = useState({ visible: false, connection: null });
    const [contextMenu, setContextMenu] = useState(null);
    const namedAreas = getNamedAreas(features);

    const onNodesChange = useCallback((changes) => setNodes((ns) => applyNodeChanges(changes, ns)), [setNodes]);
    const onEdgesChange = useCallback((changes) => setEdges((es) => applyEdgeChanges(changes, es)), [setEdges]);

    // Called when a connection is drawn between two handles (including self-loops)
    const onConnect = useCallback((connection) => {
        setConnectModal({ visible: true, connection });
    }, []);

    const onEdgeClick = useCallback(
        (event, edge) => {
            setPanelEdgeId(edge.id);
        },
        [setPanelEdgeId],
    );

    function confirmConnect(connection, eventId) {
        pushSnapshot();
        const isSelfLoop = connection.source === connection.target;
        setEdges((es) =>
            addEdge(
                {
                    ...connection,
                    type: isSelfLoop ? 'selfLoop' : 'smoothstep',
                    data: { eventId },
                    label: eventId,
                    ...edgeAppearance(eventId),
                },
                es,
            ),
        );
    }

    // Drag from palette onto canvas
    const onDragOver = useCallback((event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
    }, []);

    const onDrop = useCallback(
        (event) => {
            event.preventDefault();
            const typeName = event.dataTransfer.getData('application/reactflow/typeName');
            if (!typeName) return;

            const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
            const id = nextNodeId();
            const isFirst = nodes.length === 0;

            // Build defaults from schema. field.default is always a raw string
            // (FieldSchema.default_value's wire type) regardless of the
            // field's actual kind -- coerce it to match, or a number/boolean
            // field silently carries a string default all the way to /api/build,
            // which fails with a Go type error ("10.0" isn't a float32) that
            // Validate's lighter checking never catches.
            const fields = schema.actions[typeName]?.fields ?? [];
            const defaultParams = Object.fromEntries(
                fields.filter((f) => 'default' in f).map((f) => [f.name, coerceDefault(f)]),
            );

            const base = typeName
                .replace(/([A-Z])/g, '_$1')
                .toLowerCase()
                .replace(/^_/, '');
            const count = nodes.filter((n) => n.data.type_name === typeName).length;
            const instanceId = `${base}_${count + 1}`;

            const newNode = {
                id,
                type: 'taskNode',
                position,
                data: {
                    type_name: typeName,
                    instance_id: instanceId,
                    params: defaultParams,
                    isStart: isFirst,
                    schema: schema.actions[typeName],
                    namedAreas,
                    onUpdate: (params) =>
                        setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, params } } : n))),
                    onUpdateId: (newId) =>
                        setNodes((ns) =>
                            ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, instance_id: newId } } : n)),
                        ),
                    onOpenPanel: () => setPanelNode(id),
                },
            };

            pushSnapshot();
            setNodes((ns) => [...ns, newNode]);
            if (isFirst) setStartNodeId(id);
        },
        [nodes, schema, namedAreas, screenToFlowPosition, pushSnapshot, setNodes, setPanelNode, setStartNodeId],
    );

    // Right-click context menu on a node
    const onNodeContextMenu = useCallback((event, node) => {
        event.preventDefault();
        setContextMenu({ x: event.clientX, y: event.clientY, nodeId: node.id });
    }, []);

    // Right-click context menu on an edge
    const onEdgeContextMenu = useCallback((event, edge) => {
        event.preventDefault();
        setContextMenu({ x: event.clientX, y: event.clientY, edgeId: edge.id });
    }, []);

    function setAsStart(nodeId) {
        pushSnapshot();
        setStartNodeId(nodeId);
        setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, isStart: n.id === nodeId } })));
        setContextMenu(null);
    }

    function deleteNode(nodeId) {
        pushSnapshot();
        setNodes((ns) => ns.filter((n) => n.id !== nodeId));
        setEdges((es) => es.filter((e) => e.source !== nodeId && e.target !== nodeId));
        if (startNodeId === nodeId) setStartNodeId(null);
        setContextMenu(null);
    }

    // Sync namedAreas into all node data when features change (an effect
    // event: namedAreas is derived from features, so it isn't a dependency)
    const syncNamedAreas = useEffectEvent(() => {
        setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, namedAreas } })));
    });
    useEffect(() => syncNamedAreas(), [features]);

    return (
        <div style={{ flex: 1, position: 'relative' }} onClick={() => setContextMenu(null)}>
            <ReactFlow
                colorMode={theme}
                deleteKeyCode={active ? 'Backspace' : null}
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                onEdgeClick={onEdgeClick}
                onDragOver={onDragOver}
                onDrop={onDrop}
                onNodeContextMenu={onNodeContextMenu}
                onEdgeContextMenu={onEdgeContextMenu}
                fitView
            >
                <Controls />
                <MiniMap />
                <Background variant="dots" gap={12} size={1} />
            </ReactFlow>

            <CanvasContextMenu
                position={contextMenu}
                onClose={() => setContextMenu(null)}
                items={
                    contextMenu?.nodeId
                        ? [
                              { label: '▶ Set as Start State', onClick: () => setAsStart(contextMenu.nodeId) },
                              { label: '🗑 Delete node', danger: true, onClick: () => deleteNode(contextMenu.nodeId) },
                          ]
                        : [
                              { label: '✏ Edit transition', onClick: () => setPanelEdgeId(contextMenu?.edgeId) },
                              {
                                  label: '🗑 Delete transition',
                                  danger: true,
                                  onClick: () => {
                                      pushSnapshot();
                                      setEdges((es) => es.filter((e) => e.id !== contextMenu.edgeId));
                                  },
                              },
                          ]
                }
            />

            <ConnectModal
                visible={connectModal.visible}
                onHide={() => setConnectModal({ visible: false, connection: null })}
                connection={connectModal.connection}
                eventInstances={eventInstances}
                schema={schema}
                engines={engines}
                onConfirm={confirmConnect}
                onAddEvent={(ev) => setEventInstances((evs) => [...evs, ev])}
            />
        </div>
    );
}

export default FsmCanvas;
