'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
    app,
    BrowserWindow,
    clipboard,
    dialog,
    ipcMain,
    Menu,
    safeStorage,
    session: electronSession
} = require('electron');
const AppController = require('../core/appController');
const {
    buildLoginObservationScript,
    classifyLoginObservation
} = require('../core/assistedLoginInspection');
const { ACCOUNT_STATUS, LOGIN_URL, PROFILE_URL } = require('../core/constants');
const { buildLoginPartition } = require('../core/loginSession');
const { buildCredentialFillScript } = require('../core/manualLoginFill');
const { formatProxyUrl } = require('../core/proxyService');
const { SecureStateStore } = require('../core/stateStore');
const NroLoginService = require('../core/nroLoginService');

const CHANNELS = new Set([
    'state:get',
    'accounts:import',
    'accounts:clear',
    'accounts:reset',
    'accounts:delete',
    'accounts:open-manual',
    'accounts:manual-result',
    'proxies:import',
    'proxies:assign',
    'proxies:clear',
    'proxies:test',
    'solverify:save',
    'solverify:auto-login',
    'solverify:test',
    'run:single',
    'run:range',
    'run:all',
    'run:cancel',
    'clipboard:write',
    'logs:clear',
    'api-diagnostics:clear',
    'export:excel',
    'export:txt'
]);

let mainWindow = null;
let controller = null;
const manualLoginWindows = new Map();
const observedManualWindows = new WeakSet();
const proxyCredentialsByWebContents = new Map();

app.on('login', (event, webContents, _details, authInfo, callback) => {
    const credentials = webContents
        ? proxyCredentialsByWebContents.get(webContents.id)
        : null;
    if (!credentials || !authInfo?.isProxy) return;
    event.preventDefault();
    callback(credentials.username, credentials.password);
});

function isTrustedSender(event) {
    const senderUrl = event.senderFrame?.url || '';
    return senderUrl.startsWith('file://');
}

function safeHandler(channel, handler) {
    if (!CHANNELS.has(channel)) throw new Error(`IPC channel không được phép: ${channel}`);
    ipcMain.handle(channel, async (event, payload = {}) => {
        if (!isTrustedSender(event)) {
            return { ok: false, error: 'Nguồn gọi IPC không hợp lệ' };
        }
        try {
            return { ok: true, data: await handler(payload) };
        } catch (error) {
            return { ok: false, error: error?.message || 'Lỗi không xác định' };
        }
    });
}

async function saveExport({ kind, filter = 'all', format = 'full' }) {
    const isExcel = kind === 'excel';
    const result = await dialog.showSaveDialog(mainWindow, {
        title: isExcel ? 'Lưu báo cáo Excel' : 'Lưu báo cáo TXT',
        defaultPath: isExcel ? 'NRO_Verification_Report.xlsx' : 'NRO_Verification_Report.txt',
        filters: isExcel
            ? [{ name: 'Excel Workbook', extensions: ['xlsx'] }]
            : [{ name: 'Text', extensions: ['txt'] }]
    });
    if (result.canceled || !result.filePath) return { canceled: true };

    const content = isExcel
        ? await controller.exportExcel(filter)
        : controller.exportTxt(filter, format);
    fs.writeFileSync(result.filePath, content);
    return { canceled: false, filePath: result.filePath };
}

function isAllowedNroUrl(candidate) {
    try {
        const parsed = new URL(candidate);
        const hostname = parsed.hostname.toLowerCase();
        return parsed.protocol === 'https:'
            && hostname === 'forum.ngocrongonline.com';
    } catch {
        return false;
    }
}

function isNroLoginPage(candidate) {
    try {
        const parsed = new URL(candidate);
        return isAllowedNroUrl(parsed.href) && parsed.pathname.includes('/app/dang-nhap');
    } catch {
        return false;
    }
}

function isNroProfilePage(candidate) {
    try {
        const parsed = new URL(candidate);
        if (!isAllowedNroUrl(parsed.href)) return false;
        const path = parsed.pathname.replace(/\/+$/, '');
        return path === '/app/thong-tin-ca-nhan'
            || path === '/app/thong-tin'
            || path.startsWith('/app/thong-tin-ca-nhan/')
            || path.startsWith('/app/thong-tin/');
    } catch {
        return false;
    }
}

function scheduleCredentialFill(loginWindow, credentials) {
    if (loginWindow.isDestroyed() || !isNroLoginPage(loginWindow.webContents.getURL())) return;
    const script = buildCredentialFillScript(credentials);
    void loginWindow.webContents.executeJavaScript(script, true).catch(() => {
        // Trang có thể đang chuyển hướng; did-finish-load sẽ thử lại ở lần tải tiếp theo.
    });
}

function createNroLoginWindow({ title, account }) {
    const partition = buildLoginPartition(account);
    const loginWindow = new BrowserWindow({
        width: 1040,
        height: 820,
        minWidth: 800,
        minHeight: 650,
        parent: mainWindow || undefined,
        modal: false,
        show: false,
        title,
        autoHideMenuBar: true,
        backgroundColor: '#ff972f',
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            devTools: false,
            partition
        }
    });

    const webContentsId = loginWindow.webContents.id;
    const loginSession = loginWindow.webContents.session;
    loginSession.setPermissionCheckHandler(() => false);
    loginSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));

    loginWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    loginWindow.webContents.on('will-navigate', (event, targetUrl) => {
        if (!isAllowedNroUrl(targetUrl)) event.preventDefault();
    });
    loginWindow.webContents.on('page-title-updated', event => {
        event.preventDefault();
        if (!loginWindow.isDestroyed()) loginWindow.setTitle(title);
    });
    loginWindow.once('ready-to-show', () => {
        if (!loginWindow.isDestroyed()) {
            loginWindow.show();
            loginWindow.focus();
        }
    });
    loginWindow.on('closed', () => {
        proxyCredentialsByWebContents.delete(webContentsId);
    });
    return loginWindow;
}

async function configureNroProxy(loginWindow, proxy) {
    if (!proxy) return;
    const proxyRules = formatProxyUrl(proxy, false);
    try {
        await loginWindow.webContents.session.setProxy({
            mode: 'fixed_servers',
            proxyRules,
            proxyBypassRules: '<-loopback>'
        });
    } catch (error) {
        throw new Error(`Không áp dụng được proxy ${proxy.protocol.toUpperCase()} ${proxy.ipVersion.toUpperCase()}: ${error.message}`);
    }

    if (proxy.username) {
        proxyCredentialsByWebContents.set(loginWindow.webContents.id, {
            username: proxy.username,
            password: proxy.password
        });
    }
}

async function persistHttpSessionCookies(account, cookies) {
    if (!Array.isArray(cookies) || !cookies.length) {
        throw new Error('Đăng nhập HTTP thành công nhưng không có cookie session để lưu');
    }

    const persistentSession = electronSession.fromPartition(buildLoginPartition(account));
    let saved = 0;
    for (const rawCookie of cookies) {
        const name = String(rawCookie?.key || rawCookie?.name || '');
        const value = String(rawCookie?.value || '');
        const domain = String(rawCookie?.domain || 'forum.ngocrongonline.com')
            .replace(/^\./, '')
            .toLowerCase();
        if (
            !name
            || !domain
            || (
                domain !== 'ngocrongonline.com'
                && domain !== 'forum.ngocrongonline.com'
            )
        ) {
            continue;
        }

        const cookiePath = String(rawCookie?.path || '/').startsWith('/')
            ? String(rawCookie?.path || '/')
            : '/';
        const details = {
            url: `https://${domain}${cookiePath}`,
            name,
            value,
            domain: rawCookie?.domain || domain,
            path: cookiePath,
            secure: rawCookie?.secure !== false,
            httpOnly: Boolean(rawCookie?.httpOnly)
        };

        const expiresAt = Date.parse(rawCookie?.expires || '');
        if (Number.isFinite(expiresAt) && expiresAt > Date.now()) {
            details.expirationDate = Math.floor(expiresAt / 1000);
        }
        const sameSite = String(rawCookie?.sameSite || '').toLowerCase();
        if (sameSite === 'none') details.sameSite = 'no_restriction';
        else if (sameSite === 'lax' || sameSite === 'strict') details.sameSite = sameSite;

        await persistentSession.cookies.set(details);
        saved += 1;
    }

    if (!saved) throw new Error('Không có cookie NRO hợp lệ để lưu vào session trình duyệt');
    await persistentSession.cookies.flushStore();
}

function canceledError() {
    const error = new Error('Đã hủy tác vụ');
    error.code = 'ERR_CANCELED';
    return error;
}

function waitForAssistedLogin(loginWindow, { signal, onStage } = {}) {
    return new Promise((resolve, reject) => {
        let finished = false;
        let inspectionRunning = false;
        let authenticatedSince = 0;
        let authenticationAnnounced = false;
        let lastProfileNavigationAt = 0;
        let announcedCaptchaKind = '';
        let missingSmsAnnounced = false;

        const cleanup = () => {
            clearInterval(interval);
            signal?.removeEventListener('abort', onAbort);
            loginWindow.removeListener('closed', onClosed);
        };
        const closeWindow = () => {
            if (!loginWindow.isDestroyed()) loginWindow.destroy();
        };
        const finish = result => {
            if (finished) return;
            finished = true;
            cleanup();
            closeWindow();
            resolve(result);
        };
        const fail = error => {
            if (finished) return;
            finished = true;
            cleanup();
            closeWindow();
            reject(error);
        };
        const onAbort = () => fail(canceledError());
        const onClosed = () => {
            if (signal?.aborted) {
                fail(canceledError());
                return;
            }
            finish({
                status: ACCOUNT_STATUS.FAILED,
                otp: '-',
                message: 'Đã đóng cửa sổ đăng nhập trước khi hoàn tất'
            });
        };

        const inspect = async () => {
            if (finished || inspectionRunning || loginWindow.isDestroyed()) return;
            inspectionRunning = true;
            try {
                if (!isAllowedNroUrl(loginWindow.webContents.getURL())) return;
                const observation = await loginWindow.webContents.executeJavaScript(
                    buildLoginObservationScript(),
                    true
                );
                const classified = classifyLoginObservation(observation);
                if (classified.kind === 'success' || classified.kind === 'failed') {
                    finish({
                        status: classified.status,
                        otp: classified.otp || '-',
                        smsCommand: classified.smsCommand || '',
                        smsDestination: classified.smsDestination || '',
                        message: classified.message
                    });
                    return;
                }

                if (classified.captchaKind && announcedCaptchaKind !== classified.captchaKind) {
                    announcedCaptchaKind = classified.captchaKind;
                    onStage?.(
                        classified.captchaKind === 'turnstile'
                            ? 'Phát hiện Cloudflare Turnstile; hãy xác nhận rồi bấm đăng nhập.'
                            : 'Phát hiện CAPTCHA ảnh; hãy nhập mã hiển thị trên trang để tiếp tục.'
                    );
                }

                if (classified.authenticated) {
                    if (!authenticatedSince) authenticatedSince = Date.now();
                    const targetProfileUrl = isAllowedNroUrl(classified.profileUrl)
                        ? classified.profileUrl
                        : PROFILE_URL;
                    if (
                        !isNroProfilePage(observation.url)
                        && Date.now() - lastProfileNavigationAt >= 3_000
                    ) {
                        lastProfileNavigationAt = Date.now();
                        onStage?.('Đăng nhập thành công; đang mở Thông tin cá nhân để lấy cú pháp SMS...');
                        try {
                            await loginWindow.loadURL(targetProfileUrl);
                            authenticatedSince = Date.now();
                        } catch {
                            onStage?.('Chưa mở được Thông tin cá nhân; app sẽ thử lại và giữ nguyên phiên đăng nhập.');
                        }
                        return;
                    }
                    if (!authenticationAnnounced) {
                        authenticationAnnounced = true;
                        onStage?.('Đã vào Thông tin cá nhân; đang tìm cú pháp SMS...');
                    }
                    if (Date.now() - authenticatedSince >= 15_000 && !missingSmsAnnounced) {
                        missingSmsAnnounced = true;
                        onStage?.('Chưa tìm thấy cú pháp SMS; app giữ nguyên cửa sổ và tiếp tục kiểm tra. Bấm Dừng hoặc đóng cửa sổ nếu muốn bỏ qua.');
                    }
                } else {
                    authenticatedSince = 0;
                    authenticationAnnounced = false;
                    missingSmsAnnounced = false;
                }
            } catch {
                // Bỏ qua lỗi ngắn trong lúc trang chuyển hướng và thử lại ở nhịp kế tiếp.
            } finally {
                inspectionRunning = false;
            }
        };

        const interval = setInterval(inspect, 600);

        loginWindow.on('closed', onClosed);
        if (signal?.aborted) {
            onAbort();
            return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        void inspect();
    });
}

async function processAssistedLogin(account, solverify, options = {}) {
    if (options.allowSolverifyAutoLogin && solverify) {
        return processHybridLogin(account, solverify, {
            ...options,
            allowSolverifyAutoLogin: false
        });
    }

    const { signal, onStage } = options;
    if (signal?.aborted) throw canceledError();

    const loginWindow = createNroLoginWindow({
        title: 'NRO · Hoàn thành Turnstile rồi bấm Đăng nhập',
        account
    });
    loginWindow.webContents.on('did-finish-load', () => {
        scheduleCredentialFill(loginWindow, account);
    });

    const abortDuringLoad = () => {
        if (!loginWindow.isDestroyed()) loginWindow.destroy();
    };
    signal?.addEventListener('abort', abortDuringLoad, { once: true });
    try {
        await configureNroProxy(loginWindow, account.proxy);
        onStage?.(
            account.proxy
                ? `Đã áp dụng ${account.proxy.protocol.toUpperCase()} ${account.proxy.ipVersion.toUpperCase()}; đang mở trang NRO...`
                : 'Đang mở trang NRO bằng kết nối trực tiếp...'
        );
        await loginWindow.loadURL(LOGIN_URL);
    } catch (error) {
        if (!loginWindow.isDestroyed()) loginWindow.destroy();
        if (signal?.aborted) throw canceledError();
        throw new Error(`Không mở được trang đăng nhập NRO: ${error.message}`);
    } finally {
        signal?.removeEventListener('abort', abortDuringLoad);
    }

    if (signal?.aborted || loginWindow.isDestroyed()) throw canceledError();
    scheduleCredentialFill(loginWindow, account);
    if (!loginWindow.isVisible()) loginWindow.show();
    loginWindow.focus();
    onStage?.('Đã tự điền tài khoản/mật khẩu. Hãy hoàn thành Turnstile rồi bấm ĐĂNG NHẬP NGAY.');
    return waitForAssistedLogin(loginWindow, { signal, onStage });
}

/**
 * Executor kết hợp: thử API login trước (Solverify giải Turnstile tự động),
 * nếu không có Solverify hoặc HTTP thất bại vì lý do kỹ thuật → fallback Electron BrowserWindow.
 */
async function processHybridLogin(account, solverify, options = {}) {
    const { signal, onStage, onApiDiagnostic } = options;
    const reportApi = diagnostic => {
        const normalized = typeof diagnostic === 'string'
            ? { step: 'API', message: diagnostic, level: 'info' }
            : diagnostic;
        onApiDiagnostic?.(normalized);
        onStage?.(`API · ${normalized.message}`);
    };

    // Nếu không có Solverify API key → dùng thủ công ngay
    if (!solverify) {
        reportApi({
            step: 'CONFIG_ERROR',
            message: 'Không có Solverify API Key; không thể chạy API login.',
            level: 'error'
        });
        onStage?.('Không có Solverify API Key; mở cửa sổ đăng nhập thủ công...');
        return processAssistedLogin(account, null, {
            ...options,
            allowSolverifyAutoLogin: false
        });
    }

    // Thử HTTP auto-login
    reportApi({
        step: 'START',
        message: 'Bắt đầu API login; đang chuẩn bị phiên HTTP và cookie.',
        level: 'info'
    });
    try {
        const result = await NroLoginService.processAccount(account, solverify, {
            signal,
            onDiagnostic: reportApi
        });

        // Chỉ kết thúc khi đã có đầy đủ cú pháp SMS hoặc khi lỗi tài khoản là chắc chắn.
        // Trạng thái đã đăng nhập nhưng thiếu SMS sẽ chuyển về trình duyệt để tiếp tục
        // trên session persistent của tài khoản.
        if (
            (result.status === ACCOUNT_STATUS.SUCCESS && result.smsCommand) ||
            result.message === 'Tài khoản hoặc mật khẩu không chính xác' ||
            result.message === 'Tài khoản đang bị khóa'
        ) {
            reportApi({
                step: result.status === ACCOUNT_STATUS.SUCCESS ? 'DONE' : 'ACCOUNT_ERROR',
                message: result.message,
                level: result.status === ACCOUNT_STATUS.SUCCESS ? 'success' : 'error'
            });
            if (result.status === ACCOUNT_STATUS.SUCCESS) {
                await persistHttpSessionCookies(account, result.sessionCookies);
            }
            const { sessionCookies: _sessionCookies, ...safeResult } = result;
            return safeResult;
        }

        // Thất bại vì lý do kỹ thuật (Turnstile reject, mạng, ...) → fallback Electron
        reportApi({
            step: 'FALLBACK',
            message: `API chưa hoàn tất: ${result.message}. Chuyển sang trình duyệt.`,
            level: 'warning'
        });
        onStage?.(`API login không thành công (${result.message}); chuyển sang đăng nhập thủ công qua trình duyệt...`);
        return processAssistedLogin(account, solverify, {
            ...options,
            allowSolverifyAutoLogin: false
        });
    } catch (error) {
        if (error?.code === 'ERR_CANCELED' || error?.name === 'CanceledError') throw error;
        // Lỗi network, timeout, Solverify hết tiền, ... → fallback Electron
        reportApi({
            step: 'FALLBACK',
            message: `API lỗi: ${error.message}. Chuyển sang trình duyệt.`,
            level: 'error'
        });
        onStage?.(`API login lỗi (${error.message}); chuyển sang đăng nhập thủ công qua trình duyệt...`);
        return processAssistedLogin(account, solverify, {
            ...options,
            allowSolverifyAutoLogin: false
        });
    }
}

function observeManualLoginWindow(id, loginWindow) {
    if (observedManualWindows.has(loginWindow)) return;
    observedManualWindows.add(loginWindow);
    void waitForAssistedLogin(loginWindow, {
        onStage: message => {
            try {
                controller.updateManualStage(id, message);
            } catch {
                // Tài khoản có thể đã bị xóa hoặc được người dùng lưu kết quả trước.
            }
        }
    }).then(result => {
        try {
            controller.saveManualResult(id, {
                status: result.status,
                otp: result.otp,
                smsCommand: result.smsCommand,
                smsDestination: result.smsDestination,
                note: result.message,
                observed: true
            });
        } catch {
            // Tài khoản có thể đã được người dùng xử lý hoặc xóa.
        }
    }).catch(error => {
        try {
            controller.saveManualResult(id, {
                status: ACCOUNT_STATUS.FAILED,
                otp: '-',
                note: error?.message || 'Không theo dõi được cửa sổ đăng nhập',
                observed: true
            });
        } catch {
            // Tài khoản có thể đã được người dùng xử lý hoặc xóa.
        }
    });
}

function closeAllManualLoginWindows() {
    for (const loginWindow of manualLoginWindows.values()) {
        if (!loginWindow.isDestroyed()) loginWindow.destroy();
    }
    manualLoginWindows.clear();
}

async function openManualLoginWindow(id) {
    const credentials = controller.getManualLoginAccount(id);
    const existing = manualLoginWindows.get(id);
    if (existing && !existing.isDestroyed()) {
        scheduleCredentialFill(existing, credentials);
        if (existing.isMinimized()) existing.restore();
        existing.show();
        existing.focus();
        const result = controller.markManual(id);
        observeManualLoginWindow(id, existing);
        return {
            ...result,
            prefill: { scheduled: true, hasPassword: Boolean(credentials.password) }
        };
    }

    const loginWindow = createNroLoginWindow({
        title: 'Đăng nhập NRO',
        account: credentials
    });
    manualLoginWindows.set(id, loginWindow);
    loginWindow.webContents.on('did-finish-load', () => {
        scheduleCredentialFill(loginWindow, credentials);
    });
    loginWindow.on('closed', () => {
        if (manualLoginWindows.get(id) === loginWindow) {
            manualLoginWindows.delete(id);
        }
    });

    try {
        await configureNroProxy(loginWindow, credentials.proxy);
        await loginWindow.loadURL(LOGIN_URL);
    } catch (error) {
        if (!loginWindow.isDestroyed()) loginWindow.destroy();
        throw new Error(`Không mở được trang đăng nhập NRO: ${error.message}`);
    }
    if (!loginWindow.isDestroyed() && !loginWindow.isVisible()) loginWindow.show();

    const result = controller.markManual(id);
    observeManualLoginWindow(id, loginWindow);
    return {
        ...result,
        prefill: { scheduled: true, hasPassword: Boolean(credentials.password) }
    };
}

function registerIpc() {
    safeHandler('state:get', () => controller.snapshot());
    safeHandler('accounts:import', payload => controller.importAccounts(payload.textData));
    safeHandler('accounts:clear', () => controller.clearAccounts());
    safeHandler('accounts:reset', () => {
        const result = controller.resetAccountsData();
        closeAllManualLoginWindows();
        return result;
    });
    safeHandler('accounts:delete', payload => controller.deleteAccount(payload.id));
    safeHandler('accounts:open-manual', payload => openManualLoginWindow(payload.id));
    safeHandler('accounts:manual-result', payload => controller.saveManualResult(payload.id, payload));

    safeHandler('proxies:import', payload => controller.importProxies(payload));
    safeHandler('proxies:assign', () => controller.assignProxies());
    safeHandler('proxies:clear', () => controller.clearProxies());
    safeHandler('proxies:test', payload => controller.testProxy(payload.id));

    safeHandler('solverify:save', payload => controller.saveSolverifyKey(payload.apiKey));
    safeHandler('solverify:auto-login', payload => controller.saveSolverifyAutoLogin(payload.enabled));
    safeHandler('solverify:test', () => controller.testSolverify());

    safeHandler('run:single', payload => controller.startSingle(payload.id));
    safeHandler('run:range', payload => controller.startRange(payload));
    safeHandler('run:all', payload => controller.startAll(payload));
    safeHandler('run:cancel', () => controller.cancelJob());
    safeHandler('clipboard:write', payload => {
        const text = String(payload.text || '');
        if (!text || text.length > 8192) throw new Error('Nội dung sao chép không hợp lệ');
        clipboard.writeText(text);
        return { success: true };
    });
    safeHandler('logs:clear', () => controller.clearLogs());
    safeHandler('api-diagnostics:clear', () => controller.clearApiDiagnostics());

    safeHandler('export:excel', payload => saveExport({ kind: 'excel', filter: payload.filter }));
    safeHandler('export:txt', payload => saveExport({
        kind: 'txt',
        filter: payload.filter,
        format: payload.format
    }));
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1380,
        height: 900,
        minWidth: 1080,
        minHeight: 700,
        backgroundColor: '#0b1020',
        show: false,
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, '..', 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true
        }
    });

    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    mainWindow.webContents.on('will-navigate', event => event.preventDefault());
    mainWindow.once('ready-to-show', () => mainWindow.show());
    mainWindow.on('closed', () => { mainWindow = null; });
    mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (!mainWindow) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
    });

    app.whenReady().then(() => {
        if (process.platform === 'win32') app.setAppUserModelId('vn.toolxt.desktop');
        Menu.setApplicationMenu(null);

        const store = new SecureStateStore({
            filePath: path.join(app.getPath('userData'), 'state.secure.json'),
            safeStorage
        });
        controller = new AppController({
            store,
            loginExecutor: processAssistedLogin
        });
        registerIpc();
        createWindow();

        controller.on('change', state => {
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('app:state', state);
            }
        });

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) createWindow();
        });
    });

    app.on('window-all-closed', () => {
        if (process.platform !== 'darwin') app.quit();
    });
}
