/**
 * PersistService – Lưu và khôi phục trạng thái ứng dụng vào disk (data/state.json).
 * Dữ liệu lưu gồm: accounts (có password), proxies, solverifyConfig.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

/** Đảm bảo thư mục data/ tồn tại */
function ensureDataDir() {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
}

/**
 * Đọc toàn bộ state từ disk.
 * @returns {{ accounts: Array, proxies: Array, solverifyConfig: Object }}
 */
function loadState() {
    ensureDataDir();
    try {
        if (fs.existsSync(STATE_FILE)) {
            const raw = fs.readFileSync(STATE_FILE, 'utf8');
            const parsed = JSON.parse(raw);
            return {
                accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
                proxies: Array.isArray(parsed.proxies) ? parsed.proxies : [],
                solverifyConfig: parsed.solverifyConfig || { apiKey: '', apiHost: 'https://solverify.net' }
            };
        }
    } catch (err) {
        console.warn('[PersistService] Không đọc được state.json, dùng state rỗng:', err.message);
    }
    return {
        accounts: [],
        proxies: [],
        solverifyConfig: { apiKey: '', apiHost: 'https://solverify.net' }
    };
}

/**
 * Ghi state hiện tại xuống disk.
 * Gọi sau mỗi thao tác thay đổi dữ liệu.
 * @param {{ accounts: Array, proxies: Array, solverifyConfig: Object }} state
 */
function saveState(state) {
    ensureDataDir();
    try {
        const payload = {
            accounts: state.accounts || [],
            proxies: state.proxies || [],
            solverifyConfig: state.solverifyConfig || {}
        };
        fs.writeFileSync(STATE_FILE, JSON.stringify(payload, null, 2), 'utf8');
    } catch (err) {
        console.error('[PersistService] Không ghi được state.json:', err.message);
    }
}

module.exports = { loadState, saveState };
