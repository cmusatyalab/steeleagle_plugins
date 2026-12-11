// What the Mission Builder does with its graph: compile it, download a
// built binary, deploy it to vehicles, load it from DSL (a file, the DSL
// tab, or an AI draft) and export it as DSL. Each shows its outcome as a
// toast.
//
// graph is useMissionGraph's. flow and catalog are the Flow Builder's, sent
// with the mission when it has nodes (a broken flow is never sent); dslFlow
// is the flow's template when valid. uploadState and setUploadState are the
// app's mission upload (shown by MissionUploadProgress). onCanvasReplaced is
// called when a load or New replaces the canvas, and onShowMission when the
// Mission Builder tab should be shown.
import { useState } from 'react';
import { useToast } from '../../../shared/toast.jsx';
import {
    applyUploadEvent,
    finishUpload,
    initialUploadState,
    isUploadFinished,
} from '../../../shared/missionUpload/missionUpload.js';
import { toTemplate, validateFlow } from '../../../shared/flows/flowModel.js';
import { buildMission, compileMission, deployMission, parseDsl, renderDsl } from '../api.js';
import { missionRequestBody } from './missionGraph.js';

// Saves data as a file named name.
function download(data, name) {
    const url = URL.createObjectURL(data);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
}

export function useMissionActions({
    graph,
    flow,
    catalog,
    dslFlow,
    uploadState,
    setUploadState,
    onCanvasReplaced,
    onShowMission,
}) {
    const show = useToast();
    const { nodes, edges, eventInstances, startNodeId, features, highlightErrorNodes } = graph;
    // Compiled for this flow: a new flow, or a new canvas, needs compiling again
    const [compiledFor, setCompiledFor] = useState(null);
    const missionCompiled = compiledFor !== null && compiledFor === flow;
    const [compiling, setCompiling] = useState(false);
    const [building, setBuilding] = useState(null); // arch currently downloading, or null
    const [loadingDsl, setLoadingDsl] = useState(false);
    const [applyingDsl, setApplyingDsl] = useState(false);
    const deploying = uploadState != null && !isUploadFinished(uploadState);
    // Compile and Build use the vehicle's driver config, when one is picked.
    const vehiclePart = flow.vehicle ? { vehicle: flow.vehicle } : {};

    // The flow to ship with Validate, Download and Deploy: {flow: template} when the
    // flow has nodes and is valid, {} when it has none, and null (after a
    // toast) when it's broken -- a broken flow is never sent.
    function flowRequestPart() {
        if (flow.nodes.length === 0) return {};
        if (!catalog || (catalog.daemons.length === 0 && catalog.error)) {
            show({
                severity: 'warn',
                summary: 'Flow catalog unavailable',
                detail: `The flow catalog isn't loaded (${catalog?.error ?? 'not fetched yet'}); open the Flow Builder tab to retry`,
            });
            return null;
        }
        try {
            if (validateFlow(flow, catalog).errors.length > 0) throw new Error('invalid flow');
            return { flow: toTemplate(flow, catalog) };
        } catch {
            show({
                severity: 'warn',
                summary: 'Flow has errors',
                detail: 'Fix the flow on the Flow Builder tab first',
            });
            return null;
        }
    }

    function buildMissionRequestBody() {
        return missionRequestBody(nodes, edges, eventInstances, startNodeId);
    }

    async function compile() {
        if (!startNodeId) {
            show({
                severity: 'warn',
                summary: 'No start state',
                detail: 'Right-click a node and set it as the start state.',
            });
            return;
        }
        const flowPart = flowRequestPart();
        if (!flowPart) return;
        setCompiling(true);
        try {
            const body = { ...buildMissionRequestBody(), ...flowPart, ...vehiclePart, geojson: features };
            const { data: result, error } = await compileMission(body);
            if (error) {
                show({ severity: 'error', summary: 'Compile failed', detail: error });
                return;
            }
            if (result.errors) {
                show({ severity: 'error', summary: 'Compile error', detail: result.errors[0]?.message });
                highlightErrorNodes(result.errors);
            } else {
                setCompiledFor(flow);
                graph.clearErrorNodes();
                show({ severity: 'success', summary: 'Compiled', detail: 'Mission is valid — ready to build.' });
            }
        } catch (e) {
            show({ severity: 'error', summary: 'Compile failed', detail: e.message });
        } finally {
            setCompiling(false);
        }
    }

    async function downloadBinary(arch) {
        if (!missionCompiled) return;
        const flowPart = flowRequestPart();
        if (!flowPart) return;
        setBuilding(arch);
        try {
            const body = { ...buildMissionRequestBody(), ...flowPart, ...vehiclePart, arch, geojson: features };
            const { data: blob, error } = await buildMission(body);
            if (error) {
                show({ severity: 'error', summary: 'Build failed', detail: error });
                return;
            }
            download(blob, `mission-${arch}`);
        } catch (e) {
            show({ severity: 'error', summary: 'Build failed', detail: e.message });
        } finally {
            setBuilding(null);
        }
    }

    // Builds the mission and uploads it to targets as name. onAccepted is
    // called once the flow is fit to send (the Deploy dialog closes then).
    async function deploy(targets, name, onAccepted) {
        const flowPart = flowRequestPart();
        if (!flowPart) return;
        onAccepted();
        if (deploying) {
            show({
                severity: 'warn',
                summary: 'Upload already in progress',
                detail: 'Wait for the current mission upload to finish before starting another.',
            });
            return;
        }
        setUploadState(initialUploadState(targets));
        const body = { ...buildMissionRequestBody(), ...flowPart, geojson: features, vehicles: targets, name };
        try {
            await deployMission(body, (ev) => {
                setUploadState((s) => applyUploadEvent(s, ev));
                if (ev.type === 'error' && ev.errors?.length) highlightErrorNodes(ev.errors);
            });
            setUploadState((s) => finishUpload(s));
        } catch (e) {
            setUploadState((s) => applyUploadEvent(s, { type: 'error', detail: e.message }));
        }
    }

    function newMission() {
        if (!graph.newMission()) return;
        setCompiledFor(null);
        onCanvasReplaced();
    }

    function loadFromParsed(parsed) {
        graph.loadFromParsed(parsed);
        setCompiledFor(null);
        // Canvas now reflects this parse; drop any stale frozen DSL-tab edit
        // so the tab goes back to mirroring liveDsl.
        onCanvasReplaced();
    }

    function showParseWarnings(parsed) {
        (parsed.warnings ?? []).forEach((w) =>
            show({ severity: 'warn', summary: 'DSL warning', detail: w, life: 8000 }),
        );
    }

    function showImportResult(parsed, summary, detail) {
        showParseWarnings(parsed);
        const issues = parsed.binding_errors ?? [];
        if (issues.length) {
            highlightErrorNodes(issues);
            show({
                severity: 'warn',
                summary: 'Draft needs input',
                detail: issues.map((issue) => issue.message).join(' '),
                life: 10000,
            });
        } else {
            show({ severity: 'success', summary, detail });
        }
    }

    // What the DSL's vehicle, engines and areas refer to: sent when parsing
    // DSL, and to the AI features when they draft a mission.
    function getAIPlanningContext() {
        const context = { ...vehiclePart, geojson: features };
        if (dslFlow) context.flow = dslFlow;
        else if (flow.nodes.length) {
            context.flow_issue =
                catalog && (!catalog.error || catalog.daemons.length)
                    ? 'Open Flow Builder and fix the errors in the current flow.'
                    : 'Open Flow Builder and reload the flow catalog.';
        }
        return context;
    }

    async function parseDslText(text) {
        const { data, error } = await parseDsl(text, getAIPlanningContext());
        if (error) throw new Error(error);
        return data;
    }

    // Loads an AI reply's DSL draft (Chat, Inferred Mission); rejects, after
    // a toast, when it can't.
    async function applyAIArtifact(target, artifact) {
        try {
            if (target !== 'fsm-builder' || !artifact?.payload?.normalized_dsl) {
                throw new Error('This reply has no DSL draft to apply.');
            }
            const parsed = await parseDslText(artifact.payload.normalized_dsl);
            if (!parsed.start_id || !parsed.nodes?.length) throw new Error('The draft has no valid starting action.');
            loadFromParsed(parsed);
            onShowMission();
            showImportResult(parsed, 'Applied to Mission Builder', `Loaded ${parsed.nodes.length} actions for review.`);
        } catch (error) {
            show({ severity: 'error', summary: 'Could not apply draft', detail: error.message });
            throw error;
        }
    }

    async function loadDslFile(file) {
        if (!file) return;
        setLoadingDsl(true);
        try {
            const text = await file.text();
            const parsed = await parseDslText(text);
            loadFromParsed(parsed);
            showImportResult(parsed, 'DSL loaded', `${parsed.nodes.length} actions, ${parsed.events.length} events`);
        } catch (e) {
            show({ severity: 'error', summary: 'DSL parse error', detail: e.message });
        } finally {
            setLoadingDsl(false);
        }
    }

    // The DSL tab's edited text, applied to the canvas
    async function applyDsl(text) {
        setApplyingDsl(true);
        try {
            const parsed = await parseDslText(text);
            loadFromParsed(parsed);
            onShowMission();
            showImportResult(parsed, 'DSL applied', `${parsed.nodes.length} actions, ${parsed.events.length} events`);
        } catch (e) {
            show({ severity: 'error', summary: 'DSL parse error', detail: e.message });
        } finally {
            setApplyingDsl(false);
        }
    }

    async function exportDsl() {
        const { data: dsl, error } = await renderDsl({ ...buildMissionRequestBody(), flow: dslFlow });
        if (error) {
            show({ severity: 'error', summary: 'Export failed', detail: error });
            return;
        }
        download(new Blob([dsl], { type: 'text/plain' }), 'mission.dsl');
    }

    return {
        missionCompiled,
        compiling,
        building,
        loadingDsl,
        applyingDsl,
        deploying,
        compile,
        downloadBinary,
        deploy,
        newMission,
        loadDslFile,
        applyDsl,
        exportDsl,
        applyAIArtifact,
        getAIPlanningContext,
    };
}
