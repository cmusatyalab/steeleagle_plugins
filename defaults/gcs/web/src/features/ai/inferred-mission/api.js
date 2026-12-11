// Inferred Mission's calls to the GCS. The JSON calls resolve to
// { data, error, aborted } (see shared/api.js).
//
// Two kinds stay off shared/api: the video upload, an XMLHttpRequest because
// fetch can't report upload progress, and the run events, an EventSource the
// page opens on runEventsUrl. Media, frames and downloads are plain URLs.
import { request } from '../../../shared/api.js';
import { getApiUrl } from '../../../urls.js';

const API = '/api/inferred-mission';

// A call's { data, error, aborted }, with no data when it failed.
const result = ({ data, error, aborted }) => ({ data: error || aborted ? null : data, error, aborted: !!aborted });
// The data of a call's result, or a throw with the reason it failed, for
// actions run through useInferredMission's task().
export function must({ data, error }) {
    if (error) throw new Error(error);
    return data;
}

const get = async (path, query, signal) => result(await request('GET', path, { query, signal }));

// The models, prompt version, settings defaults, and whether runs can start
// (configured) and take videos (media_available).
export const fetchStatus = signal => get(`${API}/status`, undefined, signal);

// Every saved run, archived ones included, newest first.
export const listRuns = signal => get(`${API}/sessions`, { include_archived: true }, signal);

// A run with its section summaries.
export const fetchRun = (id, signal) => get(`${API}/sessions/${id}`, undefined, signal);

// One section of a run, in full.
export const fetchSection = (id, index, signal) => get(`${API}/sessions/${id}/sections/${index}`, undefined, signal);

// The detectors a live run on this vehicle's camera can use.
export const listDetectors = (vehicle, signal) => get(`${API}/detectors`, { vehicle }, signal);

// Every stream the GCS receives (see features/video); the caller keeps the
// live video ones.
export { fetchStreams as listStreams } from '../../video/api.js';

// Starts a run; data is the new run.
export async function startRun(body) {
    return result(await request('POST', `${API}/sessions`, { body }));
}

// Pauses, resumes or stops a run (action is 'pause', 'resume' or 'stop');
// data is the run after the change.
export async function changeRun(id, action) {
    return result(await request('POST', `${API}/sessions/${id}/${action}`));
}

// Renames or archives a run ({display_name} or {archived}); data is the
// run's metadata, without sections.
export async function updateRun(id, changes) {
    return result(await request('PATCH', `${API}/sessions/${id}`, { body: changes }));
}

export const runEventsUrl = id => getApiUrl(`${API}/sessions/${id}/events`);
export const sectionUrl = (id, index) => getApiUrl(`${API}/sessions/${id}/sections/${index}`);
export const videoMediaUrl = videoId => getApiUrl(`${API}/videos/${videoId}/media`);

// Uploads an MP4, calling onProgress with the percent sent. Resolves to the
// stored video ({id, name, duration, …}); rejects with an Error saying why.
export function uploadVideo(file, onProgress) {
    return new Promise((resolve, reject) => {
        const form = new FormData();
        form.append('file', file);
        const xhr = new XMLHttpRequest();
        xhr.open('POST', getApiUrl(`${API}/videos`));
        xhr.upload.onprogress = event => {
            if (event.lengthComputable) onProgress(Math.round(100 * event.loaded / event.total));
        };
        xhr.onerror = () => reject(new Error('The video upload was interrupted.'));
        xhr.onload = () => {
            try {
                const body = JSON.parse(xhr.responseText);
                if (xhr.status >= 200 && xhr.status < 300) resolve(body);
                else reject(new Error(body.detail || 'The video could not be uploaded.'));
            } catch {
                reject(new Error(`The upload returned an unexpected response (${xhr.status}).`));
            }
        };
        xhr.send(form);
    });
}
