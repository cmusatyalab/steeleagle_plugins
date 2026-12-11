// The DSL tab's text: the mission graph's DSL, rendered by the GCS (from the
// same AST it compiles, so the tab never drifts from what's built) 300 ms
// after the canvas settles, unless the operator has edited it. An edit stays
// until it is applied or discarded, or the canvas is replaced.
import { useEffect, useState } from 'react';
import { renderDsl } from './api.js';
import { missionRequestBody } from './mission/missionGraph.js';

// graph is useMissionGraph's; dslFlow, the flow's template when valid, makes
// the DSL name engines as the built mission does (local.yolo, remote.yolo).
export function useDslPreview(graph, dslFlow) {
    const { nodes, edges, eventInstances, startNodeId } = graph;
    const [renderedDsl, setRenderedDsl] = useState('');
    const [dslEdited, setDslEdited] = useState(false);
    const [dslText, setDslText] = useState('');

    useEffect(() => {
        if (nodes.length === 0) return undefined;
        const controller = new AbortController();
        const timer = setTimeout(() => {
            renderDsl(
                { ...missionRequestBody(nodes, edges, eventInstances, startNodeId), flow: dslFlow },
                controller.signal,
            ).then(({ data, error, aborted }) => {
                if (!aborted) setRenderedDsl(error ? `# DSL preview unavailable: ${error}` : data);
            });
        }, 300);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [nodes, edges, eventInstances, startNodeId, dslFlow]);

    const liveDsl = nodes.length > 0 ? renderedDsl : '# Add nodes to see DSL preview';
    return {
        displayDsl: dslEdited ? dslText : liveDsl,
        dslEdited,
        dslText,
        edit: (text) => {
            setDslEdited(true);
            setDslText(text);
        },
        discard: () => {
            setDslEdited(false);
            setDslText('');
        },
    };
}
