// The Configure dialog's state: loading a daemon's config, editing it as a
// form or as raw TOML, and applying it in two steps (review: the GCS checks
// it; apply: after the operator confirms, it replaces the config and the
// daemon restarts).
//
// The load's config_hash makes a concurrent change a conflict rather than an
// overwrite; load() again to start over. focus, a service's name, opens the
// form on that service's card. onApplied(ip, outcome) is called once the
// daemon has taken the config.
//
// The form state and its checks are configForm.js's and simForm.js's; this
// hook holds them and the steps around them, and the dialog and its tabs
// (ConfigureDialog, SimulatorTab, ConfirmStep) only show them.
import { useCallback, useEffect, useRef, useState } from 'react';
import { applyConfig, checkConfig, convertConfig, fetchConfig, fetchPackages } from './api.js';
import { daemonName } from './daemonName.js';
import { formToState, guards, hasErrors, newService, serviceKeyByName, stateToForm } from './configForm.js';
import { orphanService } from './simForm.js';
import { applyOutcome } from './restart.js';

export const TABS = { daemon: 0, simulator: 1, services: 2 };

export function useConfigEditor(daemon, focus, onApplied) {
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState(null);
    const [notice, setNotice] = useState(null);
    const [loaded, setLoaded] = useState(null); // {configHash, own, selfService, original}
    const [packages, setPackages] = useState([]);
    const [mode, setMode] = useState('form');
    const [state, setState] = useState(null);
    const [raw, setRaw] = useState('');
    const [expanded, setExpanded] = useState(() => new Set());
    const [tab, setTab] = useState(TABS.daemon);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [errorList, setErrorList] = useState(null);
    const [conflict, setConflict] = useState(false);
    const [showErrors, setShowErrors] = useState(false);
    // The confirmation step: the check's result and the guards' confirmations
    const [confirm, setConfirm] = useState(null);
    const [ticked, setTicked] = useState(() => new Set());
    // The focused service's card, to scroll to once the form shows it
    const scrollTo = useRef(null);

    const name = daemonName(daemon);

    const load = useCallback(async () => {
        setLoading(true);
        setLoadError(null);
        setNotice(null);
        setError(null);
        setErrorList(null);
        setConflict(false);
        setShowErrors(false);
        setConfirm(null);
        const [cfg, pkgs] = await Promise.all([fetchConfig(daemon.ip), fetchPackages(daemon.ip)]);
        setLoading(false);
        if (cfg.error) {
            setLoadError(cfg.error);
            return;
        }
        const list = pkgs.data ?? [];
        setPackages(list);
        const notices = [];
        if (pkgs.error)
            notices.push(`Couldn't list this daemon's packages (${pkgs.error}); plugin args show as free-form rows.`);
        const config = cfg.data;
        if (config.config_notice) notices.push(config.config_notice);
        setRaw(config.raw_toml);
        if (config.form) {
            const st = formToState(config.form, list);
            setState(st);
            setMode('form');
            const key = focus ? serviceKeyByName(st, focus) : null;
            if (key) {
                setExpanded(new Set([key]));
                setTab(TABS.services);
                scrollTo.current = key;
            } else if (focus) notices.push(`${focus} isn't in this daemon's config.`);
        } else {
            setState(null);
            setMode('raw');
            notices.push(`This config can't be shown as a form (${config.form_error}); edit it as raw TOML.`);
        }
        setLoaded({
            configHash: config.config_hash,
            own: config.own,
            selfService: config.self_service,
            original: config.form ? formToState(config.form, list) : null,
        });
        setNotice(notices.length ? notices.join(' ') : null);
    }, [daemon.ip, focus]);

    useEffect(() => {
        // load sets state only after its requests answer; the rule can't see
        // past the call
        // eslint-disable-next-line react-hooks/set-state-in-effect
        load();
    }, [load]);

    useEffect(() => {
        const key = scrollTo.current;
        if (loading || !key) return undefined;
        scrollTo.current = null;
        const raf = requestAnimationFrame(() =>
            document.getElementById(`service-${key}`)?.scrollIntoView({ block: 'start' }),
        );
        return () => cancelAnimationFrame(raf);
    }, [loading]);

    const { form, errors } = state ? stateToForm(state) : { form: null, errors: {} };
    // The errors shown: none until the operator tries to go on
    const shown = showErrors ? errors : {};
    const guard =
        state && loaded?.original
            ? guards(state, loaded.original, { own: loaded.own, selfService: loaded.selfService, host: name })
            : { confirmations: [], fieldWarnings: {} };

    const switchMode = async (next) => {
        if (!next || next === mode) return;
        setError(null);
        setBusy(true);
        if (next === 'raw') {
            if (hasErrors(errors)) {
                setShowErrors(true);
                setError('Fix the errors in the form first.');
                setBusy(false);
                return;
            }
            const { data: result, error: err } = await convertConfig({ to: 'raw', form });
            if (err) setError(err);
            else {
                setRaw(result.raw_toml);
                setMode('raw');
            }
        } else {
            const { data: result, error: err } = await convertConfig({ to: 'form', raw_toml: raw });
            if (err) setError(err);
            else {
                setState(formToState(result.form, packages));
                setMode('form');
            }
        }
        setBusy(false);
    };

    const payload = () => (mode === 'form' ? { form } : { raw_toml: raw });

    // Apply, step one: check the config and show the confirmation
    const review = async () => {
        setError(null);
        setErrorList(null);
        if (mode === 'form' && hasErrors(errors)) {
            setShowErrors(true);
            return;
        }
        setBusy(true);
        const { data: result, error: err } = await checkConfig(daemon.ip, payload());
        setBusy(false);
        if (err) {
            setError(err);
            return;
        }
        if (result.errors.length) {
            setErrorList(result.errors);
            return;
        }
        setTicked(new Set());
        setConfirm({ ...result, confirmations: mode === 'form' ? guard.confirmations : [] });
    };

    // Apply, step two: send it
    const apply = async () => {
        setBusy(true);
        const result = await applyConfig(daemon.ip, loaded.configHash, payload());
        setBusy(false);
        const outcome = applyOutcome(result, { own: loaded.own });
        if (outcome === 'applied' || outcome === 'restarting') {
            onApplied(daemon.ip, outcome);
            return;
        }
        setConfirm(null);
        if (outcome === 'conflict') setConflict(true);
        else if (outcome === 'refused') {
            setError(result.error);
            setErrorList(result.errors);
        } else setError(result.error);
    };

    // Editing the form
    const updateService = (key, svc) =>
        setState((s) => ({ ...s, services: s.services.map((x) => (x.key === key ? svc : x)) }));
    const removeService = (key) => setState((s) => ({ ...s, services: s.services.filter((x) => x.key !== key) }));
    const toggle = (key) =>
        setExpanded((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });
    const addService = (svc) => {
        setState((s) => ({ ...s, services: [...s.services, svc] }));
        setExpanded((prev) => new Set(prev).add(svc.key));
    };
    // Shows a service's card, from the Simulator tab
    const showService = (key) => {
        setExpanded((prev) => new Set(prev).add(key));
        setTab(TABS.services);
        requestAnimationFrame(() => document.getElementById(`service-${key}`)?.scrollIntoView({ block: 'nearest' }));
    };
    const setSimulator = (patch) => setState((s) => ({ ...s, simulator: { ...s.simulator, ...patch } }));
    const updateActor = (key, actor) =>
        setState((s) => ({
            ...s,
            simulator: { ...s.simulator, actors: s.simulator.actors.map((a) => (a.key === key ? actor : a)) },
        }));
    const removeOrphan = (key) =>
        setState((s) => ({
            ...s,
            simulator: { ...s.simulator, orphans: s.simulator.orphans.filter((o) => o.key !== key) },
        }));
    const adoptOrphan = (orphan) => {
        const svc = orphanService(orphan, newService(), state.simulator.package, packages);
        removeOrphan(orphan.key);
        addService(svc);
        showService(svc.key);
    };
    // The shown errors of one service, by field
    const serviceErrors = (key) => {
        const prefix = `services.${key}.`;
        return Object.fromEntries(
            Object.entries(shown)
                .filter(([k]) => k.startsWith(prefix))
                .map(([k, v]) => [k.slice(prefix.length), v]),
        );
    };

    return {
        name,
        loading,
        loadError,
        notice,
        loaded,
        packages,
        mode,
        state,
        setState,
        raw,
        setRaw,
        expanded,
        tab,
        setTab,
        busy,
        error,
        errorList,
        conflict,
        showErrors,
        confirm,
        setConfirm,
        ticked,
        setTicked,
        form,
        errors,
        shown,
        guard,
        load,
        switchMode,
        review,
        apply,
        updateService,
        removeService,
        toggle,
        addService,
        showService,
        setSimulator,
        updateActor,
        removeOrphan,
        adoptOrphan,
        serviceErrors,
    };
}
