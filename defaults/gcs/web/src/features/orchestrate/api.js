// The Orchestrate page's calls to the GCS: every daemon the GCS's own daemon
// knows of, with its services; stopping, starting or restarting a service,
// or restarting a whole daemon; a daemon's config and packages. The routes
// are internal/daemons' (see its Handler.Routes).
//
// Every function resolves, never rejects, to { data, error } (error is one
// line for the operator, or null), with a few more fields where a route
// has more outcomes than success or failure.
import { get, post, put } from '../../shared/api.js';

// The daemons, each with its services.
export async function fetchDaemons() {
    const { data, error } = await get('/api/daemons');
    return { data: error ? null : (data?.daemons ?? []), error };
}

// Restarts a service by its full name, or starts it if it was stopped.
export async function restartService(name) {
    const { error } = await post('/api/daemons/restart_service', { name });
    return { error };
}

// Stops a service by its full name. It stays stopped, even across its
// daemon's restarts, until restartService starts it.
export async function stopService(name) {
    const { error } = await post('/api/daemons/stop_service', { name });
    return { error };
}

// Restarts the daemon at ip. networkError is whether no answer came at all,
// as when the GCS restarts along with its own daemon.
export async function restartDaemon(ip) {
    const { status, error } = await post('/api/daemons/restart', { ip });
    return { error, networkError: status === 0 };
}

// The daemon's config: {raw_toml, config_hash, form, form_error, own,
// self_service}.
export async function fetchConfig(ip) {
    const { data, error } = await get('/api/daemons/config', { ip });
    return { data: error ? null : data, error };
}

// Converts a config between the dialog's views: {raw_toml} or {form}.
export async function convertConfig(body) {
    const { data, error } = await post('/api/daemons/config/convert', body);
    return { data: error ? null : data, error };
}

// Checks a candidate config ({form} or {raw_toml}) against the daemon:
// {errors, warnings, blocking}.
export async function checkConfig(ip, payload) {
    const { data, error } = await post('/api/daemons/config/check', { ip, ...payload });
    return { data: error ? null : data, error };
}

// Applies a config. conflict is whether the daemon's config changed since
// configHash was read; errors is the list a refused config came back with;
// networkError is whether no answer came at all (as when the GCS restarts
// with its own daemon).
export async function applyConfig(ip, configHash, payload) {
    const { status, data, error } = await put('/api/daemons/config', { ip, config_hash: configHash, ...payload });
    return {
        error,
        conflict: status === 409 && data?.conflict === true,
        errors: status === 422 && Array.isArray(data?.errors) ? data.errors : null,
        networkError: status === 0,
    };
}

// The daemon's installed packages, each with its plugins and their declared
// args.
export async function fetchPackages(ip) {
    const { data, error } = await get('/api/daemons/packages', { ip });
    return { data: error ? null : (data?.packages ?? []), error };
}

// Installs a package by URI; it takes effect when the daemon next restarts.
export async function installPackage(ip, uri) {
    const { error } = await post('/api/daemons/packages/install', { ip, uri });
    return { error };
}

// Removes a package by URI; it takes effect when the daemon next restarts.
export async function removePackage(ip, uri) {
    const { error } = await post('/api/daemons/packages/remove', { ip, uri });
    return { error };
}
