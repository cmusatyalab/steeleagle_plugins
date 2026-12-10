// The Control page's calls to the GCS: commands, velocities and gimbal moves
// for a squad, and starting its missions. The routes are internal/control's
// (see its Controller.Routes).
//
// Every function resolves, never rejects, to { data, error }: data is the
// control response, { results: [{vehicle, command, success, details}] }, one
// result per call to a vehicle, failed or not; error is one line for the
// operator when the request itself failed. resultMessage (results.js) turns
// either into a toast.
import { post } from '../../shared/api.js';

async function send(path, body) {
    const { data, error } = await post(path, body);
    return { data: error ? null : data, error };
}

// Sends one command, e.g. { land: true } or { takeoff: 3 }, to the vehicles.
export const sendCommand = (command, vehicles) => send('/api/command', { ...command, vehicles });

// Sets the vehicles' velocity targets: { xvel, yvel, zvel, angularvel }.
export const sendJoystick = (velocity, vehicles) => send('/api/joystick', { ...velocity, vehicles });

// Moves the vehicles' gimbals by offsets: { pitch, yaw, roll } [degrees].
export const sendGimbal = (offsets, vehicles) => send('/api/gimbal', { ...offsets, vehicles });

// Starts the vehicles' uploaded missions.
export const startMission = (vehicles) => send('/api/start', { vehicles });
