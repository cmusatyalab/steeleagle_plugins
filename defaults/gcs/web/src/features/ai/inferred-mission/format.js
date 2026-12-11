// How the Inferred Mission page writes statuses, times and durations.

// A status name as words; 'pending' when there's none yet.
export function label(value) {
    return (value || 'pending').replaceAll('_', ' ');
}

// Seconds as mm:ss, with hundredths when needed; negative before takeoff.
export function timestamp(seconds) {
    const absolute = Math.round(Math.abs(seconds || 0) * 100) / 100;
    const minutes = String(Math.floor(absolute / 60)).padStart(2, '0');
    const remainder = absolute % 60;
    const duration = Number.isInteger(remainder)
        ? String(remainder).padStart(2, '0')
        : remainder.toFixed(2).padStart(5, '0');
    return `${seconds < 0 ? '−' : ''}${minutes}:${duration}`;
}

// A duration: seconds under a minute, else a timestamp; '—' when unknown.
export function durationLabel(seconds) {
    if (!Number.isFinite(seconds)) return '—';
    return seconds >= 60 ? timestamp(seconds) : `${seconds.toFixed(2)} s`;
}
