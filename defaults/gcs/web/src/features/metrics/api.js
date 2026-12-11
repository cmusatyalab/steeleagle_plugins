// The Metrics page's call to the GCS, resolving to { data, error, aborted }
// (see shared/api.js).
import { request } from '../../shared/api.js';

// A vehicle's running flow with its numbers over window ('1m', '5m', '15m'
// or '1h'): a view whose state says whether the numbers came.
export async function fetchFlowMetrics(vehicle, window, signal) {
    const { data, error, aborted } = await request('GET', '/api/metrics/flow', { query: { vehicle, window }, signal });
    return { data: error || aborted ? null : data, error, aborted: !!aborted };
}
