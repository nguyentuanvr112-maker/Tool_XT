'use strict';

const { EventEmitter } = require('node:events');
const { randomUUID } = require('node:crypto');
const { ACCOUNT_STATUS, LOGIN_URL, SOLVERIFY_API_HOST } = require('./constants');
const ExportService = require('./exportService');
const JobRunner = require('./jobRunner');
const NroLoginService = require('./nroLoginService');
const {
    parseProxyLine,
    proxyKey,
    testProxy,
    toSafeProxy
} = require('./proxyService');
const SolverifyService = require('./solverifyService');

function clampInteger(value, min, max, fallback) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function now() {
    return new Date().toLocaleTimeString('vi-VN');
}

function sanitizeDiagnosticMessage(value) {
    return String(value || '')
        .replace(/(https?:\/\/)([^/\s:@]+):([^@\s]+)@/gi, '$1***:***@')
        .replace(/\b(password|pass|token|cookie|authorization|clientKey)\s*[:=]\s*[^\s,;]+/gi, '$1=[ẩn]')
        .slice(0, 500);
}

class AppController extends EventEmitter {
    constructor({ store, loginExecutor }) {
        super();
        this.store = store;
        this.loginExecutor = typeof loginExecutor === 'function'
            ? loginExecutor
            : (account, solverify, options) => NroLoginService.processAccount(account, solverify, options);
        this.state = store.load();
        this.logs = [];
        this.apiDiagnostics = [];
        this.runner = new JobRunner();
        this.#recoverInterruptedAccounts();
    }

    snapshot() {
        const proxyMap = new Map(this.state.proxies.map(proxy => [proxy.id, proxy]));
        return {
            loginUrl: LOGIN_URL,
            encryptionAvailable: this.store.isEncryptionAvailable(),
            accounts: this.state.accounts.map(account => this.#safeAccount(account, proxyMap)),
            proxies: this.state.proxies.map(toSafeProxy),
            solverifyConfig: {
                apiHost: SOLVERIFY_API_HOST,
                hasApiKey: Boolean(this.state.solverifyConfig.apiKey),
                autoLogin: Boolean(this.state.solverifyConfig.autoLogin)
            },
            stats: this.#stats(),
            logs: this.logs.slice(0, 300),
            apiDiagnostics: this.apiDiagnostics.slice(0, 100),
            job: this.runner.snapshot()
        };
    }

    importAccounts(textData) {
        this.#assertIdle('Không thể nhập tài khoản khi tác vụ đang chạy');
        const text = String(textData || '');
        if (!text.trim()) throw new Error('Danh sách tài khoản trống');

        let added = 0;
        let updated = 0;
        const errors = [];

        text.split(/\r?\n/).forEach((rawLine, index) => {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) return;

            try {
                const parts = line.split('|').map(part => part.trim());
                if (parts.length < 2 || !parts[0]) {
                    throw new Error('Cần ít nhất tài khoản và server, hoặc tài khoản|mật khẩu|server');
                }

                let username;
                let password;
                let server;
                let inlineProxy;
                if (parts.length >= 3) {
                    [username, password, server, inlineProxy] = parts;
                } else {
                    [username, server] = parts;
                    password = '';
                }
                if (username.length > 128 || password.length > 256 || String(server).length > 20) {
                    throw new Error('Tài khoản, mật khẩu hoặc server quá dài');
                }

                let proxyId = '';
                let proxyOverride = false;
                if (inlineProxy) {
                    const parsedProxy = parseProxyLine(inlineProxy, {
                        protocol: 'http',
                        ipVersion: 'auto'
                    });
                    const existingProxy = this.state.proxies.find(proxy => proxyKey(proxy) === proxyKey(parsedProxy));
                    if (existingProxy) {
                        proxyId = existingProxy.id;
                    } else {
                        this.state.proxies.push(parsedProxy);
                        proxyId = parsedProxy.id;
                    }
                    proxyOverride = true;
                }

                const existingIndex = this.state.accounts.findIndex(account => {
                    return account.username === username && account.server === (server || '1');
                });
                const previous = existingIndex >= 0 ? this.state.accounts[existingIndex] : null;
                const account = {
                    id: previous?.id || `acc_${randomUUID()}`,
                    username,
                    password: password || previous?.password || '',
                    server: server || '1',
                    proxyId: proxyOverride ? proxyId : previous?.proxyId || '',
                    proxyOverride: proxyOverride || Boolean(previous?.proxyOverride),
                    status: ACCOUNT_STATUS.PENDING,
                    otp: '-',
                    smsCommand: '',
                    smsDestination: '',
                    message: password || previous?.password ? 'Sẵn sàng tự động' : 'Chờ đăng nhập thủ công',
                    timestamp: '-'
                };

                if (existingIndex >= 0) {
                    this.state.accounts[existingIndex] = account;
                    updated += 1;
                } else {
                    this.state.accounts.push(account);
                    added += 1;
                }
            } catch (error) {
                errors.push(`Dòng ${index + 1}: ${error.message}`);
            }
        });

        this.#assignProxiesRoundRobin();
        this.#persistAndEmit();
        this.#addLog(`Nhập tài khoản: thêm ${added}, cập nhật ${updated}, lỗi ${errors.length}.`, errors.length ? 'warning' : 'success');
        return { added, updated, errors: errors.slice(0, 20), total: this.state.accounts.length };
    }

    clearAccounts() {
        this.#assertIdle('Không thể xóa tài khoản khi tác vụ đang chạy');
        this.state.accounts = [];
        this.#persistAndEmit();
        this.#addLog('Đã xóa toàn bộ tài khoản.', 'warning');
        return { success: true };
    }

    resetAccountsData() {
        this.#assertIdle('Không thể reset dữ liệu tài khoản khi tác vụ đang chạy');
        this.state.accounts.forEach(account => {
            account.status = ACCOUNT_STATUS.PENDING;
            account.otp = '-';
            account.smsCommand = '';
            account.smsDestination = '';
            account.message = account.password
                ? 'Sẵn sàng tự động'
                : 'Chờ đăng nhập thủ công';
            account.timestamp = '-';
        });
        this.#persistAndEmit();
        this.#addLog(
            `Đã reset dữ liệu kết quả của ${this.state.accounts.length} tài khoản; thông tin đăng nhập và proxy được giữ nguyên.`,
            'warning'
        );
        return { success: true, resetCount: this.state.accounts.length };
    }

    deleteAccount(id) {
        this.#assertIdle('Không thể xóa tài khoản khi tác vụ đang chạy');
        const index = this.state.accounts.findIndex(account => account.id === id);
        if (index < 0) throw new Error('Không tìm thấy tài khoản');
        const [removed] = this.state.accounts.splice(index, 1);
        this.#persistAndEmit();
        this.#addLog(`Đã xóa tài khoản ${removed.username}.`, 'warning');
        return { success: true };
    }

    getManualLoginAccount(id) {
        this.#assertWritable();
        const account = this.#findAccount(id);
        if (account.status === ACCOUNT_STATUS.AUTO_RUNNING) {
            throw new Error('Tài khoản đang chạy tự động');
        }
        const assignedProxy = this.state.proxies.find(proxy => proxy.id === account.proxyId) || null;
        const proxy = assignedProxy ? Object.freeze({ ...assignedProxy }) : null;
        return Object.freeze({
            id: account.id,
            username: account.username,
            password: account.password || '',
            server: account.server || '1',
            proxy
        });
    }

    markManual(id) {
        this.#assertWritable();
        const account = this.#findAccount(id);
        if (account.status === ACCOUNT_STATUS.AUTO_RUNNING) {
            throw new Error('Tài khoản đang chạy tự động');
        }
        account.status = ACCOUNT_STATUS.MANUAL;
        account.message = account.password
            ? 'Đã mở cửa sổ NRO và tự điền thông tin đăng nhập'
            : 'Đã mở cửa sổ NRO; tài khoản chưa có mật khẩu đã lưu';
        account.timestamp = now();
        this.#persistAndEmit();
        return { loginUrl: LOGIN_URL, account: this.#safeAccount(account) };
    }

    updateManualStage(id, message) {
        this.#assertWritable();
        const account = this.#findAccount(id);
        if (account.status !== ACCOUNT_STATUS.MANUAL) return { ignored: true };
        account.message = String(message || '').trim().slice(0, 200) || account.message;
        account.timestamp = now();
        this.#persistAndEmit();
        return { account: this.#safeAccount(account) };
    }

    saveManualResult(id, {
        status,
        otp,
        smsCommand,
        smsDestination,
        note,
        observed = false
    }) {
        this.#assertWritable();
        const account = this.#findAccount(id);
        if (observed && account.status !== ACCOUNT_STATUS.MANUAL) {
            return { ignored: true, account: this.#safeAccount(account) };
        }
        const normalizedStatus = String(status || '').toUpperCase();
        if (![ACCOUNT_STATUS.SUCCESS, ACCOUNT_STATUS.FAILED, ACCOUNT_STATUS.NO_OTP].includes(normalizedStatus)) {
            throw new Error('Trạng thái không hợp lệ');
        }

        const cleanOtp = String(otp || '').trim();
        if (normalizedStatus === ACCOUNT_STATUS.SUCCESS && !/^[A-Za-z0-9]{1,64}$/.test(cleanOtp)) {
            throw new Error('OTP phải có 1–64 ký tự chữ hoặc số');
        }

        const cleanSmsCommand = String(smsCommand || '').trim().replace(/\s+/g, ' ');
        if (
            cleanSmsCommand
            && !/^GO NRO-XT \S+ [A-Za-z0-9]{4,64}$/i.test(cleanSmsCommand)
        ) {
            throw new Error('Cú pháp SMS không hợp lệ');
        }
        const cleanSmsDestination = String(smsDestination || '').trim();
        if (cleanSmsDestination && !/^\d{3,10}$/.test(cleanSmsDestination)) {
            throw new Error('Tổng đài SMS không hợp lệ');
        }

        account.status = normalizedStatus;
        account.otp = normalizedStatus === ACCOUNT_STATUS.SUCCESS ? cleanOtp : '-';
        account.smsCommand = normalizedStatus === ACCOUNT_STATUS.SUCCESS
            ? cleanSmsCommand || account.smsCommand || ''
            : '';
        account.smsDestination = normalizedStatus === ACCOUNT_STATUS.SUCCESS
            ? cleanSmsDestination || account.smsDestination || ''
            : '';
        account.message = String(note || '').trim().slice(0, 200)
            || (
                normalizedStatus === ACCOUNT_STATUS.SUCCESS
                    ? cleanSmsCommand ? 'Đã tự lấy cú pháp SMS' : 'Đã nhập OTP thủ công'
                    : 'Không lấy được OTP'
            );
        account.timestamp = now();
        this.#persistAndEmit();
        this.#addLog(`Đã lưu kết quả thủ công cho ${account.username}.`, normalizedStatus === ACCOUNT_STATUS.SUCCESS ? 'success' : 'warning');
        return { account: this.#safeAccount(account) };
    }

    importProxies({ textData, mode, protocol, ipVersion }) {
        this.#assertIdle('Không thể thay đổi proxy khi tác vụ đang chạy');
        const lines = String(textData || '').split(/\r?\n/)
            .map(line => line.trim())
            .filter(line => line && !line.startsWith('#'));
        if (!lines.length) throw new Error('Danh sách proxy trống');

        const parsed = [];
        const errors = [];
        lines.forEach((line, index) => {
            try {
                parsed.push(parseProxyLine(line, { protocol, ipVersion }));
            } catch (error) {
                errors.push(`Dòng ${index + 1}: ${error.message}`);
            }
        });

        const base = mode === 'replace' ? [] : [...this.state.proxies];
        const keys = new Set(base.map(proxyKey));
        let added = 0;
        for (const proxy of parsed) {
            const key = proxyKey(proxy);
            if (keys.has(key)) continue;
            keys.add(key);
            base.push(proxy);
            added += 1;
        }
        this.state.proxies = base;
        this.#assignProxiesRoundRobin();
        this.#persistAndEmit();
        this.#addLog(`Đã lưu ${added} proxy mới; ${errors.length} dòng lỗi.`, errors.length ? 'warning' : 'success');
        return { added, errors: errors.slice(0, 30), total: this.state.proxies.length };
    }

    assignProxies() {
        this.#assertIdle('Không thể gán proxy khi tác vụ đang chạy');
        this.#assignProxiesRoundRobin();
        this.#persistAndEmit();
        this.#addLog(`Đã gán round-robin ${this.state.proxies.length} proxy.`, 'info');
        return { success: true };
    }

    clearProxies() {
        this.#assertIdle('Không thể xóa proxy khi tác vụ đang chạy');
        this.state.proxies = [];
        this.state.accounts.forEach(account => {
            account.proxyId = '';
            account.proxyOverride = false;
        });
        this.#persistAndEmit();
        this.#addLog('Đã xóa toàn bộ proxy.', 'warning');
        return { success: true };
    }

    async testProxy(id, signal) {
        const proxy = this.state.proxies.find(item => item.id === id);
        if (!proxy) throw new Error('Không tìm thấy proxy');
        const safe = toSafeProxy(proxy);
        this.#addLog(`Đang kiểm tra ${safe.label}...`, 'info');
        try {
            const result = await testProxy(proxy, signal);
            this.#addLog(`${safe.label} hoạt động; IP ra: ${result.exitIp || 'không xác định'}.`, 'success');
            return result;
        } catch (error) {
            this.#addLog(`${safe.label} không hoạt động: ${error.message}`, 'error');
            throw new Error(`Proxy không kết nối được: ${error.message}`);
        }
    }

    saveSolverifyKey(apiKey) {
        this.#assertIdle('Không thể đổi API key khi tác vụ đang chạy');
        const cleanApiKey = String(apiKey || '').trim();
        this.state.solverifyConfig = {
            apiKey: cleanApiKey,
            apiHost: SOLVERIFY_API_HOST,
            autoLogin: Boolean(cleanApiKey) && Boolean(this.state.solverifyConfig.autoLogin)
        };
        this.#persistAndEmit();
        this.#addLog(this.state.solverifyConfig.apiKey ? 'Đã lưu API key Solverify.' : 'Đã xóa API key Solverify.', 'info');
        return { success: true, hasApiKey: Boolean(this.state.solverifyConfig.apiKey) };
    }

    saveSolverifyAutoLogin(enabled) {
        this.#assertIdle('Không thể đổi chế độ Solverify khi tác vụ đang chạy');
        const autoLogin = Boolean(enabled);
        if (autoLogin && !this.state.solverifyConfig.apiKey) {
            throw new Error('Hãy lưu API key Solverify trước khi bật đăng nhập API tự động');
        }
        this.state.solverifyConfig.autoLogin = autoLogin;
        this.#persistAndEmit();
        this.#addLog(
            autoLogin
                ? 'Đã bật đăng nhập API tự động bằng Solverify.'
                : 'Đã tắt đăng nhập API tự động; nút Chạy sẽ dùng cửa sổ trình duyệt.',
            'info'
        );
        return { success: true, autoLogin };
    }

    async testSolverify(signal) {
        const service = this.#makeSolverifyService();
        if (!service) throw new Error('Chưa cấu hình API Key Solverify');
        const balance = await service.getBalance(signal);
        this.#addLog(`Kết nối Solverify thành công. Số dư: ${balance}`, 'success');
        return { success: true, balance };
    }

    startSingle(id) {
        this.#assertWritable();
        const account = this.#findAccount(id);
        if (!account.password) throw new Error('Tài khoản chưa có mật khẩu');
        return this.#startJob([account], 1, 0);
    }

    startRange({ from, to, delayMs }) {
        this.#assertWritable();
        const fromIndex = clampInteger(from, 1, Math.max(1, this.state.accounts.length), 1);
        const toIndex = clampInteger(to, 1, Math.max(1, this.state.accounts.length), this.state.accounts.length);
        if (fromIndex > toIndex) throw new Error('STT bắt đầu phải nhỏ hơn hoặc bằng STT kết thúc');

        const targets = this.state.accounts
            .slice(fromIndex - 1, toIndex)
            .filter(account => [ACCOUNT_STATUS.PENDING, ACCOUNT_STATUS.FAILED].includes(account.status) && account.password);
        if (!targets.length) throw new Error('Không có tài khoản sẵn sàng trong khoảng đã chọn');
        return this.#startJob(
            targets,
            1,
            clampInteger(delayMs, 0, 60_000, 500)
        );
    }

    startAll({ delayMs }) {
        this.#assertWritable();
        const targets = this.state.accounts.filter(account => {
            return [ACCOUNT_STATUS.PENDING, ACCOUNT_STATUS.FAILED].includes(account.status) && account.password;
        });
        if (!targets.length) throw new Error('Không có tài khoản sẵn sàng');
        return this.#startJob(
            targets,
            1,
            clampInteger(delayMs, 0, 60_000, 500)
        );
    }

    cancelJob() {
        if (!this.runner.cancel()) throw new Error('Không có tác vụ đang chạy');
        this.#addLog('Đã yêu cầu dừng tác vụ; các kết nối đang chạy sẽ được hủy.', 'warning');
        this.#emitChange();
        return { success: true };
    }

    clearLogs() {
        this.logs = [];
        this.#emitChange();
        return { success: true };
    }

    clearApiDiagnostics() {
        this.apiDiagnostics = [];
        this.#emitChange();
        return { success: true };
    }

    getExportAccounts(filter) {
        const proxyMap = new Map(this.state.proxies.map(proxy => [proxy.id, proxy]));
        const accounts = filter === 'success_only'
            ? this.state.accounts.filter(account => account.status === ACCOUNT_STATUS.SUCCESS)
            : this.state.accounts;
        return accounts.map(account => this.#safeAccount(account, proxyMap));
    }

    async exportExcel(filter) {
        return ExportService.generateExcel(this.getExportAccounts(filter));
    }

    exportTxt(filter, format) {
        return ExportService.generateTxt(this.getExportAccounts(filter), format);
    }

    #startJob(targets, concurrency, delayMs) {
        if (this.runner.isRunning()) throw new Error('Đã có một tác vụ đang chạy');

        targets.forEach(account => {
            account.status = ACCOUNT_STATUS.AUTO_RUNNING;
            account.otp = '-';
            account.smsCommand = '';
            account.smsDestination = '';
            account.message = 'Đang xếp hàng...';
            account.timestamp = now();
        });
        this.#persistAndEmit();
        const apiEnabled = Boolean(
            this.state.solverifyConfig.autoLogin
            && this.state.solverifyConfig.apiKey
        );
        this.#addLog(
            `Bắt đầu ${targets.length} tài khoản bằng ${
                apiEnabled ? 'API tự động có fallback trình duyệt' : 'trình duyệt hỗ trợ'
            }, chạy tuần tự, delay ${delayMs} ms.`,
            'info'
        );

        const solverify = this.#makeSolverifyService();
        const job = this.runner.start({
            items: targets,
            concurrency,
            delayMs,
            worker: async (account, signal, index) => {
                account.message = `Đang xử lý ${index + 1}/${targets.length}...`;
                account.timestamp = now();
                this.#emitChange();

                const proxy = this.state.proxies.find(item => item.id === account.proxyId) || null;
                const safeProxy = proxy ? toSafeProxy(proxy).label : 'Kết nối trực tiếp';
                this.#addLog(`[AUTO] ${account.username} · ${safeProxy}`, 'info');
                try {
                    const result = await this.loginExecutor({
                        username: account.username,
                        password: account.password,
                        server: account.server,
                        proxy
                    }, solverify, {
                        signal,
                        onStage: message => {
                            if (signal.aborted) return;
                            account.message = String(message || '').slice(0, 200);
                            account.timestamp = now();
                            this.#emitChange();
                        },
                        onApiDiagnostic: diagnostic => {
                            if (signal.aborted) return;
                            this.#addApiDiagnostic({
                                accountRef: `STT ${index + 1} · Server ${account.server}`,
                                step: diagnostic?.step,
                                message: diagnostic?.message,
                                level: diagnostic?.level
                            });
                        },
                        allowSolverifyAutoLogin: Boolean(this.state.solverifyConfig.autoLogin)
                    });
                    account.status = result.status;
                    account.otp = result.otp || '-';
                    account.smsCommand = String(result.smsCommand || '').slice(0, 512);
                    account.smsDestination = String(result.smsDestination || '').slice(0, 20);
                    account.message = result.message;
                } catch (error) {
                    if (signal.aborted || error?.code === 'ERR_CANCELED' || error?.name === 'CanceledError') {
                        account.status = ACCOUNT_STATUS.PENDING;
                        account.otp = '-';
                        account.smsCommand = '';
                        account.smsDestination = '';
                        account.message = 'Đã hủy; sẵn sàng chạy lại';
                    } else {
                        account.status = ACCOUNT_STATUS.FAILED;
                        account.otp = '-';
                        account.smsCommand = '';
                        account.smsDestination = '';
                        account.message = `Lỗi: ${error.message}`;
                    }
                }
                account.timestamp = now();
                this.#persistAndEmit();
                this.#addLog(
                    `[AUTO] ${account.username}: ${account.message}${account.status === ACCOUNT_STATUS.SUCCESS ? ` · OTP ${account.otp}` : ''}`,
                    account.status === ACCOUNT_STATUS.SUCCESS ? 'success' : account.status === ACCOUNT_STATUS.NO_OTP ? 'warning' : 'error'
                );
            },
            onProgress: () => this.#emitChange(),
            onSettled: async ({ canceled, job: finalJob }) => {
                targets.forEach(account => {
                    if (account.status === ACCOUNT_STATUS.AUTO_RUNNING) {
                        account.status = canceled ? ACCOUNT_STATUS.PENDING : ACCOUNT_STATUS.FAILED;
                        account.message = canceled ? 'Đã hủy; sẵn sàng chạy lại' : 'Tác vụ kết thúc trước khi xử lý';
                        account.timestamp = now();
                    }
                });
                this.#persistAndEmit();
                this.#addLog(
                    canceled
                        ? `Đã dừng tác vụ sau ${finalJob.completed}/${finalJob.total} tài khoản.`
                        : `Hoàn thành ${finalJob.completed}/${finalJob.total} tài khoản.`,
                    canceled ? 'warning' : 'success'
                );
            }
        });
        this.#emitChange();
        return job;
    }

    #makeSolverifyService() {
        return this.state.solverifyConfig.apiKey
            ? new SolverifyService(this.state.solverifyConfig.apiKey)
            : null;
    }

    #assignProxiesRoundRobin() {
        const available = this.state.proxies;
        let cursor = 0;
        this.state.accounts.forEach(account => {
            if (account.proxyOverride && available.some(proxy => proxy.id === account.proxyId)) return;
            account.proxyOverride = false;
            account.proxyId = available.length ? available[cursor++ % available.length].id : '';
        });
    }

    #recoverInterruptedAccounts() {
        let changed = false;
        this.state.accounts.forEach(account => {
            if (account.status === ACCOUNT_STATUS.AUTO_RUNNING) {
                account.status = ACCOUNT_STATUS.PENDING;
                account.message = 'Phiên trước bị gián đoạn; sẵn sàng chạy lại';
                changed = true;
            }
        });
        if (changed && this.store.isEncryptionAvailable()) this.store.save(this.state);
    }

    #findAccount(id) {
        const account = this.state.accounts.find(item => item.id === id);
        if (!account) throw new Error('Không tìm thấy tài khoản');
        return account;
    }

    #safeAccount(account, proxyMap = new Map(this.state.proxies.map(proxy => [proxy.id, proxy]))) {
        const proxy = proxyMap.get(account.proxyId);
        return {
            id: account.id,
            username: account.username,
            server: account.server,
            hasPassword: Boolean(account.password),
            proxyId: account.proxyId || '',
            proxyLabel: proxy ? toSafeProxy(proxy).label : '',
            status: account.status,
            otp: account.otp,
            smsCommand: account.smsCommand || '',
            smsDestination: account.smsDestination || '',
            message: account.message,
            timestamp: account.timestamp
        };
    }

    #stats() {
        const count = status => this.state.accounts.filter(account => account.status === status).length;
        return {
            total: this.state.accounts.length,
            pending: count(ACCOUNT_STATUS.PENDING),
            running: count(ACCOUNT_STATUS.AUTO_RUNNING),
            manual: count(ACCOUNT_STATUS.MANUAL),
            success: count(ACCOUNT_STATUS.SUCCESS),
            noOtp: count(ACCOUNT_STATUS.NO_OTP),
            failed: count(ACCOUNT_STATUS.FAILED)
        };
    }

    #persistAndEmit() {
        this.store.save(this.state);
        this.#emitChange();
    }

    #emitChange() {
        this.emit('change', this.snapshot());
    }

    #addLog(message, level = 'info') {
        this.logs.unshift({
            id: `log_${randomUUID()}`,
            time: now(),
            message: String(message),
            level
        });
        if (this.logs.length > 500) this.logs.length = 500;
        this.#emitChange();
    }

    #addApiDiagnostic({ accountRef, step, message, level = 'info' }) {
        const allowedLevels = new Set(['info', 'success', 'warning', 'error']);
        this.apiDiagnostics.unshift({
            id: `api_diag_${randomUUID()}`,
            time: now(),
            accountRef: String(accountRef || 'Tài khoản').slice(0, 80),
            step: String(step || 'API').replace(/[^A-Z0-9_-]/gi, '').slice(0, 40) || 'API',
            message: sanitizeDiagnosticMessage(message),
            level: allowedLevels.has(level) ? level : 'info'
        });
        if (this.apiDiagnostics.length > 200) this.apiDiagnostics.length = 200;
        this.#emitChange();
    }

    #assertIdle(message) {
        this.#assertWritable();
        if (this.runner.isRunning()) throw new Error(message);
    }

    #assertWritable() {
        if (!this.store.isEncryptionAvailable()) {
            throw new Error('Windows Secure Storage chưa sẵn sàng; không thể thay đổi dữ liệu nhạy cảm');
        }
    }
}

module.exports = AppController;
