// A daemon's name for people: its hostname, else its IP.
export function daemonName(daemon) {
    return daemon.hostname || daemon.ip;
}
