'use strict';

const api = window.desktopApi;

let state = {
    accounts: [],
    proxies: [],
    stats: {},
    logs: [],
    apiDiagnostics: [],
    job: { running: false },
    solverifyConfig: {},
    encryptionAvailable: false
};
let accountFilter = '';
let manualAccountId = '';

const $ = id => document.getElementById(id);

const STATUS_LABELS = {
    PENDING: 'Chờ',
    AUTO_RUNNING: 'Đang chạy',
    MANUAL: 'Thủ công',
    SUCCESS: 'Thành công',
    NO_OTP: 'Không OTP',
    FAILED: 'Thất bại'
};

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function toast(message, type = 'info') {
    const element = document.createElement('div');
    element.className = `toast ${type}`;
    element.textContent = message;
    $('toastStack').appendChild(element);
    setTimeout(() => element.remove(), 4200);
}

async function action(fn, successMessage = '') {
    try {
        const result = await fn();
        if (successMessage) toast(successMessage, 'success');
        return result;
    } catch (error) {
        toast(error.message, 'error');
        return null;
    }
}

function applyState(nextState) {
    state = nextState || state;
    if (manualAccountId) {
        const manualAccount = state.accounts?.find(account => account.id === manualAccountId);
        if (!manualAccount || manualAccount.status !== 'MANUAL') closeManualModal();
    }
    renderStats();
    renderAccounts();
    renderProxies();
    renderSolver();
    renderApiDiagnostics();
    renderLogs();
    renderJob();
    renderSecurity();
}

function renderSecurity() {
    const available = Boolean(state.encryptionAvailable);
    $('securityBanner').classList.toggle('hidden', available);
    $('securityState').className = `security-state ${available ? 'ok' : 'error'}`;
    $('securityState').innerHTML = `<span class="dot"></span>${available ? 'Windows Secure Storage đang bật' : 'Secure Storage chưa sẵn sàng'}`;
}

function renderStats() {
    const stats = state.stats || {};
    $('statTotal').textContent = stats.total || 0;
    $('statPending').textContent = stats.pending || 0;
    $('statRunning').textContent = stats.running || 0;
    $('statSuccess').textContent = stats.success || 0;
    $('statNoOtp').textContent = stats.noOtp || 0;
    $('statFailed').textContent = stats.failed || 0;
    $('navAccountCount').textContent = stats.total || 0;
    $('navProxyCount').textContent = state.proxies?.length || 0;
}

function renderJob() {
    const job = state.job || { running: false };
    const blocked = Boolean(job.running) || !state.encryptionAvailable;
    $('jobChip').className = `job-chip ${job.running ? 'running' : 'idle'}`;
    $('jobText').textContent = job.running
        ? `${job.completed || 0}/${job.total || 0}${job.cancelRequested ? ' · đang dừng' : ''}`
        : 'Sẵn sàng';
    $('btnCancelRun').classList.toggle('hidden', !job.running);

    document.querySelectorAll('.mutation, .run-action').forEach(element => {
        element.disabled = blocked || (
            element.id === 'solverAutoLogin'
            && !state.solverifyConfig?.hasApiKey
        );
    });
}

function renderAccounts() {
    const accounts = state.accounts || [];
    const query = accountFilter.trim().toLowerCase();
    const filtered = query
        ? accounts.filter(account => account.username.toLowerCase().includes(query))
        : accounts;
    const body = $('accountRows');

    if (!filtered.length) {
        body.innerHTML = `<tr><td colspan="10" class="empty-row">${
            accounts.length ? 'Không tìm thấy tài khoản phù hợp.' : 'Chưa có tài khoản. Hãy nhập danh sách phía trên.'
        }</td></tr>`;
        return;
    }

    body.innerHTML = filtered.map(account => {
        const index = accounts.findIndex(item => item.id === account.id) + 1;
        const canRun = account.hasPassword && account.status !== 'AUTO_RUNNING' && !state.job?.running;
        return `<tr>
            <td>${index}</td>
            <td><strong>${escapeHtml(account.username)}</strong>${account.hasPassword ? '' : ' <span class="muted">· không pass</span>'}</td>
            <td>${escapeHtml(account.server)}</td>
            <td class="proxy-cell" title="${escapeHtml(account.proxyLabel || 'Kết nối trực tiếp')}">${escapeHtml(account.proxyLabel || 'Trực tiếp')}</td>
            <td><span class="badge badge-${escapeHtml(account.status)}">${escapeHtml(STATUS_LABELS[account.status] || account.status)}</span></td>
            <td><code>${escapeHtml(account.otp || '-')}</code></td>
            <td class="sms-cell" title="${escapeHtml(account.smsCommand || 'Chưa có cú pháp SMS')}">
                <code>${escapeHtml(account.smsCommand || '-')}</code>
                ${account.smsCommand
                    ? `<button class="icon-action copy-sms" data-action="copy-sms" data-id="${escapeHtml(account.id)}" title="Sao chép cú pháp SMS">⧉</button>`
                    : ''}
            </td>
            <td class="message-cell" title="${escapeHtml(account.message || '')}">${escapeHtml(account.message || '')}</td>
            <td>${escapeHtml(account.timestamp || '-')}</td>
            <td>
                <div class="row-actions">
                    <button class="icon-action" data-action="run" data-id="${escapeHtml(account.id)}" title="Chạy tự động" ${canRun ? '' : 'disabled'}>▶</button>
                    <button class="icon-action" data-action="manual" data-id="${escapeHtml(account.id)}" title="Mở đăng nhập thủ công" ${state.job?.running ? 'disabled' : ''}>↗</button>
                    <button class="icon-action" data-action="delete" data-id="${escapeHtml(account.id)}" title="Xóa" ${state.job?.running ? 'disabled' : ''}>×</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function renderProxies() {
    const proxies = state.proxies || [];
    $('proxyCount').textContent = `${proxies.length} proxy`;
    const list = $('proxyList');
    if (!proxies.length) {
        list.innerHTML = '<div class="empty-row">Chưa có proxy.</div>';
        return;
    }

    list.innerHTML = proxies.map(proxy => `
        <div class="proxy-item">
            <span class="protocol-tag">${escapeHtml(proxy.protocol.toUpperCase())}</span>
            <div class="proxy-main">
                <strong>${escapeHtml(proxy.maskedUrl)}</strong>
                <span>${escapeHtml(proxy.ipVersion.toUpperCase())}${proxy.hasAuth ? ' · Có xác thực' : ' · Không xác thực'}</span>
            </div>
            <button class="btn ghost proxy-test" data-id="${escapeHtml(proxy.id)}">Kiểm tra</button>
        </div>
    `).join('');
}

function renderSolver() {
    const configured = Boolean(state.solverifyConfig?.hasApiKey);
    $('solverStatusBadge').textContent = configured ? 'Đã cấu hình' : 'Chưa cấu hình';
    $('solverStatusBadge').className = `status-dot-label ${configured ? 'configured' : ''}`;
    $('solverHost').value = state.solverifyConfig?.apiHost || 'https://solver.solverify.net';
    $('solverAutoLogin').checked = configured && Boolean(state.solverifyConfig?.autoLogin);
}

function renderApiDiagnostics() {
    const diagnostics = state.apiDiagnostics || [];
    const apiEnabled = Boolean(
        state.solverifyConfig?.hasApiKey
        && state.solverifyConfig?.autoLogin
    );
    const panel = $('apiDiagnosticPanel');
    panel.classList.toggle('hidden', !apiEnabled && !diagnostics.length);

    const latest = diagnostics[0] || null;
    const badge = $('apiDiagnosticBadge');
    const running = Boolean(state.job?.running && apiEnabled);
    badge.textContent = running
        ? 'Đang chạy'
        : latest ? latest.step : apiEnabled ? 'Chờ chạy' : 'Đã tắt';
    badge.className = `api-diagnostic-badge ${
        running ? 'running' : latest ? `diag-${latest.level || 'info'}` : ''
    }`;

    $('btnCopyApiDiagnostic').disabled = !diagnostics.length;
    const list = $('apiDiagnosticList');
    if (!diagnostics.length) {
        list.innerHTML = '<div class="api-diagnostic-empty">Chưa có dữ liệu. Bấm Chạy ở một tài khoản để xem từng bước API.</div>';
        return;
    }

    list.innerHTML = diagnostics.slice(0, 12).map(item => `
        <div class="api-diagnostic-entry diag-${escapeHtml(item.level || 'info')}">
            <span class="api-diagnostic-time">${escapeHtml(item.time)}</span>
            <span class="api-diagnostic-step">${escapeHtml(item.step)}</span>
            <span class="api-diagnostic-account">${escapeHtml(item.accountRef)}</span>
            <span class="api-diagnostic-message">${escapeHtml(item.message)}</span>
        </div>
    `).join('');
}

function buildApiDiagnosticReport() {
    const diagnostics = state.apiDiagnostics || [];
    const header = [
        'Tool XT Desktop v3.2.7',
        `Solverify API key: ${state.solverifyConfig?.hasApiKey ? 'đã cấu hình' : 'chưa cấu hình'}`,
        `Đăng nhập API tự động: ${state.solverifyConfig?.autoLogin ? 'đang bật' : 'đang tắt'}`,
        `Tác vụ: ${state.job?.running ? 'đang chạy' : 'đã dừng'}`,
        ''
    ];
    const entries = diagnostics.slice(0, 40).map(item => {
        return `[${item.time}] [${item.accountRef}] [${item.step}] ${item.message}`;
    });
    return [...header, ...entries].join('\n').slice(0, 8000);
}

function renderLogs() {
    const logs = state.logs || [];
    const container = $('logList');
    if (!logs.length) {
        container.innerHTML = '<div class="empty-row">Chưa có hoạt động.</div>';
        return;
    }
    container.innerHTML = logs.map(log => `
        <div class="log-entry log-${escapeHtml(log.level || 'info')}">
            <span class="log-time">${escapeHtml(log.time)}</span>
            <span class="log-message">${escapeHtml(log.message)}</span>
        </div>
    `).join('');
}

function updateProxyHint() {
    const protocol = $('proxyProtocol').value;
    const ipVersion = $('proxyIpVersion').value;
    const scheme = protocol === 'socks5' ? 'socks5' : 'http';
    if (ipVersion === 'ipv6') {
        $('proxyFormatHint').textContent =
            `[2001:db8::10]:1080\n[2001:db8::10]:1080:user:pass\n${scheme}://user:pass@[2001:db8::10]:1080`;
        $('proxyInput').placeholder = '[2001:db8::10]:1080\n[2001:db8::10]:1080:user:pass';
    } else {
        $('proxyFormatHint').textContent =
            `1.2.3.4:8080\n1.2.3.4:8080:user:pass\n${scheme}://user:pass@1.2.3.4:8080`;
        $('proxyInput').placeholder = '1.2.3.4:8080\n1.2.3.4:8080:user:pass';
    }
}

function openManualModal(account, result) {
    manualAccountId = account.id;
    $('manualTitle').textContent = `OTP · ${account.username}`;
    $('manualDescription').textContent = result?.prefill?.hasPassword
        ? `Cửa sổ NRO đã mở và đang tự điền tài khoản, mật khẩu. Hãy hoàn thành Turnstile rồi bấm ĐĂNG NHẬP NGAY; app sẽ tự mở Thông tin cá nhân và lưu cú pháp SMS. Bạn vẫn có thể nhập kết quả thủ công bên dưới. Server ${account.server}.`
        : `Cửa sổ NRO đã mở và đang tự điền tài khoản. Hãy nhập mật khẩu, hoàn thành Turnstile rồi bấm ĐĂNG NHẬP NGAY; app sẽ tự mở Thông tin cá nhân và lưu cú pháp SMS. Bạn vẫn có thể nhập kết quả thủ công bên dưới. Server ${account.server}.`;
    $('manualOtp').value = '';
    $('manualNote').value = '';
    $('manualModal').classList.remove('hidden');
    $('manualOtp').focus();
}

function closeManualModal() {
    manualAccountId = '';
    $('manualModal').classList.add('hidden');
}

async function saveManual(status) {
    if (!manualAccountId) return;
    const result = await action(() => api.saveManualResult({
        id: manualAccountId,
        status,
        otp: $('manualOtp').value.trim(),
        note: $('manualNote').value.trim()
    }), 'Đã lưu kết quả thủ công');
    if (result) closeManualModal();
}

function initNavigation() {
    const titles = {
        accounts: 'Quản lý tài khoản',
        proxies: 'Cấu hình proxy',
        solverify: 'Solverify CAPTCHA'
    };
    document.querySelectorAll('.nav-item').forEach(button => {
        button.addEventListener('click', () => {
            const page = button.dataset.page;
            document.querySelectorAll('.nav-item').forEach(item => item.classList.toggle('active', item === button));
            document.querySelectorAll('.page').forEach(item => item.classList.remove('active'));
            $(`page-${page}`).classList.add('active');
            $('pageTitle').textContent = titles[page];
        });
    });
}

function initAccountActions() {
    $('btnImportAccounts').addEventListener('click', async () => {
        const text = $('accountInput').value.trim();
        if (!text) return toast('Danh sách tài khoản trống', 'warning');
        const result = await action(() => api.importAccounts(text));
        if (!result) return;
        $('accountInput').value = '';
        toast(`Thêm ${result.added}, cập nhật ${result.updated}${result.errors.length ? `, lỗi ${result.errors.length}` : ''}`, result.errors.length ? 'warning' : 'success');
        if (result.errors.length) toast(result.errors.slice(0, 3).join(' · '), 'warning');
    });

    $('btnClearAccounts').addEventListener('click', async () => {
        if (!confirm('Xóa toàn bộ tài khoản?')) return;
        await action(() => api.clearAccounts(), 'Đã xóa toàn bộ tài khoản');
    });

    $('btnResetAccounts').addEventListener('click', async () => {
        if (!confirm(
            'Reset toàn bộ kết quả tài khoản về trạng thái ban đầu?\n\n'
            + 'Username, mật khẩu, server và proxy vẫn được giữ. '
            + 'Trạng thái, OTP, cú pháp SMS, ghi chú và thời gian sẽ bị xóa.'
        )) return;
        const result = await action(() => api.resetAccounts());
        if (result) toast(`Đã reset ${result.resetCount} tài khoản`, 'success');
    });

    $('searchAccount').addEventListener('input', event => {
        accountFilter = event.target.value;
        renderAccounts();
    });

    $('accountRows').addEventListener('click', async event => {
        const button = event.target.closest('button[data-action]');
        if (!button || button.disabled) return;
        const { action: actionName, id } = button.dataset;
        const account = state.accounts.find(item => item.id === id);
        if (!account) return;

        if (actionName === 'run') {
            await action(() => api.runSingle(id), `Đã bắt đầu ${account.username}`);
        } else if (actionName === 'copy-sms') {
            const result = await action(() => api.copyText(account.smsCommand));
            if (result) toast(`Đã sao chép: ${account.smsCommand}`, 'success');
        } else if (actionName === 'manual') {
            const result = await action(() => api.openManual(id));
            if (result) openManualModal(result.account || account, result);
        } else if (actionName === 'delete') {
            if (!confirm(`Xóa tài khoản ${account.username}?`)) return;
            await action(() => api.deleteAccount(id), 'Đã xóa tài khoản');
        }
    });

    $('btnRunRange').addEventListener('click', () => action(() => api.runRange({
        from: Number($('runFrom').value),
        to: Number($('runTo').value),
        concurrency: Number($('runConcurrency').value),
        delayMs: Number($('runDelay').value)
    }), 'Đã bắt đầu chạy khoảng'));

    $('btnRunAll').addEventListener('click', async () => {
        if (!confirm('Chạy toàn bộ tài khoản đang chờ hoặc thất bại?')) return;
        await action(() => api.runAll({
            concurrency: Number($('runConcurrency').value),
            delayMs: Number($('runDelay').value)
        }), 'Đã bắt đầu chạy toàn bộ');
    });

    $('btnCancelRun').addEventListener('click', async () => {
        if (!confirm('Dừng tác vụ đang chạy?')) return;
        await action(() => api.cancelRun(), 'Đã gửi yêu cầu dừng');
    });

    $('btnExportExcel').addEventListener('click', async () => {
        const result = await action(() => api.exportExcel('all'));
        if (result && !result.canceled) toast(`Đã lưu: ${result.filePath}`, 'success');
    });
    $('btnExportTxt').addEventListener('click', async () => {
        const result = await action(() => api.exportTxt('all', 'full'));
        if (result && !result.canceled) toast(`Đã lưu: ${result.filePath}`, 'success');
    });
    $('btnExportOtp').addEventListener('click', async () => {
        const result = await action(() => api.exportTxt('success_only', 'otp_only'));
        if (result && !result.canceled) toast(`Đã lưu: ${result.filePath}`, 'success');
    });
    $('btnExportSms').addEventListener('click', async () => {
        const result = await action(() => api.exportTxt('success_only', 'sms_only'));
        if (result && !result.canceled) toast(`Đã lưu: ${result.filePath}`, 'success');
    });
}

function initProxyActions() {
    $('proxyProtocol').addEventListener('change', updateProxyHint);
    $('proxyIpVersion').addEventListener('change', updateProxyHint);

    $('btnImportProxies').addEventListener('click', async () => {
        const textData = $('proxyInput').value.trim();
        if (!textData) return toast('Danh sách proxy trống', 'warning');
        const result = await action(() => api.importProxies({
            textData,
            mode: $('proxyMode').value,
            protocol: $('proxyProtocol').value,
            ipVersion: $('proxyIpVersion').value
        }));
        if (!result) return;
        $('proxyInput').value = '';
        toast(`Đã thêm ${result.added} proxy; tổng ${result.total}`, result.errors.length ? 'warning' : 'success');
        if (result.errors.length) toast(result.errors.slice(0, 3).join(' · '), 'warning');
    });

    $('btnAssignProxies').addEventListener('click', () => action(() => api.assignProxies(), 'Đã gán lại proxy'));
    $('btnClearProxies').addEventListener('click', async () => {
        if (!confirm('Xóa toàn bộ proxy và bỏ gán khỏi tài khoản?')) return;
        await action(() => api.clearProxies(), 'Đã xóa proxy');
    });
    $('proxyList').addEventListener('click', async event => {
        const button = event.target.closest('.proxy-test');
        if (!button) return;
        button.disabled = true;
        button.textContent = 'Đang thử...';
        const result = await action(() => api.testProxy(button.dataset.id));
        if (result) toast(`Proxy hoạt động · IP ra ${result.exitIp} (${result.exitIpVersion.toUpperCase()})`, 'success');
        button.disabled = false;
        button.textContent = 'Kiểm tra';
    });
}

function initSolverActions() {
    $('solverAutoLogin').addEventListener('change', async event => {
        const enabled = event.target.checked;
        const result = await action(
            () => api.saveSolverifyAutoLogin(enabled),
            enabled ? 'Đã bật đăng nhập API tự động' : 'Đã dùng lại cửa sổ trình duyệt'
        );
        if (!result) renderSolver();
    });

    $('btnSaveSolver').addEventListener('click', async () => {
        const key = $('solverKey').value.trim();
        if (!key) return toast('Hãy nhập API key mới', 'warning');
        const result = await action(() => api.saveSolverifyKey(key), 'Đã lưu API key');
        if (result) $('solverKey').value = '';
    });
    $('btnClearSolver').addEventListener('click', async () => {
        if (!confirm('Xóa API key Solverify đã lưu?')) return;
        const result = await action(() => api.saveSolverifyKey(''), 'Đã xóa API key');
        if (result) $('solverKey').value = '';
    });
    $('btnTestSolver').addEventListener('click', async () => {
        $('solverResult').classList.remove('hidden');
        $('solverResult').textContent = 'Đang kiểm tra kết nối...';
        const result = await action(() => api.testSolverify());
        $('solverResult').textContent = result
            ? `Kết nối thành công. Số dư: ${result.balance}`
            : 'Kiểm tra thất bại. Xem thông báo lỗi.';
    });
    $('btnCopyApiDiagnostic').addEventListener('click', async () => {
        const report = buildApiDiagnosticReport();
        if (!(state.apiDiagnostics || []).length) {
            return toast('Chưa có chẩn đoán API để sao chép', 'warning');
        }
        const result = await action(() => api.copyText(report));
        if (result) toast('Đã sao chép báo cáo chẩn đoán API', 'success');
    });
    $('btnClearApiDiagnostic').addEventListener('click', () => {
        action(() => api.clearApiDiagnostics());
    });
}

function initModal() {
    $('btnCloseModal').addEventListener('click', closeManualModal);
    $('manualModal').addEventListener('click', event => {
        if (event.target === $('manualModal')) closeManualModal();
    });
    $('btnManualSuccess').addEventListener('click', () => saveManual('SUCCESS'));
    $('btnManualNoOtp').addEventListener('click', () => saveManual('NO_OTP'));
    $('btnManualFailed').addEventListener('click', () => saveManual('FAILED'));
}

document.addEventListener('DOMContentLoaded', async () => {
    initNavigation();
    initAccountActions();
    initProxyActions();
    initSolverActions();
    initModal();
    updateProxyHint();
    $('btnClearLogs').addEventListener('click', () => action(() => api.clearLogs()));
    api.onState(applyState);

    const initialState = await action(() => api.getState());
    if (initialState) applyState(initialState);
});
