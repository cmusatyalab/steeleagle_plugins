// The Mission Builder tab: its toolbar (vehicle, undo/redo, New, Load and
// Export DSL, Compile, Download, Deploy), the action palette and canvas, the
// status bar, and the panels editing a node or a transition.
//
// graph is useMissionGraph's and actions useMissionActions'; schema and
// setSchema the action/event schema (FsmPalette loads it for the flow's
// vehicle); flow, setFlow and catalog the Flow Builder's; vehicles and
// squadList the app's; active whether this tab is shown (for the canvas's
// Backspace delete).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'primereact/button';
import { SplitButton } from 'primereact/splitbutton';
import { ReactFlowProvider } from '@xyflow/react';
import FsmCanvas from './FsmCanvas.jsx';
import FsmPalette from './FsmPalette.jsx';
import TaskNodePanel from './TaskNodePanel.jsx';
import EdgePanel from './EdgePanel.jsx';
import DeployDialog from './DeployDialog.jsx';
import VehiclePicker from '../VehiclePicker.jsx';
import { canvasThemeVars } from '../../../shared/flows/canvasTheme.js';
import { engineChoices } from '../flow/flowEngines.js';
import { runValidation } from './validation.js';
import { getNamedAreas } from './layout.js';

function MissionBuilderTab({
    graph,
    actions,
    schema,
    setSchema,
    flow,
    setFlow,
    catalog,
    vehicles,
    squadList,
    theme,
    active,
}) {
    const {
        nodes,
        setNodes,
        edges,
        setEdges,
        eventInstances,
        setEventInstances,
        startNodeId,
        setStartNodeId,
        features,
        panelNodeId,
        setPanelNodeId,
        canUndo,
        canRedo,
        undo,
        redo,
        pushSnapshot,
        updateNodeParams,
        updateNodeId,
        updateEventParams,
        deleteEdge,
        deleteNodeById,
    } = graph;
    const fileInputRef = useRef(null);
    const panelNode = panelNodeId ? nodes.find((n) => n.id === panelNodeId) : null;
    const [panelEdgeId, setPanelEdgeId] = useState(null);
    const panelEdge = panelEdgeId ? edges.find((e) => e.id === panelEdgeId) : null;
    const panelEventInstance = panelEdge
        ? eventInstances.find((ev) => ev.instance_id === panelEdge.data?.eventId)
        : null;
    const panelEdgeSourceLabel = panelEdge
        ? (nodes.find((n) => n.id === panelEdge.source)?.data.instance_id ?? panelEdge.source)
        : '';
    const panelEdgeTargetLabel = panelEdge
        ? (nodes.find((n) => n.id === panelEdge.target)?.data.instance_id ?? panelEdge.target)
        : '';
    const [deployDialogVisible, setDeployDialogVisible] = useState(false);
    const [deployTargets, setDeployTargets] = useState([]);
    const [deployName, setDeployName] = useState('');

    // Validation warnings by node, debounced
    const [validationIssues, setValidationIssues] = useState({});
    useEffect(() => {
        const timer = setTimeout(() => {
            const { issues } = runValidation(nodes, schema, startNodeId);
            setValidationIssues(issues);
        }, 500);
        return () => clearTimeout(timer);
    }, [nodes, startNodeId, schema]);
    const nodesWithWarnings = useMemo(
        () =>
            nodes.map((n) => ({
                ...n,
                data: { ...n.data, _warnings: validationIssues[n.id] ?? [] },
            })),
        [nodes, validationIssues],
    );
    const totalWarnings = useMemo(
        () => Object.values(validationIssues).reduce((s, arr) => s + arr.length, 0),
        [validationIssues],
    );

    // Engine fields offer the flow's engines of the field's engine type.
    const engines = useCallback((engineType) => engineChoices(flow, catalog, engineType), [flow, catalog]);
    const startNode = nodes.find((n) => n.id === startNodeId);

    async function handleLoadDsl(file) {
        if (!file) return;
        try {
            await actions.loadDslFile(file);
        } finally {
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    }

    function openDeployDialog() {
        setDeployTargets(squadList ?? []);
        setDeployDialogVisible(true);
    }

    const buildArchOptions = [
        { label: 'Download amd64', icon: 'pi pi-download', command: () => actions.downloadBinary('amd64') },
        { label: 'Download arm64', icon: 'pi pi-download', command: () => actions.downloadBinary('arm64') },
    ];

    return (
        <>
            <DeployDialog
                visible={deployDialogVisible}
                onHide={() => setDeployDialogVisible(false)}
                targets={deployTargets}
                setTargets={setDeployTargets}
                name={deployName}
                setName={setDeployName}
                vehicles={vehicles}
                flow={flow}
                onDeploy={() => actions.deploy([...deployTargets], deployName, () => setDeployDialogVisible(false))}
            />
            <div className="flex flex-column" style={{ height: 'calc(100vh - 180px)' }}>
                {/* Hidden file input — outside toolbar div */}
                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".dsl,.txt"
                    style={{ display: 'none' }}
                    onChange={(e) => handleLoadDsl(e.target.files[0])}
                />

                {/* Toolbar — now at top with borderBottom */}
                <div
                    className="flex gap-2 align-items-center p-2"
                    style={{ borderBottom: '1px solid #2a3a4a', flexShrink: 0 }}
                >
                    <VehiclePicker group="mission-vehicle" flow={flow} setFlow={setFlow} catalog={catalog} />
                    <Button
                        icon="pi pi-undo"
                        size="small"
                        outlined
                        disabled={!canUndo}
                        onClick={undo}
                        tooltip="Undo (Ctrl+Z)"
                        tooltipOptions={{ position: 'top' }}
                    />
                    <Button
                        icon="pi pi-refresh"
                        size="small"
                        outlined
                        disabled={!canRedo}
                        onClick={redo}
                        tooltip="Redo (Ctrl+Shift+Z)"
                        tooltipOptions={{ position: 'top' }}
                    />
                    <Button
                        label="New"
                        icon="pi pi-file"
                        size="small"
                        outlined
                        disabled={nodes.length === 0 && edges.length === 0}
                        onClick={actions.newMission}
                        tooltip="Clear canvas and start a new mission"
                        tooltipOptions={{ position: 'top' }}
                    />
                    <Button
                        label="Load DSL"
                        icon="pi pi-folder-open"
                        size="small"
                        outlined
                        loading={actions.loadingDsl}
                        onClick={() => fileInputRef.current?.click()}
                    />
                    <Button
                        label="Export DSL"
                        icon="pi pi-file-export"
                        size="small"
                        outlined
                        disabled={nodes.length === 0}
                        onClick={actions.exportDsl}
                    />
                    <Button
                        label="Compile"
                        icon="pi pi-cog"
                        size="small"
                        loading={actions.compiling}
                        onClick={actions.compile}
                    />
                    <SplitButton
                        label={actions.building ? `Building ${actions.building}…` : 'Download amd64'}
                        icon="pi pi-download"
                        size="small"
                        outlined
                        disabled={!actions.missionCompiled}
                        loading={!!actions.building}
                        onClick={() => actions.downloadBinary('amd64')}
                        model={buildArchOptions}
                    />
                    <Button
                        label="Deploy"
                        icon="pi pi-send"
                        size="small"
                        disabled={!actions.missionCompiled || actions.deploying}
                        loading={actions.deploying}
                        onClick={openDeployDialog}
                        tooltip="Build and upload to vehicles"
                        tooltipOptions={{ position: 'top' }}
                    />
                </div>

                {/* Canvas — middle */}
                <div className="flex flex-1" style={{ overflow: 'hidden', ...canvasThemeVars(theme) }}>
                    <FsmPalette vehicle={flow.vehicle} onSchemaLoaded={setSchema} />
                    <ReactFlowProvider>
                        <FsmCanvas
                            active={active}
                            nodes={nodesWithWarnings}
                            edges={edges}
                            setNodes={setNodes}
                            setEdges={setEdges}
                            eventInstances={eventInstances}
                            setEventInstances={setEventInstances}
                            startNodeId={startNodeId}
                            setStartNodeId={setStartNodeId}
                            schema={schema}
                            features={features}
                            panelNode={panelNode}
                            setPanelNode={setPanelNodeId}
                            setPanelEdgeId={setPanelEdgeId}
                            pushSnapshot={pushSnapshot}
                            theme={theme}
                            engines={engines}
                        />
                    </ReactFlowProvider>
                </div>

                {/* Status bar — separate div at bottom with borderTop */}
                <div
                    className="flex align-items-center px-2 py-1"
                    style={{ borderTop: '1px solid #2a3a4a', flexShrink: 0 }}
                >
                    <span className="text-sm ml-auto" style={{ color: '#888' }}>
                        {nodes.length} actions · {eventInstances.length} events
                        {startNode ? (
                            ` · start: ${startNode.data.instance_id}`
                        ) : (
                            <span style={{ color: '#e8c87a' }}> · ⚠ no start set</span>
                        )}
                        {totalWarnings > 0 && (
                            <span style={{ color: '#e8c87a' }}>
                                {' '}
                                · ⚠ {totalWarnings} warning{totalWarnings !== 1 ? 's' : ''}
                            </span>
                        )}
                    </span>
                </div>
            </div>

            <TaskNodePanel
                visible={!!panelNode}
                onHide={() => setPanelNodeId(null)}
                node={panelNode}
                schema={panelNode ? schema.actions[panelNode.data.type_name] : null}
                namedAreas={getNamedAreas(features)}
                engines={engines}
                enums={schema.enums}
                onUpdate={updateNodeParams}
                onUpdateId={updateNodeId}
                onDelete={deleteNodeById}
            />

            <EdgePanel
                visible={!!panelEdge}
                onHide={() => setPanelEdgeId(null)}
                edge={panelEdge}
                eventInstance={panelEventInstance}
                eventSchema={panelEventInstance ? schema.events[panelEventInstance.type_name] : null}
                engines={engines}
                enums={schema.enums}
                sourceLabel={panelEdgeSourceLabel}
                targetLabel={panelEdgeTargetLabel}
                onUpdateEvent={updateEventParams}
                onDeleteEdge={deleteEdge}
            />
        </>
    );
}

export default MissionBuilderTab;
