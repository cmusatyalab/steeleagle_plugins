import React, { useState } from 'react';
import { DataTable } from 'primereact/datatable';
import { Column } from 'primereact/column';
import { Button } from 'primereact/button';
import { Message } from 'primereact/message';
import { Tag } from 'primereact/tag';
import { confirmDialog } from 'primereact/confirmdialog';
import InstallPackageDialog from './InstallPackageDialog.jsx';
import { fetchPackages, installPackage, removePackage } from './api.js';
import { parsePackageUri, repoHref } from './packageUri.js';
import { useLatest } from '../../shared/hooks/useLatest.js';
import { useToast } from '../../shared/toast.jsx';

const formatTime = (iso) => {
    const t = new Date(iso);
    return Number.isNaN(t.getTime()) || t.getFullYear() < 2000 ? '—' : t.toLocaleString();
};

// The Packages tab of the Orchestrate page: the packages installed on one
// daemon, with the plugins each holds, and installing, reinstalling and
// removing them. Reinstalling installs a package's own URI again, fetching
// its branch's latest commit.
//
// It is the model for a tab backed by the GCS's API:
//   - its data comes from ./api.js (fetchPackages, installPackage,
//     removePackage), each resolving to { data, error };
//   - useLatest loads it, again whenever the daemon or its state changes,
//     and keeps only the newest answer, so another daemon's packages are
//     never shown (or removed) under this one;
//   - its parent owns what outlives the tab: `pending`, the changes made
//     since the daemon last restarted ({uri: 'install' | 'remove'}), which
//     take effect at its next restart, and onRestartNow, which restarts it.
function PackagesTab({ daemon, pending, onPending, onRestartNow, disabled }) {
    const show = useToast();
    const { data: packages, error, reload } = useLatest(() => fetchPackages(daemon.ip), [daemon.ip, daemon.state]);
    const [installing, setInstalling] = useState(false);
    // The packages being reinstalled or removed: {uri: 'reinstall' | 'remove'}
    const [busy, setBusy] = useState({});

    // Runs request on uri, marking it busy with action until it answers
    const run = async (uri, action, request) => {
        setBusy((prev) => ({ ...prev, [uri]: action }));
        const { error: failure } = await request(daemon.ip, uri);
        setBusy((prev) => {
            const next = { ...prev };
            delete next[uri];
            return next;
        });
        return failure;
    };

    const remove = async (uri) => {
        const failure = await run(uri, 'remove', removePackage);
        if (failure) {
            show({ severity: 'error', summary: 'Remove package', detail: failure });
            return;
        }
        onPending(uri, 'remove');
        reload();
    };

    const reinstall = async (uri) => {
        const failure = await run(uri, 'reinstall', installPackage);
        if (failure) {
            show({ severity: 'error', summary: 'Reinstall package', detail: failure });
            return;
        }
        show({ severity: 'success', summary: 'Reinstall package', detail: `Reinstalled ${uri}` });
        onPending(uri, 'install');
        reload();
    };

    const confirmRemove = (uri) =>
        confirmDialog({
            message: `Remove ${uri}? Services that use it won't start after the daemon next restarts.`,
            header: 'Remove Package',
            icon: 'pi pi-trash',
            acceptLabel: 'Remove',
            acceptClassName: 'p-button-danger',
            accept: () => remove(uri),
        });

    const pendingCount = Object.keys(pending).length;
    // Each package with its URI split into name, tag and repo for the columns
    const rows = (packages ?? []).map((p) => ({ ...p, ...parsePackageUri(p.uri) }));

    return (
        <div className="flex flex-column gap-2">
            {installing && (
                <InstallPackageDialog
                    daemon={daemon}
                    onHide={() => setInstalling(false)}
                    onInstalled={(uri) => {
                        setInstalling(false);
                        show({ severity: 'success', summary: 'Install package', detail: `Installed ${uri}` });
                        onPending(uri, 'install');
                        reload();
                    }}
                />
            )}
            <div>
                <Button
                    label="Install Package..."
                    icon="pi pi-download"
                    size="small"
                    onClick={() => setInstalling(true)}
                    disabled={disabled}
                />
            </div>
            {pendingCount > 0 && (
                <div className="flex align-items-center gap-2">
                    <Message severity="info" text="Takes effect when the daemon next restarts." className="flex-1" />
                    <Button
                        label="Restart now"
                        icon="pi pi-refresh"
                        size="small"
                        severity="danger"
                        onClick={onRestartNow}
                        disabled={disabled}
                    />
                </div>
            )}
            {error && <Message severity="error" text={error} className="w-full" />}
            {/* cellMemo off: the table otherwise redraws a cell only when its
                row changes, so the busy spinners and pending tags never show */}
            <DataTable
                value={rows}
                size="small"
                dataKey="uri"
                sortField="name"
                sortOrder={1}
                cellMemo={false}
                emptyMessage={
                    packages === null
                        ? error
                            ? 'No packages listed.'
                            : 'Loading packages...'
                        : 'No packages installed.'
                }
            >
                <Column
                    field="name"
                    header="Package"
                    sortable
                    body={(p) => (
                        <span className="flex align-items-center gap-2" title={p.uri}>
                            <span className="font-semibold">{p.name}</span>
                            {pending[p.uri] === 'install' && <Tag value="pending install" severity="info" />}
                            {pending[p.uri] === 'remove' && <Tag value="pending removal" severity="warning" />}
                        </span>
                    )}
                />
                <Column
                    field="tag"
                    header="Tag"
                    sortable
                    body={(p) =>
                        p.tag ? (
                            <span style={{ fontFamily: 'monospace' }} className="text-sm">
                                {p.tag}
                            </span>
                        ) : (
                            <span className="text-color-secondary">—</span>
                        )
                    }
                />
                <Column
                    field="repo"
                    header="Repository"
                    sortable
                    body={(p) => {
                        const href = repoHref(p.repo);
                        const text = (
                            <span style={{ fontFamily: 'monospace' }} className="text-sm">
                                {p.repo}
                            </span>
                        );
                        return (
                            <span title={p.subdir ? `${p.repo} (in ${p.subdir})` : p.repo}>
                                {href ? (
                                    <a href={href} target="_blank" rel="noreferrer">
                                        {text}
                                    </a>
                                ) : (
                                    text
                                )}
                            </span>
                        );
                    }}
                />
                <Column header="Plugins" body={(p) => p.plugins.map((pl) => pl.name).join(', ') || '—'} />
                <Column field="modified" header="Modified" sortable body={(p) => formatTime(p.modified)} />
                <Column
                    header=""
                    style={{ width: '14rem' }}
                    body={(p) => (
                        <span className="flex gap-1 justify-content-end">
                            <Button
                                label="Reinstall"
                                icon="pi pi-sync"
                                size="small"
                                text
                                onClick={() => reinstall(p.uri)}
                                tooltip="Fetch this package again from its URI"
                                tooltipOptions={{ position: 'top' }}
                                loading={busy[p.uri] === 'reinstall'}
                                disabled={disabled || p.uri in busy}
                            />
                            <Button
                                label="Remove"
                                icon="pi pi-trash"
                                size="small"
                                text
                                severity="danger"
                                onClick={() => confirmRemove(p.uri)}
                                loading={busy[p.uri] === 'remove'}
                                disabled={disabled || p.uri in busy || pending[p.uri] === 'remove'}
                            />
                        </span>
                    )}
                />
            </DataTable>
        </div>
    );
}

export default PackagesTab;
