// Renders the pages of the registry (pages.jsx), showing the selected one.
// Each page is mounted by its policy:
//   always  mounted from the start and kept, hidden when not shown
//   lazy    mounted on its first visit, then kept like always
//   shown   mounted only while shown, so it stops its work (video, polling)
//           when left; state it must keep lives in App (see pages.jsx)
//
// A page's code loads on demand (pages.jsx imports each with React.lazy), so
// each is rendered in a Suspense that shows PageLoading until it arrives.
import React, { Suspense, useState } from 'react';
import { ProgressSpinner } from 'primereact/progressspinner';

function PageLoading() {
    return (
        <div className="flex align-items-center justify-content-center gap-2 p-5">
            <ProgressSpinner style={{ width: '2rem', height: '2rem' }} />
            <span>Loading…</span>
        </div>
    );
}

function PageHost({ pages, selected, ctx }) {
    const [visited, setVisited] = useState(() => new Set([selected]));
    if (!visited.has(selected)) {
        // Derived state, updated while rendering (React re-renders at once)
        setVisited(new Set(visited).add(selected));
    }
    return pages.map((page) => {
        const shown = page.id === selected;
        if (page.mount === 'shown') {
            return shown ? (
                <Suspense key={page.id} fallback={<PageLoading />}>
                    {page.render(ctx, { shown })}
                </Suspense>
            ) : null;
        }
        if (page.mount === 'lazy' && !visited.has(page.id) && !shown) return null;
        return (
            <div key={page.id} style={{ display: shown ? '' : 'none' }}>
                <Suspense fallback={<PageLoading />}>{page.render(ctx, { shown })}</Suspense>
            </div>
        );
    });
}

export default PageHost;
