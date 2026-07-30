/* ══════════════════════════════════════════════════════
   NRO Verification Tool – Frontend App.js v2.1
   - Tab: Tài khoản / Cài đặt (Proxy + Solverify gộp)
   - Run range: from/to/concurrency/delay
   - SSE real-time update
══════════════════════════════════════════════════════ */

'use strict';

// ─── State ────────────────────────────────────────────
let accounts  = [];
let proxies   = [];
let solverifyConfig = {};
let modalAccountId  = null;
let filterText = '';

// ─── DOM refs ─────────────────────────────────────────
const $ = id => document.getElementById(id);

// ─── Init ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    initTabs();
    initOptBtns();
    initEventListeners();
    connectSSE();
    fetchStatus();
});

// ─── Tabs ─────────────────────────────────────────────
function initTabs() {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
            btn.classList.add('active');
            document.getElementById(btn.dataset.tab).classList.add('active');
        });
    });
}

function initOptBtns() {
    document.querySelectorAll('.opt-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.opt-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.opt-panel').forEach(p => p.classList.remove('active'));
            btn.classList.add('active');
            document.getElementById(btn.dataset.opt).classList.add('active');
        });
    });
}

// ─── SSE ──────────────────────────────────────────────
function connectSSE() {
    const es = new EventSource('/api/events');
    es.onmessage = ({ data }) => {
        try {
            const { type, data: payload } = JSON.parse(data);
            switch (type) {
                case 'ACCOUNTS_UPDATE':
                    accounts = payload;
                    renderTable();
                    break;
                case 'ACCOUNT_SINGLE_UPDATE':
                    updateSingleAccount(payload);
                    break;
                case 'PROXIES_UPDATE':
                    proxies = payload;
                    renderProxyList();
                    break;
                case 'STATS':
                    renderStats(payload);
                    break;
                case 'LOG':
                    prependLog(payload);
                    break;
                case 'LOGS_CLEARED':
                    $('logContainer').innerHTML = '';
                    break;
            }
        } catch (e) { /* ignore */ }
    };
    es.onerror = () => setTimeout(connectSSE, 3000);
}

function updateSingleAccount(acc) {
    const idx = accounts.findIndex(a => a.id === acc.id);
    if (idx >= 0) accounts[idx] = acc;
    else accounts.push(acc);
    renderTable();
}

// ─── Fetch initial status ──────────────────────────────
async function fetchStatus() {
    try {
        const data = await apiFetch('/api/status');
        accounts        = data.accounts || [];
        proxies         = data.proxies  || [];
        solverifyConfig = data.solverifyConfig || {};
        renderStats(data.stats);
        renderTable();
        renderProxyList();
        // Populate solverify host field
        if (solverifyConfig.apiHost) {
            $('solverifyHost').value = solverifyConfig.apiHost;
        }
        // Render logs
        const logCtn = $('logContainer');
        logCtn.innerHTML = '';
        (data.logs || []).reverse().forEach(l => appendLogEntry(l));
    } catch (e) {
        console.error('fetchStatus error:', e);
    }
}

// ─── Stats ────────────────────────────────────────────
function renderStats(stats) {
    if (!stats) return;
    $('statTotal').textContent   = stats.total   || 0;
    $('statPending').textContent = stats.pending || 0;
    $('statRunning').textContent = stats.running || 0;
    $('statManual').textContent  = stats.manual  || 0;
    $('statSuccess').textContent = stats.success || 0;
    $('statFailed').textContent  = stats.failed  || 0;
}

// ─── Table ────────────────────────────────────────────
function renderTable() {
    const tbody = $('accountsTbody');
    const q     = filterText.toLowerCase();
    const filtered = q ? accounts.filter(a => a.username.toLowerCase().includes(q)) : accounts;

    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" class="empty-msg">${
            accounts.length === 0
                ? 'Chưa có tài khoản nào. Hãy nhập danh sách ở trên.'
                : 'Không tìm thấy tài khoản phù hợp.'
        }</td></tr>`;
        return;
    }

    tbody.innerHTML = filtered.map((acc, i) => {
        const globalIdx = accounts.indexOf(acc) + 1; // 1-based global STT
        const displayIdx = globalIdx || (i + 1);
        const hasPass = acc.hasPassword;
        const badge   = `<span class="badge badge-${acc.status}">${statusLabel(acc.status)}</span>`;
        const proxyStr = acc.proxy
            ? `<span class="proxy-cell" title="${esc(acc.proxy)}">${esc(shortenProxy(acc.proxy))}</span>`
            : '<span style="color:var(--text-muted)">—</span>';

        return `<tr>
            <td class="stt-cell">${displayIdx}</td>
            <td><strong>${esc(acc.username)}</strong></td>
            <td style="text-align:center">${esc(acc.server)}</td>
            <td class="col-proxy">${proxyStr}</td>
            <td>${badge}</td>
            <td><code>${esc(acc.otp || '-')}</code></td>
            <td class="col-msg">${esc(acc.message || '')}</td>
            <td>${esc(acc.timestamp || '-')}</td>
            <td>
                <div class="row-acts">
                    ${hasPass
                        ? `<button class="act-btn auto" onclick="runSingle('${acc.id}')">▶</button>`
                        : ''}
                    <button class="act-btn open" onclick="openManual('${acc.id}')">🔗</button>
                    <button class="act-btn del"  onclick="deleteAccount('${acc.id}')">🗑</button>
                </div>
            </td>
        </tr>`;
    }).join('');
}

function statusLabel(s) {
    const MAP = {
        PENDING:      'Chờ',
        AUTO_RUNNING: '⚡ Đang chạy',
        MANUAL:       'Thủ công',
        SUCCESS:      '✓ Thành công',
        FAILED:       '✗ Thất bại'
    };
    return MAP[s] || s;
}

function shortenProxy(p) {
    try {
        const u = new URL(p);
        return `${u.hostname}:${u.port}`;
    } catch (_) {
        return p.length > 22 ? p.slice(0, 22) + '…' : p;
    }
}

function esc(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// ─── Proxy list ───────────────────────────────────────
function renderProxyList() {
    const wrap = $('proxyListWrap');
    $('proxyCount').textContent = `${proxies.length} proxy`;
    if (proxies.length === 0) {
        wrap.innerHTML = '<div class="empty-msg">Chưa có proxy nào.</div>';
        return;
    }
    wrap.innerHTML = proxies.map(p =>
        `<div class="proxy-item">${esc(p)}</div>`
    ).join('');
}

// ─── Logs ─────────────────────────────────────────────
function prependLog(log) {
    const ctn = $('logContainer');
    const el  = buildLogEl(log);
    ctn.insertBefore(el, ctn.firstChild);
    while (ctn.children.length > 200) ctn.removeChild(ctn.lastChild);
}

function appendLogEntry(log) {
    $('logContainer').appendChild(buildLogEl(log));
}

function buildLogEl(log) {
    const div = document.createElement('div');
    div.className = `log-entry log-${log.level || 'info'}`;
    div.innerHTML = `<span class="log-time">${esc(log.time)}</span><span class="log-msg">${esc(log.message)}</span>`;
    return div;
}

// ─── Account Actions ──────────────────────────────────
async function runSingle(id) {
    try {
        const data = await apiFetch(`/api/accounts/${id}/run`, 'POST');
        if (!data.success) toast(data.message, 'error');
    } catch (e) { toast(e.message, 'error'); }
}

async function openManual(id) {
    const acc = accounts.find(a => a.id === id);
    if (!acc) return;
    modalAccountId = id;
    $('modalTitle').textContent = `Đăng nhập thủ công: ${acc.username}`;
    $('modalDesc').textContent  = `SV ${acc.server} — Nhập OTP sau khi đăng nhập:`;
    $('otpInput').value = '';
    $('otpModal').classList.remove('hidden');

    try {
        await apiFetch(`/api/accounts/${id}/opened`, 'POST');
    } catch (e) { /* ignore */ }
}

async function deleteAccount(id) {
    if (!confirm('Xóa tài khoản này?')) return;
    try {
        await apiFetch(`/api/accounts/${id}`, 'DELETE');
        accounts = accounts.filter(a => a.id !== id);
        renderTable();
    } catch (e) { toast(e.message, 'error'); }
}

// ─── Event Listeners ──────────────────────────────────
function initEventListeners() {
    // Import accounts
    $('btnImport').addEventListener('click', async () => {
        const text = $('importTextarea').value.trim();
        if (!text) return toast('Vui lòng nhập danh sách tài khoản', 'error');
        try {
            const data = await apiFetch('/api/accounts/import', 'POST', { textData: text });
            if (data.success) {
                toast(`✅ Nhập thành công: ${data.importedCount} tài khoản${data.ignoredCount > 0 ? `, bỏ qua ${data.ignoredCount}` : ''}`);
                $('importTextarea').value = '';
                await fetchStatus();
            } else toast(data.message, 'error');
        } catch (e) { toast(e.message, 'error'); }
    });

    // Clear accounts
    $('btnClear').addEventListener('click', async () => {
        if (!confirm('Xóa toàn bộ danh sách tài khoản?')) return;
        try {
            await apiFetch('/api/accounts/clear', 'POST');
            accounts = [];
            renderTable();
            toast('Đã xóa toàn bộ tài khoản', 'warning');
        } catch (e) { toast(e.message, 'error'); }
    });

    // Run range
    $('btnRunRange').addEventListener('click', async () => {
        const from        = parseInt($('runFrom').value)        || 1;
        const to          = parseInt($('runTo').value)          || 999;
        const concurrency = parseInt($('runConcurrency').value) || 1;
        const delay       = parseInt($('runDelay').value)       || 500;

        setRunStatus(`⏳ Đang chạy #${from}→#${to}, ${concurrency} luồng...`, 'info');
        try {
            const data = await apiFetch('/api/accounts/run-range', 'POST', { from, to, concurrency, delay });
            if (data.success) {
                setRunStatus(`✅ Đã bắt đầu ${data.queued} tài khoản (#${data.from}→#${data.to}, ${data.concurrency} luồng)`, 'success');
            } else {
                setRunStatus(`❌ ${data.message}`, 'error');
            }
        } catch (e) { setRunStatus(`❌ ${e.message}`, 'error'); }
    });

    // Run all
    $('btnRunAll').addEventListener('click', async () => {
        const concurrency = parseInt($('runConcurrency').value) || 1;
        if (!confirm(`Chạy tất cả tài khoản PENDING/FAILED với ${concurrency} luồng?`)) return;
        setRunStatus(`⏳ Đang xếp hàng toàn bộ...`, 'info');
        try {
            const data = await apiFetch('/api/accounts/run-all', 'POST', { concurrency });
            if (data.success) {
                setRunStatus(`✅ Đã bắt đầu ${data.queued} tài khoản`, 'success');
            } else {
                setRunStatus(`❌ ${data.message}`, 'error');
            }
        } catch (e) { setRunStatus(`❌ ${e.message}`, 'error'); }
    });

    // Search
    $('searchInput').addEventListener('input', e => {
        filterText = e.target.value;
        renderTable();
    });

    // Export
    $('btnExportExcel').addEventListener('click', () => { window.open('/api/export/excel'); });
    $('btnExportTxt').addEventListener('click', () => { window.open('/api/export/txt'); });
    $('btnExportOtp').addEventListener('click', () => { window.open('/api/export/txt?filter=success_only&format=otp_only'); });

    // Clear logs
    $('btnClearLogs').addEventListener('click', async () => {
        await apiFetch('/api/logs/clear', 'POST');
        $('logContainer').innerHTML = '';
    });

    // Proxy import
    $('btnProxyImport').addEventListener('click', async () => {
        const text = $('proxyTextarea').value.trim();
        if (!text) return toast('Vui lòng nhập danh sách proxy', 'error');
        const mode = document.querySelector('input[name="proxyMode"]:checked').value;
        try {
            const data = await apiFetch('/api/proxies/import', 'POST', { textData: text, mode });
            if (data.success) {
                toast(`✅ ${data.added} proxy đã lưu. Tổng: ${data.total}${data.invalid > 0 ? ` (bỏ qua ${data.invalid})` : ''}`);
                $('proxyTextarea').value = '';
                await fetchStatus();
            } else toast(data.message, 'error');
        } catch (e) { toast(e.message, 'error'); }
    });

    // Proxy assign
    $('btnProxyAssign').addEventListener('click', async () => {
        try {
            const data = await apiFetch('/api/proxies/assign', 'POST');
            if (data.success) toast('✅ Đã gán lại proxy round-robin');
        } catch (e) { toast(e.message, 'error'); }
    });

    // Proxy clear
    $('btnProxyClear').addEventListener('click', async () => {
        if (!confirm('Xóa toàn bộ proxy?')) return;
        try {
            await apiFetch('/api/proxies/clear', 'POST');
            proxies = [];
            renderProxyList();
            toast('Đã xóa toàn bộ proxy', 'warning');
        } catch (e) { toast(e.message, 'error'); }
    });

    // Solverify save
    $('btnSolverifySave').addEventListener('click', async () => {
        const apiKey  = $('solverifyKey').value.trim();
        const apiHost = $('solverifyHost').value.trim() || 'https://solver.solverify.net';
        if (!apiKey) return toast('Vui lòng nhập API Key', 'error');
        try {
            const data = await apiFetch('/api/solverify/config', 'POST', { apiKey, apiHost });
            if (data.success) toast('✅ Đã lưu cấu hình Solverify');
            else toast(data.message, 'error');
        } catch (e) { toast(e.message, 'error'); }
    });

    // Solverify test
    $('btnSolverifyTest').addEventListener('click', async () => {
        const apiKey  = $('solverifyKey').value.trim();
        const apiHost = $('solverifyHost').value.trim() || 'https://solver.solverify.net';

        // Save first if key provided
        if (apiKey) {
            await apiFetch('/api/solverify/config', 'POST', { apiKey, apiHost }).catch(() => {});
        }

        const el = $('solverifyStatus');
        el.textContent = '⏳ Đang kiểm tra kết nối...';
        el.className = 'solver-status info';
        el.classList.remove('hidden');

        try {
            const data = await apiFetch('/api/solverify/test', 'POST');
            el.textContent = data.message || (data.success ? 'Kết nối thành công!' : 'Thất bại');
            el.className = `solver-status ${data.success ? 'success' : 'error'}`;
        } catch (e) {
            el.textContent = `❌ ${e.message}`;
            el.className = 'solver-status error';
        }
    });

    // Modal
    $('modalClose').addEventListener('click',  closeModal);
    $('modalCancel').addEventListener('click', closeModal);
    $('modalSuccess').addEventListener('click', async () => {
        const otp = $('otpInput').value.trim();
        if (!otp) return toast('Vui lòng nhập mã OTP', 'error');
        await submitOtp('SUCCESS', otp);
    });
    $('modalFailed').addEventListener('click', async () => {
        await submitOtp('FAILED', '');
    });

    // Close modal on overlay click
    $('otpModal').addEventListener('click', e => {
        if (e.target === $('otpModal')) closeModal();
    });
}

function setRunStatus(msg, type) {
    const el = $('runStatus');
    el.textContent = msg;
    el.className = `run-status ${type}`;
    el.classList.remove('hidden');
}

function closeModal() {
    $('otpModal').classList.add('hidden');
    modalAccountId = null;
}

async function submitOtp(status, otp) {
    if (!modalAccountId) return;
    try {
        const data = await apiFetch(`/api/accounts/${modalAccountId}/result`, 'POST', { status, otp });
        if (data.success) {
            toast(status === 'SUCCESS' ? '✅ Đã lưu OTP' : 'Đã đánh dấu không có mã');
            closeModal();
        } else toast(data.message, 'error');
    } catch (e) { toast(e.message, 'error'); }
}

// ─── API helper ───────────────────────────────────────
async function apiFetch(url, method = 'GET', body = null) {
    const opts = {
        method,
        headers: { 'Content-Type': 'application/json' }
    };
    if (body) opts.body = JSON.stringify(body);
    const res  = await fetch(url, opts);
    const data = await res.json();
    if (!res.ok && !data.message) throw new Error(`HTTP ${res.status}`);
    return data;
}

// ─── Toast ────────────────────────────────────────────
function toast(msg, type = 'info') {
    const el = document.createElement('div');
    el.style.cssText = `
        position:fixed; bottom:20px; right:20px; z-index:9999;
        padding:10px 18px; border-radius:8px; font-size:.82rem; font-weight:600;
        color:#fff; max-width:340px; word-break:break-word;
        animation: toastIn .25s ease;
        background: ${type === 'error' ? '#e74c3c' : type === 'warning' ? '#f39c12' : '#2ecc71'};
        box-shadow: 0 4px 20px rgba(0,0,0,.4);
    `;
    el.textContent = msg;

    const style = document.createElement('style');
    style.textContent = '@keyframes toastIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}';
    document.head.appendChild(style);
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
}
