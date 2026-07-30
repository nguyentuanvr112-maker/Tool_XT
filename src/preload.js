'use strict';

const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, payload) {
    const response = await ipcRenderer.invoke(channel, payload);
    if (!response?.ok) throw new Error(response?.error || 'Không nhận được phản hồi từ ứng dụng');
    return response.data;
}

contextBridge.exposeInMainWorld('desktopApi', Object.freeze({
    getState: () => invoke('state:get'),

    importAccounts: textData => invoke('accounts:import', { textData }),
    clearAccounts: () => invoke('accounts:clear'),
    resetAccounts: () => invoke('accounts:reset'),
    deleteAccount: id => invoke('accounts:delete', { id }),
    openManual: id => invoke('accounts:open-manual', { id }),
    saveManualResult: payload => invoke('accounts:manual-result', payload),

    importProxies: payload => invoke('proxies:import', payload),
    assignProxies: () => invoke('proxies:assign'),
    clearProxies: () => invoke('proxies:clear'),
    testProxy: id => invoke('proxies:test', { id }),

    saveSolverifyKey: apiKey => invoke('solverify:save', { apiKey }),
    saveSolverifyAutoLogin: enabled => invoke('solverify:auto-login', { enabled }),
    testSolverify: () => invoke('solverify:test'),

    runSingle: id => invoke('run:single', { id }),
    runRange: payload => invoke('run:range', payload),
    runAll: payload => invoke('run:all', payload),
    cancelRun: () => invoke('run:cancel'),
    copyText: text => invoke('clipboard:write', { text }),

    clearLogs: () => invoke('logs:clear'),
    clearApiDiagnostics: () => invoke('api-diagnostics:clear'),
    exportExcel: filter => invoke('export:excel', { filter }),
    exportTxt: (filter, format) => invoke('export:txt', { filter, format }),

    onState: callback => {
        if (typeof callback !== 'function') return () => {};
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('app:state', listener);
        return () => ipcRenderer.removeListener('app:state', listener);
    }
}));
