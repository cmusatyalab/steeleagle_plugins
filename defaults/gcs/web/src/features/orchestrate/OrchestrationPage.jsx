// The Orchestrate page: the daemons the GCS's daemon knows of (itself and its
// remotes), each with its info, services and packages, uploading files and
// models to it, and configuring or restarting it.
//
//   useDaemons      the polled list, restarts being followed, pending packages
//   DaemonList      the left column
//   DaemonPanel     the selected daemon's header and tabs
//   ConfigureDialog editing and applying a daemon's config
import React, { useState } from 'react';
import { ConfirmDialog, confirmDialog } from 'primereact/confirmdialog';
import { Message } from 'primereact/message';
import ConfigureDialog from './ConfigureDialog.jsx';
import DaemonList from './DaemonList.jsx';
import DaemonPanel from './DaemonPanel.jsx';
import useFileUploads from './useFileUploads.js';
import { useDaemons } from './useDaemons.js';
import { daemonName } from './daemonName.js';
import { restartWarning } from './restart.js';
import { useToast } from '../../shared/toast.jsx';

function OrchestrationPage() {
    const show = useToast();
    const { daemons, error, follows, pending, refresh, follow, restart, addPending } = useDaemons();
    const fileUploads = useFileUploads();
    const [selectedIp, setSelectedIp] = useState(null);
    const [activeTab, setActiveTab] = useState(0);
    // The daemon being configured, and the service its dialog opens on
    const [configuring, setConfiguring] = useState(null);
    const [configureFocus, setConfigureFocus] = useState(null);

    // The same warning banner as the Configure dialog's Apply step
    const confirmRestart = (daemon) =>
        confirmDialog({
            message: (
                <Message severity="warn" text={restartWarning({ own: daemon.local })} style={{ maxWidth: '36rem' }} />
            ),
            header: `Restart ${daemonName(daemon)}`,
            acceptLabel: 'Restart',
            acceptIcon: 'pi pi-refresh',
            acceptClassName: 'p-button-danger',
            accept: () => restart(daemon),
        });

    const selected = daemons?.find((d) => d.ip === selectedIp) ?? null;

    return (
        <div className="p-2 flex gap-2" style={{ minHeight: '70vh' }}>
            <ConfirmDialog />
            {configuring && (
                <ConfigureDialog
                    daemon={configuring}
                    focus={configureFocus}
                    onHide={() => setConfiguring(null)}
                    onApplied={() => {
                        show({
                            severity: 'info',
                            summary: daemonName(configuring),
                            detail: 'Config applied; restarting...',
                        });
                        follow(configuring);
                        setConfiguring(null);
                    }}
                />
            )}
            <div className="flex flex-column gap-2" style={{ width: 280, flexShrink: 0 }}>
                <DaemonList
                    daemons={daemons}
                    error={error}
                    selectedIp={selectedIp}
                    onSelect={setSelectedIp}
                    follows={follows}
                />
            </div>
            <div
                className="flex-1 border-round p-2"
                style={{
                    backgroundColor: 'var(--surface-card)',
                    border: '1px solid var(--surface-border)',
                    minWidth: 0,
                }}
            >
                {!selected ? (
                    <div className="text-color-secondary flex align-items-center justify-content-center h-full">
                        Select a daemon on the left to view its info, services, packages and files.
                    </div>
                ) : (
                    <DaemonPanel
                        daemon={selected}
                        restarting={!!follows[selected.ip]}
                        onConfigure={(focus) => {
                            setConfigureFocus(focus);
                            setConfiguring(selected);
                        }}
                        onRestart={confirmRestart}
                        onRefresh={refresh}
                        pending={pending[selected.ip] ?? {}}
                        onPending={(uri, action) => addPending(selected.ip, uri, action)}
                        fileUploads={fileUploads}
                        activeTab={activeTab}
                        onTabChange={setActiveTab}
                    />
                )}
            </div>
        </div>
    );
}

export default React.memo(OrchestrationPage);
