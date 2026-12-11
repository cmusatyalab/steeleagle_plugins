// The Plan page: building a mission and the flow it runs with, and the AI
// features that draft missions.
//
//   Mission Builder  the mission graph (useMissionGraph), and compiling,
//                    building, deploying and DSL import/export
//                    (useMissionActions); MissionBuilderTab
//   Flow Builder     the vehicle's dataflow; flow/FlowBuilder.jsx
//   Map              the areas missions refer to; map/MapDraw.jsx
//   DSL              the mission as text (useDslPreview); DslTab
//   Chat, Inferred Mission  hosted here; they apply drafts through
//                    applyAIArtifact
//
// The flow, the flow catalog and the action schema are shared by the tabs,
// so they live here. The page stays mounted when hidden (PageHost's lazy
// policy); `visible` says whether it is shown.
import { useEffect, useMemo, useRef, useState } from 'react';
import { TabView, TabPanel } from 'primereact/tabview';
import ChatPage from '../ai/chat/ChatPage.jsx';
import InferredMissionPage from '../ai/inferred-mission/InferredMissionPage.jsx';
import MapDraw from './map/MapDraw.jsx';
import FlowBuilder from './flow/FlowBuilder.jsx';
import MissionBuilderTab from './mission/MissionBuilderTab.jsx';
import DslTab from './DslTab.jsx';
import { useMissionGraph } from './mission/useMissionGraph.js';
import { useMissionActions } from './mission/useMissionActions.js';
import { useDslPreview } from './useDslPreview.js';
import { useToast } from '../../shared/toast.jsx';
import {
    OLD_VERSION_MESSAGE,
    emptyFlow,
    parseFlowJson,
    serializeFlow,
    templateIfValid,
} from '../../shared/flows/flowModel.js';

const FLOW_DRAFT_KEY = 'steeleagle-flow-draft';

// The Flow Builder draft survives tab switches and reloads; it's a
// convenience, not storage -- the exported file is the saved flow. Returns
// {flow, notice}: notice is set when the draft was saved by an older Flow
// Builder, so the page can say why the builder started empty.
function loadFlowDraft() {
    try {
        const raw = localStorage.getItem(FLOW_DRAFT_KEY);
        return { flow: raw ? parseFlowJson(raw) : emptyFlow(), notice: null };
    } catch (e) {
        return { flow: emptyFlow(), notice: e.message === OLD_VERSION_MESSAGE ? OLD_VERSION_MESSAGE : null };
    }
}

function saveFlowDraft(flow) {
    try {
        localStorage.setItem(FLOW_DRAFT_KEY, serializeFlow(flow));
    } catch {
        // storage full or blocked; the flow still lives in page state
    }
}

// The tabs, in order; a tab's index is its place here.
const TABS = ['mission', 'flow', 'map', 'dsl', 'chat', 'inferred'];

function PlanPage({ theme, vehicles = [], squadList, uploadState, setUploadState, visible = true }) {
    const show = useToast();
    const [activeIndex, setActiveIndex] = useState(0);
    const shown = (tab) => visible && activeIndex === TABS.indexOf(tab);
    const [flowDraft] = useState(loadFlowDraft);
    const [flow, setFlow] = useState(flowDraft.flow);
    const [catalog, setCatalog] = useState(null);
    const [schema, setSchema] = useState({ actions: {}, events: {}, enums: {} });
    const graph = useMissionGraph(schema);
    // Sent with the DSL routes so the DSL names engines as the built mission
    // does (local.yolo, remote.yolo); null leaves the canvas's names.
    const dslFlow = useMemo(() => templateIfValid(flow, catalog), [flow, catalog]);
    const dsl = useDslPreview(graph, dslFlow);
    const actions = useMissionActions({
        graph,
        flow,
        catalog,
        dslFlow,
        uploadState,
        setUploadState,
        onCanvasReplaced: dsl.discard,
        onShowMission: () => setActiveIndex(TABS.indexOf('mission')),
    });

    useEffect(() => saveFlowDraft(flow), [flow]);

    // An old-format draft is dropped at load; say so once after mount.
    const noticeShown = useRef(false);
    useEffect(() => {
        if (flowDraft.notice && !noticeShown.current) {
            noticeShown.current = true;
            show({ severity: 'warn', summary: 'Flow draft not loaded', detail: flowDraft.notice });
        }
    }, [flowDraft, show]);

    return (
        <TabView renderActiveOnly={false} activeIndex={activeIndex} onTabChange={(e) => setActiveIndex(e.index)}>
            <TabPanel header="Mission Builder" leftIcon="pi pi-share-alt mr-2" headerClassName="mr-2">
                <MissionBuilderTab
                    graph={graph}
                    actions={actions}
                    schema={schema}
                    setSchema={setSchema}
                    flow={flow}
                    setFlow={setFlow}
                    catalog={catalog}
                    vehicles={vehicles}
                    squadList={squadList}
                    theme={theme}
                    active={shown('mission')}
                />
            </TabPanel>
            <TabPanel header="Flow Builder" leftIcon="pi pi-sitemap mr-2" headerClassName="mr-2">
                <FlowBuilder
                    theme={theme}
                    active={shown('flow')}
                    flow={flow}
                    setFlow={setFlow}
                    catalog={catalog}
                    setCatalog={setCatalog}
                />
            </TabPanel>
            <TabPanel header="Map" leftIcon="pi pi-map mr-2" headerClassName="mr-2">
                <div style={{ height: 'calc(100vh - 180px)' }}>
                    <MapDraw features={graph.features} setFeatures={graph.setFeatures} />
                </div>
            </TabPanel>
            <TabPanel header="DSL" leftIcon="pi pi-code mr-2" headerClassName="mr-2">
                <DslTab
                    dsl={dsl}
                    hasNodes={graph.nodes.length > 0}
                    onExport={actions.exportDsl}
                    onApply={actions.applyDsl}
                    applying={actions.applyingDsl}
                />
            </TabPanel>
            <TabPanel header="Chat" leftIcon="pi pi-comments mr-2" headerClassName="mr-2">
                <ChatPage
                    active={shown('chat')}
                    onApplyArtifact={actions.applyAIArtifact}
                    getPlanningContext={actions.getAIPlanningContext}
                />
            </TabPanel>
            <TabPanel header="Inferred Mission" leftIcon="pi pi-video mr-2" headerClassName="mr-2">
                <InferredMissionPage
                    activeTab={shown('inferred')}
                    onApplyArtifact={actions.applyAIArtifact}
                    getPlanningContext={actions.getAIPlanningContext}
                />
            </TabPanel>
        </TabView>
    );
}

export default PlanPage;
