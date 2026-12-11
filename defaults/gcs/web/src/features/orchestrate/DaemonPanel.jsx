// The selected daemon: its name, the Configure and Restart Daemon buttons,
// and its tabs (Info, Services, Packages, Files). A new tab for a daemon goes
// here: a component taking the daemon, with its calls in api.js (see
// PackagesTab.jsx, the model to copy).
import React from 'react';
import { TabView, TabPanel } from 'primereact/tabview';
import { Button } from 'primereact/button';
import { Message } from 'primereact/message';
import PackagesTab from './PackagesTab.jsx';
import FilesTab from './FilesTab.jsx';
import PluginsTab from './PluginsTab.jsx';
import { daemonName, stateText } from './daemonName.js';

function InfoPanel({ daemon }) {
    const rows = [
        ['IP', daemon.ip],
        ['Hostname', daemon.hostname || '—'],
        ['Architecture', daemon.arch || '—'],
        ['OS', daemon.os || '—'],
        ['Role', daemon.local ? "This GCS's daemon (the orchestrator)" : 'Remote daemon'],
    ];
    return (
        <div className="p-2">
            {daemon.state !== 'up' && <Message severity="warn" text={stateText(daemon)} className="w-full mb-2" />}
            {rows.map(([label, value]) => (
                <div
                    key={label}
                    className="flex gap-2 text-sm py-1"
                    style={{ borderBottom: '1px solid var(--surface-border)' }}
                >
                    <span className="text-color-secondary" style={{ width: '12rem', flexShrink: 0 }}>
                        {label}
                    </span>
                    <span style={{ fontFamily: 'monospace' }}>{value}</span>
                </div>
            ))}
            <div className="text-color-secondary text-sm mt-3">Logs aren't available through the daemon API yet.</div>
        </div>
    );
}

// restarting: the daemon is being followed after a restart. onConfigure(focus)
// opens the Configure dialog, on a service's card if focus names one;
// onRestart asks to restart the daemon; onRefresh lists the daemons again.
// pending and onPending(uri, action) are its package changes since its last
// restart; fileUploads is the page's useFileUploads. activeTab and
// onTabChange(index) are the page's, so the tab stays as daemons change.
function DaemonPanel({
    daemon,
    restarting,
    onConfigure,
    onRestart,
    onRefresh,
    pending,
    onPending,
    fileUploads,
    activeTab,
    onTabChange,
}) {
    const actionsDisabled = daemon.state === 'unreachable' || restarting;
    return (
        <>
            <div className="flex align-items-center justify-content-between px-1 pb-2 gap-2">
                <span>
                    <span className="font-bold text-lg">{daemonName(daemon)}</span>
                    <span className="text-color-secondary ml-2">{daemon.ip}</span>
                </span>
                <span className="flex gap-2" title={daemon.state === 'unreachable' ? stateText(daemon) : undefined}>
                    <Button
                        label="Configure..."
                        icon="pi pi-cog"
                        size="small"
                        onClick={() => onConfigure(null)}
                        disabled={actionsDisabled}
                    />
                    <Button
                        label="Restart Daemon"
                        icon="pi pi-refresh"
                        size="small"
                        severity="danger"
                        outlined
                        onClick={() => onRestart(daemon)}
                        disabled={actionsDisabled}
                    />
                </span>
            </div>
            <TabView activeIndex={activeTab} onTabChange={(e) => onTabChange(e.index)}>
                <TabPanel header="Info">
                    <InfoPanel daemon={daemon} />
                </TabPanel>
                <TabPanel header="Services">
                    <PluginsTab
                        daemon={daemon}
                        onRestarted={onRefresh}
                        onConfigure={(svc) => onConfigure(svc.bare)}
                        configureDisabled={actionsDisabled}
                    />
                </TabPanel>
                <TabPanel header="Packages">
                    <PackagesTab
                        key={daemon.ip}
                        daemon={daemon}
                        pending={pending}
                        onPending={onPending}
                        onRestartNow={() => onRestart(daemon)}
                        disabled={actionsDisabled}
                    />
                </TabPanel>
                <TabPanel header="Files">
                    <FilesTab
                        key={daemon.ip}
                        daemon={daemon}
                        uploads={fileUploads.uploads[daemon.ip] ?? []}
                        onStart={(kind, name, file) => fileUploads.start(daemon.ip, kind, name, file)}
                        onCancel={fileUploads.cancel}
                        disabled={actionsDisabled}
                    />
                </TabPanel>
            </TabView>
        </>
    );
}

export default DaemonPanel;
