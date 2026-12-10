// Renders the pages of the registry (pages.jsx), showing the selected one.
// Each page is mounted by its policy:
//   always  mounted from the start and kept, hidden when not shown
//   lazy    mounted on its first visit, then kept like always
//   shown   mounted only while shown, so it stops its work (video, polling)
//           when left; state it must keep lives in App (see pages.jsx)
import React, { useState } from 'react';

function PageHost({ pages, selected, ctx }) {
    const [visited, setVisited] = useState(() => new Set([selected]));
    if (!visited.has(selected)) {
        // Derived state, updated while rendering (React re-renders at once)
        setVisited(new Set(visited).add(selected));
    }
    return pages.map((page) => {
        const shown = page.id === selected;
        if (page.mount === 'shown') {
            return shown ? <React.Fragment key={page.id}>{page.render(ctx, { shown })}</React.Fragment> : null;
        }
        if (page.mount === 'lazy' && !visited.has(page.id) && !shown) return null;
        return (
            <div key={page.id} style={{ display: shown ? '' : 'none' }}>
                {page.render(ctx, { shown })}
            </div>
        );
    });
}

export default PageHost;
