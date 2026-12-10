import { useRef, useEffect, useState, useCallback, useMemo } from 'react'
import './App.css'
import React from 'react'
import { Menubar } from 'primereact/menubar';
import { Divider } from 'primereact/divider';
import { Badge } from 'primereact/badge';
import { Message } from 'primereact/message';
import { Toast } from 'primereact/toast';
import { InputSwitch } from 'primereact/inputswitch';
import { Knob } from 'primereact/knob';
import { Button } from 'primereact/button';
import { OverlayPanel } from 'primereact/overlaypanel';
import { Chip } from 'primereact/chip';
import { TabView, TabPanel } from 'primereact/tabview';
import 'primereact/resources/primereact.min.css';        // Core PrimeReact CSS
import 'primeicons/primeicons.css';                     // Icons
import 'primeflex/primeflex.css';                       // PrimeFlex utilities
import { useEventListener } from 'primereact/hooks';
import GameControls from './GameControls.jsx'
import Cli from './Cli.jsx';
import ControlPage from './ControlPage.jsx';
import OrchestrationPage from './features/orchestrate/OrchestrationPage.jsx';
import MetricsPage from './MetricsPage.jsx';
import PlanPage from './PlanPage.jsx';
import MissionUploadProgress from './MissionUploadProgress.jsx';
import VehicleSidebar, { VEHICLE_SIDEBAR_COLLAPSED_WIDTH, VEHICLE_SIDEBAR_EXPANDED_WIDTH } from './VehicleSidebar.jsx';
import ControlMappingsTable from './ControlMappingsTable.jsx';
import DetectionSettings from './DetectionSettings.jsx';
import PresenceBar, { PRESENCE_BAR_HEIGHT } from './PresenceBar.jsx';
import { getApiUrl } from './urls.js';
import { assignControlGroup, recallControlGroup } from './squadUtils.js';
import { postToApi } from './apiUtils.js';
import { alertEvents } from './vehicleState.js';
import { hasTelemetry } from './mapUtils.js';
import { displayName } from './vehicleNames.js';
import { hasMapboxToken, MISSING_TOKEN_DETAIL } from './mapboxToken.js';
import { MOVEMENT_KEYS, createJoystickSender, createSerialPoster, velocityFrom } from './joystick.js';

const ZERO_VELOCITY = { xvel: 0, yvel: 0, zvel: 0, angularvel: 0 };

// Module-level so StrictMode's double-run of mount effects toasts only once
let mapboxTokenWarned = false;


// How long a yellow alert toast stays; red ones stay until dismissed.
const ALERT_TOAST_MS = 6000;

function App() {
  const appName = "SteelEagle";
  const [vehicles, setVehicles] = useState([]);
  const toast = useRef(null);
  const op = useRef(null);
  const [selectedMenu, setSeletectedMenu] = useState('Orchestration');
  const [planMounted, setPlanMounted] = useState(false);
  const [, setKeyPressed] = useState(false);
  const [, setKey] = useState('');
  const [gamePadButton, setGamePadButton] = useState(-99);
  const [gamePadAxis, setGamePadAxis] = useState({ 'index': -99, 'value': -99 });
  const [selectedVehicle, setSelectedVehicle] = useState("");
  // The engine whose results the Control page's video shows; kept here, like
  // the selected vehicle, so it survives leaving the Control tab
  const [resultsEngine, setResultsEngine] = useState(null);
  const [, setError] = useState(null);
  const [tracking, setTracking] = useState(true);
  const [theme, setTheme] = useState(() => localStorage.getItem('se-theme') || 'dark');

  useEffect(() => {
    document.getElementById('theme-link').href = `/themes/lara-${theme}-amber/theme.css`;
    localStorage.setItem('se-theme', theme);
  }, [theme]);

  // The maps draw a placeholder without a token (see mapboxToken.js);
  // this also says so up front, from the Orchestrate page where it's set.
  useEffect(() => {
    if (hasMapboxToken() || mapboxTokenWarned) return;
    mapboxTokenWarned = true;
    toast.current?.show({ severity: 'warn', summary: 'Mapbox token missing', detail: MISSING_TOKEN_DETAIL, life: 15000 });
  }, []);
  const [manualControl, setManualControl] = useState(false);
  const [basePlanarVelocity, setBasePlanarVelocity] = useState(3);
  const [baseAngularVelocity, setBaseAngularVelocity] = useState(120);
  const [takeOffAltitude, setTakeOffAltitude] = useState(3);
  const [gimbalVelocity, setGimbalVelocity] = useState(15);
  const [gamepadDeadzone, setGamepadDeadzone] = useState(10);
  const [squadList, setSquadList] = useState(null);
  const [controlGroups, setControlGroups] = useState({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // One upload at a time, shared by the Control page (file upload) and the
  // Plan page (deploy). Kept here so the progress dialog rendered below stays
  // up across tab switches, e.g. deploy from Plan, then move to Control.
  const [missionUploadState, setMissionUploadState] = useState(null);
  // Keep a ref to the last-known vehicles JSON so we can skip setVehicles when
  // the server returns identical data, preventing needless re-renders.
  const vehiclesJsonRef = useRef('');
  // Each vehicle's alerts when its telemetry was last fresh, to toast only
  // those that appear or get worse
  const alertsRef = useRef(new Map());
  // Movement keys currently held (a ref: keydown auto-repeat must not
  // re-render or touch the sender). The sender keeps re-sending the latest
  // velocity while anything is held and sends one zero on release; it reaches
  // the freshest squad/velocity settings through sendJoystickRef.
  const heldKeys = useRef(new Set());
  const sendJoystickRef = useRef(null);
  const joystickFailing = useRef(false);
  const noSquadWarned = useRef(false);
  const prevSquadRef = useRef(null);
  const joystickPoster = useRef(null);
  if (joystickPoster.current === null) {
    joystickPoster.current = createSerialPoster(async ({ body }) => {
      // A failure streak (e.g. the repeat firing every 150 ms against a down
      // server) toasts once and resets on success.
      const quietToast = {
        current: {
          show: (m) => {
            if (!joystickFailing.current) {
              joystickFailing.current = true;
              toast.current.show(m);
            }
          },
        },
      };
      const result = await postToApi('/api/joystick', body, quietToast, 'Joystick Error');
      if (result !== null) {
        joystickFailing.current = false;
      }
    });
  }
  const joystickSender = useRef(null);
  if (joystickSender.current === null) {
    joystickSender.current = createJoystickSender({ send: (v) => sendJoystickRef.current(v) });
  }

  useEffect(() => {
    if (selectedMenu === 'Plan') setPlanMounted(true);
  }, [selectedMenu]);

  useEffect(() => {
    let lastErrorDetail = null;
    const fetchData = async () => {
      try {
        const response = await fetch(getApiUrl('/api/remote/vehicles'));
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          const detail = body.detail || `HTTP error! status: ${response.status}`;
          throw new Error(detail);
        }
        lastErrorDetail = null;
        const result = await response.json();
        for (const v of result) {
          if (!hasTelemetry(v)) continue;
          for (const e of alertEvents(alertsRef.current.get(v.name), v.alerts)) {
            toast.current?.show({
              severity: e.severity, summary: `${displayName(v.name)}: ${e.text}`,
              sticky: e.severity === 'error', life: ALERT_TOAST_MS,
            });
          }
          alertsRef.current.set(v.name, v.alerts ?? {});
        }
        // Only update state (and trigger a re-render) when the data has actually changed
        const resultJson = JSON.stringify(result);
        if (resultJson !== vehiclesJsonRef.current) {
          vehiclesJsonRef.current = resultJson;
          setVehicles(result);
        }
      } catch (error) {
        setError(error);
        // Avoid re-toasting the same error on every 500ms poll
        if (error.message !== lastErrorDetail) {
          lastErrorDetail = error.message;
          toast.current.show({ severity: 'error', summary: 'Failed to Load Vehicles', detail: error.message });
        }
      }
    };

    fetchData();

    const intervalId = setInterval(fetchData, 500);
    return () => clearInterval(intervalId);
  }, []);

  const onKeyDown = (e) => {
    if (e.code === 'Escape') {
      onCommand({ hold: true });
      setManualControl(true);
    }
    const digitMatch = e.code.match(/^Digit([1-3])$/);
    if (digitMatch) {
      const digit = digitMatch[1];
      const noOtherModifiers = !e.altKey && !e.metaKey && !e.ctrlKey;
      if (e.shiftKey && noOtherModifiers) {
        setControlGroups((prev) => assignControlGroup(prev, digit, squadList));
      } else if (!e.shiftKey && noOtherModifiers) {
        setSquadList(recallControlGroup(controlGroups, digit));
      }
      // Any other modifier combination (e.g. Ctrl+1, a reserved tab-switch
      // shortcut, or Shift+Ctrl+1) falls through and does nothing.
    }
    if (manualControl) {
      setKeyPressed(true);
      if (e.code === 'KeyT') {
        onCommand({ takeoff: takeOffAltitude });
      }
      else if (e.code === 'KeyG') {
        onCommand({ land: true });
      }
      else if (e.code === 'Home') {
        onCommand({ rth: true });
      }
      else if (MOVEMENT_KEYS[e.code]) {
        heldKeys.current.add(e.code);
        applyVelocity();
      }
      else if (e.code === 'Digit0') {
        // Always send a zero, even if we think the vehicles are already
        // still: the last zero may have been lost
        heldKeys.current.clear();
        joystickSender.current.forceStop();
      }
      else if (e.code === 'KeyR') {
        onGimbal({ pitch: gimbalVelocity, yaw: 0, roll: 0 });
      }
      else if (e.code === 'KeyF') {
        onGimbal({ pitch: -1 * gimbalVelocity, yaw: 0, roll: 0 });
      }
      //toast.current.show({ severity: 'success', summary: 'Key Pressed', detail: `'Pressed ${e.code}'` });
      setKey(e.key);
    }
  };

  const [bindKeyDown, unbindKeyDown] = useEventListener({
    type: 'keydown',
    listener: (e) => {
      onKeyDown(e);
    }
  });

  const [bindKeyUp, unbindKeyUp] = useEventListener({
    type: 'keyup',
    listener: (e) => {
      setKeyPressed(false);
      if (heldKeys.current.delete(e.code)) {
        applyVelocity();
      }
      //toast.current.show({ severity: 'info', summary: 'Key Released', detail: `Released ${e.code}. This is where we would make some GRPC call to hover.` });
    }
  });

  useEffect(() => {
    Object.entries(gamePadButton).forEach(([buttonIndex, state]) => {
      console.log(`Button ${buttonIndex}, Pressed: ${state.pressed}`);
      if (buttonIndex == 8 && state.pressed) {
        setManualControl(false);
      } else if (buttonIndex == 9 && state.pressed) {
        onCommand({ hold: true });
        setManualControl(true);
      }
      if (manualControl) {
        if (buttonIndex == 3 && state.pressed) {
          onCommand({ takeoff: takeOffAltitude });
        }
        else if (buttonIndex == 0 && state.pressed) {
          onCommand({ land: true });
        }
        else if (buttonIndex == 4 && state.pressed) {
          onCommand({ rth: true });
        }
        else if (buttonIndex == 12 && state.pressed) {
          onGimbal({ pitch: gimbalVelocity, yaw: 0, roll: 0 });
        }
        else if (buttonIndex == 13 && state.pressed) {
          onGimbal({ pitch: -1 * gimbalVelocity, yaw: 0, roll: 0 });
        }

      }
    });
  }, [gamePadButton, takeOffAltitude]);

  // Recompute the commanded velocity from the held keys and gamepad axes.
  // Called from the key handlers (which are rebound each render, so they see
  // fresh settings) and from the effect below.
  const applyVelocity = () => {
    joystickSender.current.update(manualControl
      ? velocityFrom({ keys: heldKeys.current, axes: gamePadAxis, planar: basePlanarVelocity, angular: baseAngularVelocity })
      : ZERO_VELOCITY);
  };

  useEffect(() => {
    if (!manualControl || selectedMenu !== 'Control') {
      // Manual control off or Control tab left: the keyup listener is gone or
      // irrelevant, so forget held keys and stop with an explicit zero.
      heldKeys.current.clear();
      joystickSender.current.stop();
      return;
    }
    applyVelocity();
  }, [gamePadAxis, manualControl, selectedMenu, basePlanarVelocity, baseAngularVelocity]);

  // A key released while the window is unfocused never reaches keyup.
  useEffect(() => {
    const onBlur = () => {
      heldKeys.current.clear();
      joystickSender.current.stop();
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  // Unmount: stop repeating and send the final zero.
  useEffect(() => () => joystickSender.current.stop(), []);

  // Re-binding on every render (via bindKeyDown/unbindKeyDown's identity
  // changing each render) is load-bearing: it's what lets onKeyDown close
  // over fresh squadList/controlGroups state. Don't "optimize" this to a
  // stable dependency array without also fixing that closure staleness.
  useEffect(() => {
    if (selectedMenu == 'Control') {
      bindKeyDown();
      bindKeyUp();
    }
    return () => {
      unbindKeyDown();
      unbindKeyUp();
    };
  }, [bindKeyDown, bindKeyUp, unbindKeyDown, unbindKeyUp, selectedMenu]);

  // Queues one velocity for the squad (posts are serialized; see
  // createSerialPoster). Always uses the latest squadList.
  sendJoystickRef.current = (v) => {
    const isZero = v.xvel === 0 && v.yvel === 0 && v.zvel === 0 && v.angularvel === 0;
    if (squadList == null || squadList.length == 0) {
      if (!isZero && !noSquadWarned.current) {
        noSquadWarned.current = true;
        toast.current.show({ severity: 'warn', summary: 'No Vehicles in Squad', detail: `Please select at least one vehicle to control.` });
      }
      return;
    }
    noSquadWarned.current = false;
    joystickPoster.current.submit({ body: { ...v, vehicles: squadList } }, squadList.join(','));
  };

  // Any squad change (digit recall, sidebar, Control page): vehicles that
  // just left the squad would keep the last velocity until their own 3 s
  // self-hold, so send them one zero.
  useEffect(() => {
    const prev = prevSquadRef.current;
    prevSquadRef.current = squadList;
    if (!prev || prev.length === 0 || !joystickSender.current.isMoving()) return;
    const now = new Set(squadList ?? []);
    const left = prev.filter((id) => !now.has(id));
    if (left.length > 0) {
      joystickPoster.current.submit({ body: { ...ZERO_VELOCITY, vehicles: left } }, left.join(','));
    }
  }, [squadList]);

  const onCommand = useCallback(async (body) => {
    body.vehicles = squadList;
    if (squadList == null || squadList.length == 0) {
      toast.current.show({ severity: 'warn', summary: 'No Vehicles in Squad', detail: `Please select at least one vehicle to control.` });
      return;
    }
    if (!body.hold) {
      // The command takes over the vehicle: drop the velocity stream without
      // a trailing zero, which could pre-empt Land/RTH/Takeoff.
      joystickSender.current.cancel();
      joystickPoster.current.clear(squadList?.join(',') ?? '');
      setManualControl(false);
    }

    if (!body.hold) {
      // A joystick request already in flight could land after the command and
      // replace it (Land silently lost); wait for it, but only briefly.
      let timer;
      await Promise.race([
        joystickPoster.current.idle(),
        new Promise((resolve) => { timer = setTimeout(resolve, 300); }),
      ]);
      clearTimeout(timer);
    }

    toast.current.show({ severity: 'info', summary: 'Command Sent', detail: `${JSON.stringify(body)}` });
    const result = await postToApi('/api/command', body, toast, 'Command Error');
    if (result !== null) {
      toast.current.show({ severity: 'success', summary: 'Command Success', detail: `${JSON.stringify(result)}` });
      if (body.hold) {
        setManualControl(true);
      }
    }
  }, [squadList, takeOffAltitude]);

  const onGimbal = useCallback(async (body) => {
    body.vehicles = squadList;
    if (squadList == null || squadList.length == 0) {
      toast.current.show({ severity: 'warn', summary: 'No Vehicles in Squad', detail: `Please select at least one vehicle to control.` });
      return;
    }
    await postToApi('/api/gimbal', body, toast, 'Command Error');
  }, [squadList]);

  const items = useMemo(() => [
    {
      label: 'Control',
      icon: 'pi pi-sliders-v',
      command: () => {
        setSeletectedMenu('Control');
      },
    },
    {
      label: 'Plan',
      icon: 'pi pi-pencil',
      command: () => {
        setSeletectedMenu('Plan');
      },
    },
    {
      label: 'Orchestrate',
      icon: 'pi pi-sitemap',
      command: () => {
        setSeletectedMenu('Orchestration');
      },
    },
    {
      label: 'Metrics',
      icon: 'pi pi-chart-bar',
      command: () => {
        setSeletectedMenu('Metrics');
      },
    },

  ], []);

  const menuBarStart = useMemo(() => (
    <div className="flex align-items-center gap-2 mr-2">
      <img alt="SteelEagle" src="logo.svg" height="40" className="flex align-items-center justify-content-center mr-2"></img>
      <h2 className="mt-3">{appName}</h2>
    </div>
  ), [appName]);

  const overlayContent = useMemo(() => (
    <TabView>
     <TabPanel header="Controls">
      <div className="flex flex-row gap-2">
        <div className="flex flex-column flex-wrap align-content-center m-2">
          <Knob className="flex align-items-center justify-content-center" value={basePlanarVelocity} onChange={(e) => setBasePlanarVelocity(e.value)} min={1} max={10} valueTemplate={'{value}m/s'} />
          <Chip className="flex align-items-center justify-content-center" label="Base Planar Velocity" icon="pi pi-sliders-v" />
        </div>
        <div className="flex flex-column flex-wrap align-content-center m-2">
          <Knob className="flex align-items-center justify-content-center" value={baseAngularVelocity} onChange={(e) => setBaseAngularVelocity(e.value)} min={15} max={180} step={15} valueTemplate={'{value}°/s'} />
          <Chip className="flex align-items-center justify-content-center" label="Base Angular Velocity" icon="pi pi-chart-pie" />
        </div>
        <div className="flex flex-column flex-wrap align-content-center m-2">
          <Knob className="flex align-items-center justify-content-center" value={gimbalVelocity} onChange={(e) => setGimbalVelocity(e.value)} min={5} max={45} step={5} valueTemplate={'{value}°/s'} />
          <Chip className="flex align-items-center justify-content-center" label="Gimbal Velocity" icon="pi pi-expand" />
        </div>
      </div>
      <div className="flex flex-row gap-2">
        <div className="flex flex-column flex-wrap align-content-center m-2">
          <Knob className="flex align-items-center justify-content-center" value={gamepadDeadzone} onChange={(e) => setGamepadDeadzone(e.value)} min={5} max={50} step={5} valueTemplate={'{value}%'} />
          <Chip className="flex align-items-center justify-content-center" label="Gamepad Deadzone" icon="pi pi-bullseye" />
        </div>
        <div className="flex flex-column flex-wrap align-content-center m-2">
          <Knob className="flex align-items-center justify-content-center" value={takeOffAltitude} onChange={(e) => setTakeOffAltitude(e.value)} min={1} max={10} step={1} valueTemplate={'{value}m'} />
          <Chip className="flex align-items-center justify-content-center" label="Takeoff Altitude" icon="pi pi-sort-numeric-up-alt" />
        </div>
      </div>
      <Divider />
      <div className="flex flex-column m-2">
        <span className="font-bold mb-2">Control Mappings</span>
        <ControlMappingsTable />
      </div>
     </TabPanel>
     <TabPanel header="Detections">
      <DetectionSettings toast={toast} />
     </TabPanel>
    </TabView>
  ), [baseAngularVelocity, setBaseAngularVelocity, basePlanarVelocity, setBasePlanarVelocity,
    gamepadDeadzone, setGamepadDeadzone, takeOffAltitude, setTakeOffAltitude, gimbalVelocity, setGimbalVelocity]);

  const menuBarEnd = useMemo(() => (
    <div className="flex align-items-center gap-2 mr-2">
      {selectedMenu === 'Control' && (
        <>
          {manualControl && <Message severity="success" text="Manual Control Enabled" />}
          {!manualControl && <Message severity="error" text="Manual Control Disabled" />}
          <Button size="small" rounded text label="" icon="pi pi-cog" onClick={(e) => op.current.toggle(e)} />
          <OverlayPanel ref={op}>{overlayContent}</OverlayPanel>
        </>
      )}
      <GameControls setAxis={setGamePadAxis} setButton={setGamePadButton} deadzone={gamepadDeadzone} />
      <i className="pi pi-moon" />
      <InputSwitch checked={theme === 'light'} onChange={(e) => setTheme(e.value ? 'light' : 'dark')} />
      <i className="pi pi-sun" />
    </div>
  ), [theme, gamepadDeadzone, selectedMenu, overlayContent, manualControl]);

  const sidebarWidth = sidebarCollapsed ? VEHICLE_SIDEBAR_COLLAPSED_WIDTH : VEHICLE_SIDEBAR_EXPANDED_WIDTH;

  return (
    <>
      <VehicleSidebar vehicles={vehicles} squadList={squadList} setSquadList={setSquadList}
        controlGroups={controlGroups} collapsed={sidebarCollapsed} setCollapsed={setSidebarCollapsed} />
      <div style={{
        paddingLeft: sidebarWidth,
        paddingBottom: PRESENCE_BAR_HEIGHT,
        transition: 'padding-left 0.2s',
      }}>
        <Menubar model={items} start={menuBarStart} end={menuBarEnd} />
        <Divider />
        {/* Kept mounted (like Plan) so the selected daemon, tab, and log
            stream survive switching pages. */}
        <div style={{ display: selectedMenu === 'Orchestration' ? '' : 'none' }}>
          <OrchestrationPage toast={toast} />
        </div>
        {/* Kept mounted so the chosen vehicle and window survive switching
            pages; it polls only while shown. */}
        <div style={{ display: selectedMenu === 'Metrics' ? '' : 'none' }}>
          <MetricsPage vehicles={vehicles} theme={theme} active={selectedMenu === 'Metrics'} />
        </div>
        <div style={{ display: selectedMenu === 'Plan' ? '' : 'none' }}>
          {planMounted && <PlanPage vehicles={vehicles} squadList={squadList} theme={theme} visible={selectedMenu === 'Plan'}
            uploadState={missionUploadState} setUploadState={setMissionUploadState} />}
        </div>
        {selectedMenu == "Control" && <ControlPage vehicles={vehicles} selectedVehicle={selectedVehicle} setSelectedVehicle={setSelectedVehicle}
          resultsEngine={resultsEngine} setResultsEngine={setResultsEngine}
          tracking={tracking} setTracking={setTracking}
          toast={toast} onCommand={onCommand}
          setManualControl={setManualControl} squadList={squadList} setSquadList={setSquadList}
          takeOffAltitude={takeOffAltitude}
          controlGroups={controlGroups}
          uploadState={missionUploadState} setUploadState={setMissionUploadState} />}
      </div>
      <PresenceBar left={sidebarWidth} />
      <MissionUploadProgress state={missionUploadState} onDismiss={() => setMissionUploadState(null)} />
      <Toast ref={toast} />
    </>
  );
}

export default App;
