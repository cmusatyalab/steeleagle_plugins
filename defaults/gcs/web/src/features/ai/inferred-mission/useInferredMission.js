// The Inferred Mission page's runs: the saved list, which run is shown and
// its live updates, which section is selected, and the actions on a run.
//
// busy and error are shared with the new-run form: task() runs one action
// at a time and puts what went wrong in error.
import { useEffect, useMemo, useState } from 'react';
import * as api from './api.js';
import { ACTIVE, latestSection, latestSnapshot, orderedSections, summarizeRun } from './runReport.js';

export function useInferredMission({ activeTab }) {
    const [config, setConfig] = useState(null);
    const [runs, setRuns] = useState([]);
    const [showArchived, setShowArchived] = useState(false);
    // Whether the new-run panel is open; null follows the default (open
    // when there are no runs to show).
    const [newRunOpen, setNewRunOpen] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [sessionId, setSessionId] = useState('');
    const [snapshot, setSnapshot] = useState(null);
    // The section the operator picked; null follows the latest one.
    const [selectedIndex, setSelectedIndex] = useState(null);
    const [detail, setDetail] = useState(null);
    const [now, setNow] = useState(() => Date.now() / 1000);
    const session = snapshot?.id === sessionId ? snapshot : null;
    const visibleRuns = runs.filter((run) => Boolean(run.archived_at) === showArchived);
    const showNewRun = !showArchived && (newRunOpen ?? visibleRuns.length === 0);
    const active = Boolean(session && ACTIVE.has(session.status));
    const sections = useMemo(() => orderedSections(session), [session]);
    const queuedCount = sections.filter((row) => row.status === 'queued').length;
    const { runElapsed, averageVision, averageDSL } = summarizeRun(session, now);
    const index = selectedIndex ?? latestSection(sections, session);
    const summary = sections.find((row) => row.index === index);
    const detailStatus = summary?.status;

    useEffect(() => {
        const controller = new AbortController();
        Promise.all([api.fetchStatus(controller.signal), api.listRuns(controller.signal)]).then(([settings, saved]) => {
            if (controller.signal.aborted) return;
            const failure = settings.error || saved.error;
            if (failure) {
                setError(failure);
                return;
            }
            setConfig(settings.data);
            setRuns(saved.data);
            setSessionId(saved.data.find((run) => !run.archived_at)?.id || '');
        });
        return () => controller.abort();
    }, []);

    // The settings can change while the tab is hidden; read them again on
    // showing it.
    useEffect(() => {
        if (!activeTab) return undefined;
        const controller = new AbortController();
        api.fetchStatus(controller.signal).then(({ data, error }) => {
            if (controller.signal.aborted) return;
            if (error) setError(error);
            else setConfig(data);
        });
        return () => controller.abort();
    }, [activeTab]);

    useEffect(() => {
        if (!sessionId) return undefined;
        const controller = new AbortController();
        api.fetchRun(sessionId, controller.signal).then(({ data: next, error }) => {
            if (controller.signal.aborted) return;
            if (error) setError(error);
            else setSnapshot((previous) => latestSnapshot(previous, next));
        });
        return () => controller.abort();
    }, [sessionId]);

    useEffect(() => {
        if (!sessionId || !active) return undefined;
        const events = new EventSource(api.runEventsUrl(sessionId));
        const update = (event) => {
            const next = JSON.parse(event.data);
            setSnapshot((previous) => latestSnapshot(previous, next));
        };
        events.addEventListener('update', update);
        return () => {
            events.removeEventListener('update', update);
            events.close();
        };
    }, [sessionId, active]);

    // The full section is read again whenever its status changes.
    useEffect(() => {
        if (!sessionId || index == null || !detailStatus) return undefined;
        const controller = new AbortController();
        api.fetchSection(sessionId, index, controller.signal).then(({ data: row, error }) => {
            if (controller.signal.aborted) return;
            if (error) setError(error);
            else setDetail({ sessionId, row });
        });
        return () => controller.abort();
    }, [sessionId, index, detailStatus]);

    useEffect(() => {
        if (!active) return undefined;
        const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
        return () => clearInterval(timer);
    }, [active]);

    // Runs fn as the one action in progress; resolves to whether it succeeded,
    // with the reason it failed in error.
    async function task(fn) {
        setBusy(true);
        setError('');
        try {
            await fn();
            return true;
        } catch (failure) {
            setError(failure.message);
            return false;
        } finally {
            setBusy(false);
        }
    }

    function selectRun(runId) {
        setSessionId(runId);
        setSelectedIndex(null);
        setNewRunOpen(!runId);
    }

    // Shows a run just started, first in the list.
    function addRun(run) {
        setRuns((previous) => [run, ...previous]);
        setSnapshot(run);
        setSessionId(run.id);
        setSelectedIndex(null);
        setNewRunOpen(false);
    }

    function switchArchiveView() {
        const next = !showArchived;
        setShowArchived(next);
        setSessionId(runs.find((run) => Boolean(run.archived_at) === next)?.id || '');
        setSelectedIndex(null);
        setNewRunOpen(null);
        setError('');
    }

    // Pauses, resumes or stops the shown run.
    function changeRun(action) {
        return task(async () => {
            const next = api.must(await api.changeRun(sessionId, action));
            setSnapshot((previous) => latestSnapshot(previous, next));
        });
    }

    // Renames, archives or restores the shown run; resolves to whether it
    // succeeded.
    function updateRun(changes) {
        return task(async () => {
            const updated = api.must(await api.updateRun(sessionId, changes));
            setRuns((previous) => previous.map((run) => (run.id === updated.id ? updated : run)));
            setSnapshot((previous) =>
                previous?.id === updated.id && !(previous.revision > updated.revision)
                    ? { ...previous, ...updated }
                    : previous,
            );
            if (changes.archived !== undefined) {
                setSessionId(visibleRuns.find((run) => run.id !== updated.id)?.id || '');
                setSelectedIndex(null);
                setNewRunOpen(false);
            }
        });
    }

    return {
        config,
        runs,
        visibleRuns,
        showArchived,
        showNewRun,
        sessionId,
        session,
        active,
        sections,
        queuedCount,
        runElapsed,
        averageVision,
        averageDSL,
        index,
        summary,
        selectedIndex,
        now,
        busy,
        error,
        row: detail?.sessionId === sessionId && detail?.row.index === index ? detail.row : null,
        task,
        setError,
        setNewRunOpen,
        selectRun,
        selectSection: setSelectedIndex,
        addRun,
        switchArchiveView,
        changeRun,
        updateRun,
    };
}
