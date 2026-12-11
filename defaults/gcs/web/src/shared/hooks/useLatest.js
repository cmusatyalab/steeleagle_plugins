import { useCallback, useEffect, useRef, useState } from 'react';

// Loads data for a component: runs fetcher() on mount, whenever deps change,
// and on reload(), and keeps only the newest answer, so a slow answer for
// an earlier daemon or vehicle never replaces the one for the current one.
//
// fetcher resolves to { data, error } (as a feature's api.js functions do);
// each answer replaces both, so a failed load shows no stale data. A fetcher
// that rejects anyway counts as an error with its message.
//
// Until the new answer comes, the previous one stays: after deps change,
// data is still the old entity's. Where that mustn't show, key the
// component per entity so it remounts (as OrchestrationPage keys PackagesTab
// by daemon IP).
//
//   const { data: packages, error, reload } = useLatest(() => fetchPackages(ip), [ip]);
//
// Returns { data, error, loading, reload }; data and error are null until
// the first answer.
export function useLatest(fetcher, deps) {
    const [state, setState] = useState({ data: null, error: null, loading: true });
    const latest = useRef(0);
    // fetcher is a new closure each render; deps say when it really changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const load = useCallback(fetcher, deps);

    const reload = useCallback(async () => {
        const request = ++latest.current;
        setState((prev) => (prev.loading ? prev : { ...prev, loading: true }));
        let answer;
        try {
            answer = await load();
        } catch (err) {
            answer = { data: null, error: err?.message ?? String(err) };
        }
        const { data, error } = answer;
        if (request !== latest.current) return;
        setState({ data: data ?? null, error: error ?? null, loading: false });
    }, [load]);

    useEffect(() => {
        reload();
    }, [reload]);

    // An answer arriving after unmount is dropped too
    useEffect(
        () => () => {
            latest.current += 1;
        },
        [],
    );

    return { ...state, reload };
}
