// The vehicles the GCS knows of (GET /api/remote/vehicles, see
// fleet.VehicleJSON), polled every 500 ms for every page. It toasts each
// vehicle's alerts as they appear or get worse, and a failed poll once per
// distinct reason until a poll succeeds again.
import { useEffect, useRef, useState } from 'react';
import { get } from '../shared/api.js';
import { useToast } from '../shared/toast.jsx';
import { alertEvents } from '../shared/vehicles/vehicleState.js';
import { hasTelemetry } from '../shared/map/mapUtils.js';
import { displayName } from '../shared/vehicles/vehicleNames.js';

const POLL_MS = 500;
// How long a yellow alert toast stays; red ones stay until dismissed.
const ALERT_TOAST_MS = 6000;

export function useVehicles() {
    const show = useToast();
    const [vehicles, setVehicles] = useState([]);
    // The last answer, to skip re-rendering every page when nothing changed
    const lastJson = useRef('');
    // Each vehicle's alerts when its telemetry was last fresh
    const alerts = useRef(new Map());

    useEffect(() => {
        let lastError = null;
        const poll = async () => {
            const answer = await get('/api/remote/vehicles');
            const error =
                answer.error ?? (Array.isArray(answer.data) ? null : 'The GCS did not answer with a list of vehicles.');
            if (error) {
                if (error !== lastError) {
                    lastError = error;
                    show({ severity: 'error', summary: 'Failed to Load Vehicles', detail: error });
                }
                return;
            }
            lastError = null;
            const list = answer.data;
            for (const v of list) {
                if (!hasTelemetry(v)) continue;
                for (const e of alertEvents(alerts.current.get(v.name), v.alerts)) {
                    show({
                        severity: e.severity,
                        summary: `${displayName(v.name)}: ${e.text}`,
                        sticky: e.severity === 'error',
                        life: ALERT_TOAST_MS,
                    });
                }
                alerts.current.set(v.name, v.alerts ?? {});
            }
            const json = JSON.stringify(list);
            if (json !== lastJson.current) {
                lastJson.current = json;
                setVehicles(list);
            }
        };
        poll();
        const id = setInterval(poll, POLL_MS);
        return () => clearInterval(id);
    }, [show]);

    return vehicles;
}
