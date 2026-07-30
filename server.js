const express = require('express');
const path = require('path');
const ExportService = require('./services/exportService');
const PersistService = require('./services/persistService');
const NroLoginService = require('./services/nroLoginService');
const SolverifyService = require('./services/solverifyService');

const app = express();
const PORT = Number.parseInt(process.env.PORT, 10) || 3000;
const HOST = '127.0.0.1';
const LOGIN_URL = 'https://forum.ngocrongonline.com/app/dang-nhap';

app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* ─────────────────────── SSE ─────────────────────── */
let sseClients = [];

/* ─────────────────────── State ─────────────────────── */
const saved = PersistService.loadState();

const appState = {
    loginUrl: LOGIN_URL,
    accounts: saved.accounts,
    proxies: saved.proxies,
    solverifyConfig: saved.solverifyConfig,
    logs: [],
    stats: { total: 0, pending: 0, manual: 0, success: 0, failed: 0, running: 0 }
};

function broadcastUpdate(type, data) {
    const payload = `data: ${JSON.stringify({
        type,
        data,
        timestamp: new Date().toLocaleTimeString('vi-VN')
    })}\n\n`;
    sseClients.forEach(client => client.res.write(payload));
}

/* ─────────────────────── Helpers ─────────────────────── */

// Rebuild stats from loaded accounts (after sseClients + helpers are defined)
setImmediate(() => updateStats());

function addLog(message, level = 'info') {
    const logItem = {
        id: Date.now() + Math.random(),
        time: new Date().toLocaleTimeString('vi-VN'),
        message,
        level
    };
    appState.logs.unshift(logItem);
    if (appState.logs.length > 500) appState.logs.pop();
    broadcastUpdate('LOG', logItem);
}

function updateStats() {
    appState.stats.total = appState.accounts.length;
    appState.stats.pending = appState.accounts.filter(a => a.status === 'PENDING').length;
    appState.stats.manual = appState.accounts.filter(a => a.status === 'MANUAL').length;
    appState.stats.success = appState.accounts.filter(a => a.status === 'SUCCESS').length;
    appState.stats.failed = appState.accounts.filter(a => a.status === 'FAILED').length;
    appState.stats.running = appState.accounts.filter(a => a.status === 'AUTO_RUNNING').length;
    broadcastUpdate('STATS', appState.stats);
}

function persist() {
    PersistService.saveState({
        accounts: appState.accounts,
        proxies: appState.proxies,
        solverifyConfig: appState.solverifyConfig
    });
}

function makeAccountId() {
    return `acc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Parse một dòng tài khoản.
 * Hỗ trợ:
 *   taikhoan|server
 *   taikhoan|matkhau|server
 *   taikhoan|matkhau|server|proxy   (proxy override per-account)
 */
function parseAccountLine(line) {
    const parts = line.split('|').map(p => p.trim());
    if (!parts[0]) return null;

    let username, password, server, proxyOverride;

    if (parts.length >= 3) {
        // taikhoan|matkhau|server  hoặc  taikhoan|matkhau|server|proxy
        username = parts[0];
        password = parts[1];
        server = parts[2] || '1';
        proxyOverride = parts[3] || null;
    } else {
        // taikhoan|server
        username = parts[0];
        password = '';
        server = parts[1] || '1';
    }

    return { username, password, server, proxyOverride };
}

/**
 * Gán proxy theo thứ tự round-robin cho từng account.
 * Không ghi đè proxy đã gán qua proxyOverride trong import.
 */
function assignProxiesRoundRobin() {
    const proxies = appState.proxies;
    if (proxies.length === 0) {
        appState.accounts.forEach(a => { if (!a.proxyOverride) a.proxy = ''; });
        return;
    }
    let idx = 0;
    appState.accounts.forEach(account => {
        if (account.proxyOverride) {
            account.proxy = account.proxyOverride;
        } else {
            account.proxy = proxies[idx % proxies.length];
            idx++;
        }
    });
}

function findAccount(req, res) {
    const account = appState.accounts.find(a => a.id === req.params.id);
    if (!account) {
        res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản' });
        return null;
    }
    return account;
}

/** Tạo instance SolverifyService từ config hiện tại (hoặc null nếu không có key) */
function makeSolverifyService() {
    const { apiKey, apiHost } = appState.solverifyConfig;
    if (!apiKey) return null;
    return new SolverifyService(apiKey, apiHost || 'https://solver.solverify.net');
}

/* ═══════════════════════════════════════════════════════
   API – Status
═══════════════════════════════════════════════════════ */
app.get('/api/status', (req, res) => {
    // Ẩn password, proxy-override khỏi API nếu cần (tùy chọn, ở đây để FE dùng proxy)
    const safeAccounts = appState.accounts.map(a => ({
        id: a.id,
        username: a.username,
        server: a.server,
        proxy: a.proxy || '',
        hasPassword: Boolean(a.password),
        status: a.status,
        otp: a.otp,
        message: a.message,
        timestamp: a.timestamp
    }));

    res.json({
        loginUrl: appState.loginUrl,
        accounts: safeAccounts,
        proxies: appState.proxies,
        solverifyConfig: { apiHost: appState.solverifyConfig.apiHost, hasApiKey: Boolean(appState.solverifyConfig.apiKey) },
        stats: appState.stats,
        logs: appState.logs.slice(0, 50)
    });
});

/* ═══════════════════════════════════════════════════════
   API – Accounts Import
═══════════════════════════════════════════════════════ */
app.post('/api/accounts/import', (req, res) => {
    const textData = typeof req.body.textData === 'string' ? req.body.textData : '';
    if (!textData.trim()) {
        return res.status(400).json({ success: false, message: 'Nội dung danh sách trống' });
    }

    let imported = 0, ignored = 0;

    for (const line of textData.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const parsed = parseAccountLine(trimmed);
        if (!parsed || !parsed.username) { ignored++; continue; }

        const existingIdx = appState.accounts.findIndex(
            a => a.username === parsed.username && a.server === parsed.server
        );

        const account = {
            id: existingIdx >= 0 ? appState.accounts[existingIdx].id : makeAccountId(),
            username: parsed.username,
            password: parsed.password || (existingIdx >= 0 ? appState.accounts[existingIdx].password : ''),
            server: parsed.server,
            proxy: existingIdx >= 0 ? appState.accounts[existingIdx].proxy : '',
            proxyOverride: parsed.proxyOverride || (existingIdx >= 0 ? appState.accounts[existingIdx].proxyOverride : null),
            status: 'PENDING',
            otp: '-',
            message: parsed.password ? 'Sẵn sàng tự động' : 'Chờ đăng nhập thủ công',
            timestamp: '-'
        };

        if (existingIdx >= 0) {
            appState.accounts[existingIdx] = account;
        } else {
            appState.accounts.push(account);
        }
        imported++;
    }

    // Gán lại proxy sau khi thêm accounts
    assignProxiesRoundRobin();
    persist();
    updateStats();
    broadcastUpdate('ACCOUNTS_UPDATE', appState.accounts.map(safeAccount));

    return res.json({ success: true, importedCount: imported, ignoredCount: ignored, total: appState.accounts.length });
});

/* ═══════════════════════════════════════════════════════
   API – Accounts CRUD
═══════════════════════════════════════════════════════ */
app.post('/api/accounts/clear', (req, res) => {
    appState.accounts = [];
    persist();
    updateStats();
    addLog('Đã xóa toàn bộ danh sách tài khoản.', 'warning');
    broadcastUpdate('ACCOUNTS_UPDATE', []);
    res.json({ success: true });
});

app.delete('/api/accounts/:id', (req, res) => {
    const idx = appState.accounts.findIndex(a => a.id === req.params.id);
    if (idx < 0) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản' });
    const removed = appState.accounts.splice(idx, 1)[0];
    persist();
    updateStats();
    addLog(`Đã xóa tài khoản ${removed.username}.`, 'warning');
    broadcastUpdate('ACCOUNTS_UPDATE', appState.accounts.map(safeAccount));
    res.json({ success: true });
});

app.post('/api/accounts/:id/opened', (req, res) => {
    const account = findAccount(req, res);
    if (!account) return;
    account.status = 'MANUAL';
    account.message = 'Đã mở trang đăng nhập; đang chờ bạn nhập mã';
    account.timestamp = new Date().toLocaleTimeString('vi-VN');
    persist();
    updateStats();
    addLog(`Đã mở trang đăng nhập thủ công cho ${account.username} (SV ${account.server}).`, 'info');
    broadcastUpdate('ACCOUNT_SINGLE_UPDATE', safeAccount(account));
    res.json({ success: true, account: safeAccount(account), loginUrl: LOGIN_URL });
});

app.post('/api/accounts/:id/result', (req, res) => {
    const account = findAccount(req, res);
    if (!account) return;

    const requestedStatus = String(req.body.status || '').toUpperCase();
    const otp = String(req.body.otp || '').trim();
    const note = String(req.body.note || '').trim().slice(0, 200);

    if (!['SUCCESS', 'FAILED'].includes(requestedStatus)) {
        return res.status(400).json({ success: false, message: 'Trạng thái không hợp lệ' });
    }

    if (requestedStatus === 'SUCCESS' && (!otp || otp.length > 64 || /[\r\n]/.test(otp))) {
        return res.status(400).json({ success: false, message: 'Mã xác thực phải có từ 1 đến 64 ký tự' });
    }

    account.status = requestedStatus;
    account.otp = requestedStatus === 'SUCCESS' ? otp : '-';
    account.message = note || (requestedStatus === 'SUCCESS' ? 'Đã nhập mã xác thực thủ công' : 'Không lấy được mã');
    account.timestamp = new Date().toLocaleTimeString('vi-VN');

    persist();
    updateStats();
    addLog(
        requestedStatus === 'SUCCESS' ? `Đã lưu mã thủ công cho ${account.username}.` : `Đánh dấu không có mã: ${account.username}.`,
        requestedStatus === 'SUCCESS' ? 'success' : 'warning'
    );
    broadcastUpdate('ACCOUNT_SINGLE_UPDATE', safeAccount(account));
    res.json({ success: true, account: safeAccount(account) });
});

/* ═══════════════════════════════════════════════════════
   API – Proxies
═══════════════════════════════════════════════════════ */
app.get('/api/proxies', (req, res) => {
    res.json({ success: true, proxies: appState.proxies });
});

app.post('/api/proxies/import', (req, res) => {
    const textData = typeof req.body.textData === 'string' ? req.body.textData : '';
    const mode = req.body.mode === 'replace' ? 'replace' : 'append';

    const lines = textData.split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'));

    const valid = [];
    const invalid = [];

    for (const line of lines) {
        const normalized = NroLoginService.normalizeProxy(line);
        if (normalized) {
            valid.push(normalized);
        } else {
            invalid.push(line);
        }
    }

    if (mode === 'replace') {
        appState.proxies = valid;
    } else {
        // Append và dedup
        const existing = new Set(appState.proxies);
        valid.forEach(p => existing.add(p));
        appState.proxies = Array.from(existing);
    }

    assignProxiesRoundRobin();
    persist();
    updateStats();
    broadcastUpdate('PROXIES_UPDATE', appState.proxies);
    broadcastUpdate('ACCOUNTS_UPDATE', appState.accounts.map(safeAccount));
    addLog(`Đã nhập ${valid.length} proxy${invalid.length > 0 ? `, bỏ qua ${invalid.length} dòng không hợp lệ` : ''}.`, 'info');

    res.json({ success: true, total: appState.proxies.length, added: valid.length, invalid: invalid.length });
});

app.post('/api/proxies/assign', (req, res) => {
    assignProxiesRoundRobin();
    persist();
    broadcastUpdate('ACCOUNTS_UPDATE', appState.accounts.map(safeAccount));
    addLog(`Đã gán ${appState.proxies.length} proxy cho ${appState.accounts.length} tài khoản (round-robin).`, 'info');
    res.json({ success: true });
});

app.post('/api/proxies/clear', (req, res) => {
    appState.proxies = [];
    appState.accounts.forEach(a => { a.proxy = ''; a.proxyOverride = null; });
    persist();
    broadcastUpdate('PROXIES_UPDATE', []);
    broadcastUpdate('ACCOUNTS_UPDATE', appState.accounts.map(safeAccount));
    addLog('Đã xóa toàn bộ proxy.', 'warning');
    res.json({ success: true });
});

/* ═══════════════════════════════════════════════════════
   API – Solverify Config
═══════════════════════════════════════════════════════ */
app.post('/api/solverify/config', (req, res) => {
    const apiKey  = String(req.body.apiKey  || '').trim();
    const apiHost = String(req.body.apiHost || 'https://solver.solverify.net').trim();
    appState.solverifyConfig = { apiKey, apiHost };
    persist();
    addLog(`Đã lưu cấu hình Solverify. Host: ${apiHost}`, 'info');
    res.json({ success: true });
});

app.post('/api/solverify/test', async (req, res) => {
    const svc = makeSolverifyService();
    if (!svc) {
        return res.status(400).json({ success: false, message: 'Chưa cấu hình API Key Solverify' });
    }
    try {
        const balance = await svc.getBalance();
        addLog(`Solverify test OK. Balance: ${balance}`, 'success');
        res.json({ success: true, message: `Kết nối thành công! Số dư: ${balance}` });
    } catch (err) {
        addLog(`Solverify test thất bại: ${err.message}`, 'error');
        res.status(502).json({ success: false, message: `Lỗi kết nối Solverify: ${err.message}` });
    }
});

/* ═══════════════════════════════════════════════════════
   API – Auto Run (single account)
═══════════════════════════════════════════════════════ */
app.post('/api/accounts/:id/run', async (req, res) => {
    const account = findAccount(req, res);
    if (!account) return;

    if (!account.password) {
        return res.status(400).json({ success: false, message: 'Tài khoản chưa có mật khẩu.' });
    }
    if (account.status === 'AUTO_RUNNING') {
        return res.status(409).json({ success: false, message: 'Tài khoản đang xử lý.' });
    }

    account.status = 'AUTO_RUNNING';
    account.message = 'Đang chạy tự động...';
    account.timestamp = new Date().toLocaleTimeString('vi-VN');
    updateStats();
    broadcastUpdate('ACCOUNT_SINGLE_UPDATE', safeAccount(account));
    addLog(`[AUTO] Bắt đầu xử lý ${account.username} (SV ${account.server}) via ${account.proxy || 'trực tiếp'}`, 'info');
    res.json({ success: true, message: 'Đã bắt đầu xử lý tự động.', account: safeAccount(account) });

    const solverify = makeSolverifyService();
    setImmediate(async () => {
        try {
            const result = await NroLoginService.processAccount(
                { username: account.username, password: account.password, server: account.server, proxy: account.proxy || null },
                solverify
            );
            account.status  = result.status;
            account.otp     = result.otp || '-';
            account.message = result.message;
        } catch (err) {
            account.status  = 'FAILED';
            account.otp     = '-';
            account.message = `Lỗi: ${err.message}`;
        }
        account.timestamp = new Date().toLocaleTimeString('vi-VN');
        persist();
        updateStats();
        broadcastUpdate('ACCOUNT_SINGLE_UPDATE', safeAccount(account));
        const level = account.status === 'SUCCESS' ? 'success' : 'error';
        addLog(`[AUTO] ${account.username}: ${account.message} | OTP: ${account.otp}`, level);
    });
});

/* ═══════════════════════════════════════════════════════
   API – Auto Run Range (từ STT N đến M, concurrency)
═══════════════════════════════════════════════════════ */
app.post('/api/accounts/run-range', (req, res) => {
    const fromIdx     = Math.max(1, Number.parseInt(req.body.from, 10) || 1);
    const toIdx       = Math.min(appState.accounts.length, Number.parseInt(req.body.to, 10) || appState.accounts.length);
    const concurrency = Math.min(20, Math.max(1, Number.parseInt(req.body.concurrency, 10) || 1));
    const delayMs     = Math.max(0, Number.parseInt(req.body.delay, 10) || 500);

    const slice   = appState.accounts.slice(fromIdx - 1, toIdx);
    const targets = slice.filter(a => (a.status === 'PENDING' || a.status === 'FAILED') && a.password);

    if (targets.length === 0) {
        return res.status(400).json({
            success: false,
            message: `Không có tài khoản nào trong khoảng #${fromIdx}-#${toIdx} sẵn sàng chạy.`
        });
    }

    targets.forEach(a => {
        a.status    = 'AUTO_RUNNING';
        a.message   = 'Đang xếp hàng...';
        a.timestamp = new Date().toLocaleTimeString('vi-VN');
    });
    updateStats();
    broadcastUpdate('ACCOUNTS_UPDATE', appState.accounts.map(safeAccount));
    addLog(`[AUTO] Chạy #${fromIdx}→#${toIdx}: ${targets.length} nick, ${concurrency} luồng song song.`, 'info');
    res.json({ success: true, queued: targets.length, from: fromIdx, to: toIdx, concurrency });

    setImmediate(async () => {
        const solverify = makeSolverifyService();
        let processed = 0;

        async function runOneAccount(account, idx) {
            account.message = `Luồng ${idx + 1}/${targets.length}...`;
            broadcastUpdate('ACCOUNT_SINGLE_UPDATE', safeAccount(account));
            addLog(`[AUTO] ${account.username} (SV${account.server}) via ${account.proxy || 'trực tiếp'}`, 'info');
            try {
                const result = await NroLoginService.processAccount(
                    { username: account.username, password: account.password, server: account.server, proxy: account.proxy || null },
                    solverify
                );
                account.status  = result.status;
                account.otp     = result.otp || '-';
                account.message = result.message;
            } catch (err) {
                account.status  = 'FAILED';
                account.otp     = '-';
                account.message = `Lỗi: ${err.message}`;
            }
            account.timestamp = new Date().toLocaleTimeString('vi-VN');
            processed++;
            const level = account.status === 'SUCCESS' ? 'success' : 'error';
            addLog(`[AUTO] ${account.username}: ${account.message} | OTP: ${account.otp}`, level);
            broadcastUpdate('ACCOUNT_SINGLE_UPDATE', safeAccount(account));
        }

        for (let i = 0; i < targets.length; i += concurrency) {
            const batch = targets.slice(i, i + concurrency);
            await Promise.all(batch.map((acc, j) => runOneAccount(acc, i + j)));
            if (delayMs > 0 && i + concurrency < targets.length) await delay(delayMs);
        }

        persist();
        updateStats();
        addLog(`[AUTO] Hoàn thành! ${processed}/${targets.length} tài khoản.`, 'success');
    });
});

/* ═══════════════════════════════════════════════════════
   API – Auto Run All (shortcut → toàn bộ danh sách)
═══════════════════════════════════════════════════════ */
app.post('/api/accounts/run-all', (req, res) => {
    const concurrency = Math.min(20, Math.max(1, Number.parseInt(req.body.concurrency, 10) || 1));
    const targets = appState.accounts.filter(a => (a.status === 'PENDING' || a.status === 'FAILED') && a.password);

    if (targets.length === 0) {
        return res.status(400).json({ success: false, message: 'Không có tài khoản nào sẵn sàng.' });
    }

    targets.forEach(a => {
        a.status    = 'AUTO_RUNNING';
        a.message   = 'Đang xếp hàng...';
        a.timestamp = new Date().toLocaleTimeString('vi-VN');
    });
    updateStats();
    broadcastUpdate('ACCOUNTS_UPDATE', appState.accounts.map(safeAccount));
    addLog(`[AUTO] Chạy tất cả: ${targets.length} nick, ${concurrency} luồng.`, 'info');
    res.json({ success: true, queued: targets.length });

    setImmediate(async () => {
        const solverify = makeSolverifyService();
        let processed = 0;

        async function runOneAccount(account) {
            try {
                const result = await NroLoginService.processAccount(
                    { username: account.username, password: account.password, server: account.server, proxy: account.proxy || null },
                    solverify
                );
                account.status  = result.status;
                account.otp     = result.otp || '-';
                account.message = result.message;
            } catch (err) {
                account.status  = 'FAILED';
                account.otp     = '-';
                account.message = `Lỗi: ${err.message}`;
            }
            account.timestamp = new Date().toLocaleTimeString('vi-VN');
            processed++;
            const level = account.status === 'SUCCESS' ? 'success' : 'error';
            addLog(`[AUTO] ${account.username}: ${account.message} | OTP: ${account.otp}`, level);
            broadcastUpdate('ACCOUNT_SINGLE_UPDATE', safeAccount(account));
        }

        for (let i = 0; i < targets.length; i += concurrency) {
            const batch = targets.slice(i, i + concurrency);
            await Promise.all(batch.map(acc => runOneAccount(acc)));
            if (i + concurrency < targets.length) await delay(500);
        }
        persist();
        updateStats();
        addLog(`[AUTO] Xong! ${processed}/${targets.length} tài khoản.`, 'success');
    });
});




/* ═══════════════════════════════════════════════════════
   API – Logs & Export
═══════════════════════════════════════════════════════ */
app.post('/api/logs/clear', (req, res) => {
    appState.logs = [];
    broadcastUpdate('LOGS_CLEARED', {});
    res.json({ success: true });
});

app.get('/api/export/excel', async (req, res) => {
    try {
        const buffer = await ExportService.generateExcel(appState.accounts);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=NRO_Verification_Report.xlsx');
        res.send(buffer);
    } catch (error) {
        res.status(500).json({ success: false, message: `Lỗi xuất Excel: ${error.message}` });
    }
});

app.get('/api/export/txt', (req, res) => {
    try {
        const filter = req.query.filter || 'all';
        const format = req.query.format || 'full';
        const accounts = filter === 'success_only'
            ? appState.accounts.filter(a => a.status === 'SUCCESS')
            : appState.accounts;
        const text = ExportService.generateTxt(accounts, format);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename=NRO_Verification_Report.txt');
        res.send(text);
    } catch (error) {
        res.status(500).json({ success: false, message: `Lỗi xuất TXT: ${error.message}` });
    }
});

/* ═══════════════════════════════════════════════════════
   SSE
═══════════════════════════════════════════════════════ */
app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const client = { id: Date.now() + Math.random(), res };
    sseClients.push(client);
    req.on('close', () => { sseClients = sseClients.filter(c => c.id !== client.id); });
});

/* ═══════════════════════════════════════════════════════
   Utilities
═══════════════════════════════════════════════════════ */
/** Trả về object account an toàn (không có password) để gửi lên client */
function safeAccount(a) {
    return {
        id: a.id,
        username: a.username,
        server: a.server,
        proxy: a.proxy || '',
        hasPassword: Boolean(a.password),
        status: a.status,
        otp: a.otp,
        message: a.message,
        timestamp: a.timestamp
    };
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/* ─────────────────────── Start ─────────────────────── */
app.listen(PORT, HOST, () => {
    console.log('====================================================');
    console.log('NRO Verification Tool v2.0');
    console.log(`http://${HOST}:${PORT}`);
    console.log(`Trang đăng nhập: ${LOGIN_URL}`);
    console.log(`Tài khoản đã lưu: ${appState.accounts.length}`);
    console.log(`Proxy đã lưu: ${appState.proxies.length}`);
    console.log('====================================================');
});
