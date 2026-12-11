// The GCS's pages, in menu order: the one place a new page is added.
//
// To add a page:
//   1. Put its code in features/<name>/: the page component, an api.js for
//      its routes (see features/orchestrate/api.js), and its tests.
//   2. Import its page component with React.lazy below, and add an entry:
//        id      a stable name
//        label   the menu text; icon a PrimeIcons class
//        mount   'always', 'lazy' or 'shown' (see PageHost.jsx). Prefer
//                'always' or 'lazy' for a page whose state should survive
//                switching pages; 'shown' for one that streams or polls
//                heavily and must stop when left.
//        render  (ctx, { shown }) => the page. ctx is the state App shares
//                with every page (see App.jsx); shown says whether it's the
//                page in view, for pages that pause their work while hidden.
//   3. Show outcomes with useToast() (shared/toast.jsx).
import React from 'react';

// Each page's code loads when the page first mounts (see PageHost.jsx), so
// the first load doesn't wait for the map or flow libraries
const ControlPage = React.lazy(() => import('../features/control/ControlPage.jsx'));
const OrchestrationPage = React.lazy(() => import('../features/orchestrate/OrchestrationPage.jsx'));
const MetricsPage = React.lazy(() => import('../features/metrics/MetricsPage.jsx'));
const PlanPage = React.lazy(() => import('../features/plan/PlanPage.jsx'));

export const DEFAULT_PAGE = 'orchestrate';

export const PAGES = [
    {
        id: 'control',
        label: 'Control',
        icon: 'pi pi-sliders-v',
        // Its map, video and pin polling stop when left; what it must keep
        // (selected vehicle, manual control) is in App
        mount: 'shown',
        render: (ctx) => (
            <ControlPage
                vehicles={ctx.vehicles}
                selectedVehicle={ctx.control.selectedVehicle}
                setSelectedVehicle={ctx.control.setSelectedVehicle}
                resultsEngine={ctx.control.resultsEngine}
                setResultsEngine={ctx.control.setResultsEngine}
                tracking={ctx.control.tracking}
                setTracking={ctx.control.setTracking}
                onCommand={ctx.control.onCommand}
                setManualControl={ctx.control.setManualControl}
                takeOffAltitude={ctx.control.settings.takeoff}
                squadList={ctx.squadList}
                setSquadList={ctx.setSquadList}
                controlGroups={ctx.controlGroups}
                uploadState={ctx.uploadState}
                setUploadState={ctx.setUploadState}
            />
        ),
    },
    {
        id: 'plan',
        label: 'Plan',
        icon: 'pi pi-pencil',
        mount: 'lazy',
        render: (ctx, { shown }) => (
            <PlanPage
                vehicles={ctx.vehicles}
                squadList={ctx.squadList}
                theme={ctx.theme}
                visible={shown}
                uploadState={ctx.uploadState}
                setUploadState={ctx.setUploadState}
            />
        ),
    },
    {
        id: 'orchestrate',
        label: 'Orchestrate',
        icon: 'pi pi-sitemap',
        // The selected daemon, tab and uploads survive switching pages
        mount: 'always',
        render: () => <OrchestrationPage />,
    },
    {
        id: 'metrics',
        label: 'Metrics',
        icon: 'pi pi-chart-bar',
        // The chosen vehicle and window survive switching pages; it polls
        // only while shown
        mount: 'always',
        render: (ctx, { shown }) => <MetricsPage vehicles={ctx.vehicles} theme={ctx.theme} active={shown} />,
    },
];
