// A daemon's name for people: its hostname, else its IP.
export function daemonName(daemon) {
    return daemon.hostname || daemon.ip;
}

// What a daemon's state means, for people.
export function stateText(daemon) {
    if (daemon.state === 'services_failed') return `Services failed to start: ${daemon.error}`;
    if (daemon.state === 'unreachable') return `Unavailable: ${daemon.error}`;
    return 'Available';
}
