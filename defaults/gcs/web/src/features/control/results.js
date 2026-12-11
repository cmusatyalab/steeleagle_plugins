// Turns a control call's outcome (see api.js) into one toast message.
//
// A command goes to every vehicle in the squad and can succeed on some and
// fail on others, so the message says which: success only when every
// vehicle succeeded; otherwise an error listing each failed vehicle with its
// reason and, if any succeeded, those too.
import { displayName } from '../../shared/vehicles/vehicleNames.js';

export function resultMessage(label, { data, error }) {
    if (error) return { severity: 'error', summary: `${label} failed`, detail: error };
    const results = data?.results ?? [];
    if (results.length === 0) return { severity: 'success', summary: label, detail: 'No vehicles answered' };

    // Vehicles in the order they answered, each with its results
    const byVehicle = new Map();
    for (const r of results) {
        if (!byVehicle.has(r.vehicle)) byVehicle.set(r.vehicle, []);
        byVehicle.get(r.vehicle).push(r);
    }
    const failures = [];
    const succeeded = [];
    for (const [vehicle, calls] of byVehicle) {
        const name = displayName(vehicle);
        const bad = calls.filter((c) => !c.success);
        if (bad.length === 0) {
            succeeded.push(name);
            continue;
        }
        // Name the call only when the vehicle got several
        for (const c of bad) {
            failures.push(`${calls.length > 1 ? `${name} (${c.command})` : name}: ${c.details || 'failed'}`);
        }
    }
    if (failures.length === 0)
        return { severity: 'success', summary: label, detail: `Sent to ${succeeded.join(', ')}` };
    const failedCount = byVehicle.size - succeeded.length;
    if (succeeded.length === 0) {
        return { severity: 'error', summary: `${label} failed`, detail: `Failed: ${failures.join('; ')}` };
    }
    return {
        severity: 'error',
        summary: `${label} failed on ${failedCount} of ${byVehicle.size}`,
        detail: `Failed: ${failures.join('; ')}. Succeeded: ${succeeded.join(', ')}`,
    };
}
