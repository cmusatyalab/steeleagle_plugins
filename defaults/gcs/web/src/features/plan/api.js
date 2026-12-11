// The Plan page's calls to the GCS, each resolving to { data, error } (see
// shared/api.js); those that take an AbortSignal add `aborted`.
//
// Mission Builder: the action/event schema, compiling, building a binary,
// rendering and parsing the DSL, and deploying to vehicles. Flow Builder:
// the default flow and pushing a flow to its vehicle. The flow catalog and
// TOML import are flowCatalog.js's and flowModel.js's, since other pages use
// them too.
import { get, post, postBlob, request } from '../../shared/api.js';
import { streamUpload } from '../../shared/missionUpload/missionUpload.js';

// A call's { data, error }, with no data when it failed.
const result = ({ data, error }) => ({ data: error ? null : data, error });

// The actions, events and enums missions can use: the vehicle's, if one is
// given, else the defaults.
export async function fetchSchema(vehicle, signal) {
    const answer = await request('GET', '/api/schema', { query: vehicle ? { vehicle } : undefined, signal });
    return { ...result(answer), aborted: !!answer.aborted };
}

// Checks a mission; data.errors lists what's wrong with it, by node.
export async function compileMission(body) {
    return result(await post('/api/compile', body));
}

// Builds the mission binary for body.arch; data is a Blob.
export async function buildMission(body) {
    return result(await postBlob('/api/build', body));
}

// The DSL of a mission graph, rendered from the AST it compiles to, so the
// DSL tab and Export DSL match what gets built.
export async function renderDsl(body, signal) {
    const { data, error, aborted } = await request('POST', '/api/render_dsl', { body, signal });
    return { data: error || aborted ? null : data.dsl, error, aborted: !!aborted };
}

// A mission graph from DSL text: {nodes, edges, events, start_id, warnings,
// binding_errors}. planningContext names the vehicle, flow and map
// features the DSL's engines and areas refer to.
export async function parseDsl(dsl, planningContext) {
    return result(await post('/api/parse_dsl', { dsl, planning_context: planningContext }));
}

// Builds the mission and uploads it to body.vehicles, calling onEvent with
// each event of the NDJSON progress stream (see missionUpload.js). Throws
// the server's reason if the deploy is refused.
export function deployMission(body, onEvent) {
    return streamUpload(
        '/api/deploy',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        },
        onEvent,
    );
}

// The GCS's default flow: {configured, name, vehicle, toml, version}.
export async function fetchDefaultFlow() {
    return result(await get('/api/flows/default'));
}

// Sets template.vehicle's flow to the template.
export async function pushFlowTemplate(template) {
    return result(await post('/api/flows/push', { flow: template }));
}
