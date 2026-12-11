// The GCS web UI's frame: the menu, the vehicle sidebar, the presence bar,
// and the pages (pages.jsx, rendered by PageHost). App holds the state every
// page shares, passed to them as ctx:
//   vehicles                    the GCS's vehicles (useVehicles)
//   theme                       'dark' or 'light'
//   squadList, setSquadList     the vehicles commands go to
//   controlGroups               saved squads (Shift+1..3, recalled with 1..3)
//   uploadState, setUploadState the mission upload in progress (Control, Plan)
//   control                     the Control page's state kept across visits,
//                               and manual control (useManualControl)
import { useEffect, useState } from 'react';
import './App.css';
import React from 'react';
import { Menubar } from 'primereact/menubar';
import { Divider } from 'primereact/divider';
import { Message } from 'primereact/message';
import { InputSwitch } from 'primereact/inputswitch';
import 'primereact/resources/primereact.min.css'; // Core PrimeReact CSS
import 'primeicons/primeicons.css'; // Icons
import 'primeflex/primeflex.css'; // PrimeFlex utilities
import GameControls from '../features/control/GameControls.jsx';
import ControlSettings from '../features/control/ControlSettings.jsx';
import { useManualControl } from '../features/control/useManualControl.js';
import { useControlSettings } from '../features/control/useControlSettings.js';
import MissionUploadProgress from '../shared/missionUpload/MissionUploadProgress.jsx';
import VehicleSidebar, {
    VEHICLE_SIDEBAR_COLLAPSED_WIDTH,
    VEHICLE_SIDEBAR_EXPANDED_WIDTH,
} from './sidebar/VehicleSidebar.jsx';
import PresenceBar, { PRESENCE_BAR_HEIGHT } from './PresenceBar.jsx';
import { hasMapboxToken, MISSING_TOKEN_DETAIL } from '../shared/map/mapboxToken.js';
import { useToast } from '../shared/toast.jsx';
import { PAGES, DEFAULT_PAGE } from './pages.jsx';
import PageHost from './PageHost.jsx';
import { useVehicles } from './useVehicles.js';

const APP_NAME = 'SteelEagle';

// Module-level so StrictMode's double-run of mount effects toasts only once
let mapboxTokenWarned = false;

function App() {
    const show = useToast();
    const vehicles = useVehicles();
    const [selected, setSelected] = useState(DEFAULT_PAGE);
    const [theme, setTheme] = useState(() => localStorage.getItem('se-theme') || 'dark');
    const [squadList, setSquadList] = useState(null);
    const [controlGroups, setControlGroups] = useState({});
    const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
    // One upload at a time, shared by the Control page (file upload) and the
    // Plan page (deploy). Kept here so the progress dialog rendered below stays
    // up across page switches, e.g. deploy from Plan, then move to Control.
    const [uploadState, setUploadState] = useState(null);

    // The Control page's state that survives leaving it
    const [selectedVehicle, setSelectedVehicle] = useState('');
    // The engine whose results the Control page's video shows
    const [resultsEngine, setResultsEngine] = useState(null);
    const [tracking, setTracking] = useState(true);
    const controlSettings = useControlSettings();
    const manual = useManualControl({
        squadList,
        setSquadList,
        controlGroups,
        setControlGroups,
        active: selected === 'control',
        settings: controlSettings,
    });

    useEffect(() => {
        document.getElementById('theme-link').href = `/themes/lara-${theme}-amber/theme.css`;
        localStorage.setItem('se-theme', theme);
    }, [theme]);

    // The maps draw a placeholder without a token (see mapboxToken.js);
    // this also says so up front, from the Orchestrate page where it's set.
    useEffect(() => {
        if (hasMapboxToken() || mapboxTokenWarned) return;
        mapboxTokenWarned = true;
        show({ severity: 'warn', summary: 'Mapbox token missing', detail: MISSING_TOKEN_DETAIL, life: 15000 });
    }, [show]);

    const ctx = {
        vehicles,
        theme,
        squadList,
        setSquadList,
        controlGroups,
        uploadState,
        setUploadState,
        control: {
            selectedVehicle,
            setSelectedVehicle,
            resultsEngine,
            setResultsEngine,
            tracking,
            setTracking,
            settings: controlSettings,
            onCommand: manual.onCommand,
            setManualControl: manual.setManualControl,
        },
    };

    const menu = PAGES.map((page) => ({ label: page.label, icon: page.icon, command: () => setSelected(page.id) }));

    const menuBarStart = (
        <div className="flex align-items-center gap-2 mr-2">
            <img
                alt={APP_NAME}
                src="logo.svg"
                height="40"
                className="flex align-items-center justify-content-center mr-2"
            ></img>
            <h2 className="mt-3">{APP_NAME}</h2>
        </div>
    );

    const menuBarEnd = (
        <div className="flex align-items-center gap-2 mr-2">
            {selected === 'control' && (
                <>
                    {manual.manualControl ? (
                        <Message severity="success" text="Manual Control Enabled" />
                    ) : (
                        <Message severity="error" text="Manual Control Disabled" />
                    )}
                    <ControlSettings settings={controlSettings} />
                </>
            )}
            <GameControls
                setAxis={manual.setGamepadAxis}
                setButton={manual.setGamepadButton}
                deadzone={controlSettings.deadzone}
            />
            <i className="pi pi-moon" />
            <InputSwitch checked={theme === 'light'} onChange={(e) => setTheme(e.value ? 'light' : 'dark')} />
            <i className="pi pi-sun" />
        </div>
    );

    const sidebarWidth = sidebarCollapsed ? VEHICLE_SIDEBAR_COLLAPSED_WIDTH : VEHICLE_SIDEBAR_EXPANDED_WIDTH;

    return (
        <>
            <VehicleSidebar
                vehicles={vehicles}
                squadList={squadList}
                setSquadList={setSquadList}
                controlGroups={controlGroups}
                collapsed={sidebarCollapsed}
                setCollapsed={setSidebarCollapsed}
            />
            <div
                style={{
                    paddingLeft: sidebarWidth,
                    paddingBottom: PRESENCE_BAR_HEIGHT,
                    transition: 'padding-left 0.2s',
                }}
            >
                <Menubar model={menu} start={menuBarStart} end={menuBarEnd} />
                <Divider />
                <PageHost pages={PAGES} selected={selected} ctx={ctx} />
            </div>
            <PresenceBar left={sidebarWidth} />
            <MissionUploadProgress state={uploadState} onDismiss={() => setUploadState(null)} />
        </>
    );
}

export default App;
