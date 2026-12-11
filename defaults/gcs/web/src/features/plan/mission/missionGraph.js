// missionRequestBody converts canvas state into the graph every
// /api/compile, /api/build, /api/deploy and /api/render_dsl request takes:
// React Flow node ids are swapped for the instance_ids the backend and
// compiler key everything by.
export function missionRequestBody(nodes, edges, eventInstances, startNodeId) {
    const instanceId = (id) => nodes.find((n) => n.id === id)?.data.instance_id;
    return {
        nodes: nodes.map((n) => ({
            instance_id: n.data.instance_id,
            type_name: n.data.type_name,
            params: n.data.params,
        })),
        events: eventInstances,
        edges: edges.map((e) => ({
            source: instanceId(e.source),
            event_id: e.data?.eventId ?? 'done',
            target: instanceId(e.target),
        })),
        start_id: instanceId(startNodeId),
    };
}
