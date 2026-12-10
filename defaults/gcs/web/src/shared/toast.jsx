// Toasts: the pop-up messages every page shows its outcomes with.
//
// The app is wrapped in one <ToastProvider> (see main.jsx). A component
// shows a message with the function useToast() returns:
//
//   const show = useToast();
//   show({ severity: 'error', summary: 'Restart failed', detail: error });
//
// A message is PrimeReact's (severity, summary, detail, life, sticky), or an
// array of them. show is stable, so it can go in effect dependencies.
// Tests mock this module: vi.mock('…/shared/toast.jsx', () => ({ useToast: () => show })).
import React, { createContext, useCallback, useContext, useRef } from 'react';
import { Toast } from 'primereact/toast';

const ToastContext = createContext(null);

export function ToastProvider({ children }) {
    const toast = useRef(null);
    const show = useCallback((message) => toast.current?.show(message), []);
    return (
        <ToastContext.Provider value={show}>
            {children}
            <Toast ref={toast} />
        </ToastContext.Provider>
    );
}

// The provider and its hook belong together; fast refresh just reloads this
// file in full.
// eslint-disable-next-line react-refresh/only-export-components
export function useToast() {
    const show = useContext(ToastContext);
    if (show === null) throw new Error('useToast needs a ToastProvider');
    return show;
}
