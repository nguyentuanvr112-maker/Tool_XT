/**
 * SolverifyService – Giải captcha qua API chính thức của https://solver.solverify.net
 *
 * Hỗ trợ:
 *   - OCR Image Captcha (type: "ocr") – giải ảnh captcha thông thường
 *   - Cloudflare Turnstile (type: "turnstile") – giải Turnstile widget
 *
 * API flow (create-and-poll):
 *   1. POST /createTask  → { clientKey, task: { type, ...params } }
 *      Response: { errorId: 0, taskId: "UUID" }
 *   2. POST /getTaskResult với { clientKey, taskId }
 *      Response: { errorId: 0, status: "completed", solution: { value: "..." } }
 *   3. Trả về solution.value (mã captcha / token đã giải)
 */

const axios = require('axios');

const SOLVER_BASE = 'https://solver.solverify.net';

class SolverifyService {
    /**
     * @param {string} apiKey  clientKey của tài khoản Solverify
     * @param {string} apiHost Domain API (mặc định: https://solver.solverify.net)
     */
    constructor(apiKey, apiHost = SOLVER_BASE) {
        this.apiKey  = apiKey;
        this.apiHost = (apiHost || SOLVER_BASE).replace(/\/+$/, '');
    }

    /**
     * Giải CAPTCHA từ ảnh Base64.
     * @param {string} base64Image  Chuỗi Base64 (có thể kèm prefix data:image/...)
     * @returns {Promise<string>}   Văn bản mã captcha đã giải
     */
    async solveImageCaptcha(base64Image) {
        if (!this.apiKey) throw new Error('Chưa cấu hình API Key Solverify');

        // Bỏ prefix data URI nếu có
        const cleanBase64 = base64Image.replace(/^data:image\/\w+;base64,/, '');

        // 1. Tạo task
        const taskId = await this._createTask(cleanBase64);

        // 2. Poll kết quả
        return await this._pollResult(taskId);
    }

    /**
     * POST /createTask → trả về taskId
     */
    async _createTask(cleanBase64) {
        const resp = await axios.post(`${this.apiHost}/createTask`, {
            clientKey: this.apiKey,
            task: {
                type:   'ocr',
                base64: cleanBase64
            }
        }, {
            headers:  { 'Content-Type': 'application/json' },
            timeout:  20000
        });

        const data = resp.data;
        if (data.errorId !== 0) {
            throw new Error(`Solverify createTask lỗi ${data.errorId}: ${data.errorDescription || data.errorCode || ''}`);
        }
        if (!data.taskId) {
            throw new Error('Solverify không trả về taskId');
        }
        return data.taskId;
    }

    /**
     * Polling POST /getTaskResult cho đến khi status = "completed"
     */
    async _pollResult(taskId, maxAttempts = 25, intervalMs = 2500) {
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            await new Promise(r => setTimeout(r, intervalMs));

            const resp = await axios.post(`${this.apiHost}/getTaskResult`, {
                clientKey: this.apiKey,
                taskId
            }, {
                headers: { 'Content-Type': 'application/json' },
                timeout: 12000
            });

            const data = resp.data;

            if (data.errorId !== 0) {
                throw new Error(`Solverify getTaskResult lỗi ${data.errorId}: ${data.errorDescription || data.errorCode || ''}`);
            }

            if (data.status === 'completed') {
                const value = data.solution?.value;
                if (!value) throw new Error('Solverify trả về completed nhưng solution.value trống');
                return value;
            }

            if (data.status === 'failed') {
                throw new Error(`Solverify task thất bại: ${data.errorDescription || data.errorCode || 'unknown'}`);
            }

            // status = "processing" → tiếp tục chờ
        }

        throw new Error(`Solverify timeout sau ${maxAttempts} lần poll (khoảng ${maxAttempts * intervalMs / 1000}s)`);
    }

    /**
     * Giải Cloudflare Turnstile captcha.
     * @param {string} websiteURL   URL đầy đủ của trang có Turnstile widget
     * @param {string} websiteKey   data-sitekey của Turnstile widget
     * @param {Object} [proxy]      Proxy tùy chọn { type, address, port, login, password }
     * @returns {Promise<string>}   Token Turnstile (cf-turnstile-response)
     */
    async solveTurnstile(websiteURL, websiteKey, proxy = null) {
        if (!this.apiKey) throw new Error('Chưa cấu hình API Key Solverify');

        const task = {
            type:       'turnstile',
            websiteURL,
            websiteKey
        };

        // Gắn proxy nếu có
        if (proxy && proxy.address && proxy.port) {
            task.proxyType    = proxy.type    || 'http';
            task.proxyAddress = proxy.address;
            task.proxyPort    = String(proxy.port);
            if (proxy.login)    task.proxyLogin    = proxy.login;
            if (proxy.password) task.proxyPassword = proxy.password;
        }

        const taskId = await this._createTurnstileTask(task);
        // Turnstile có thể mất đến 130 giây
        return await this._pollResult(taskId, 52, 2500);
    }

    /**
     * POST /createTask cho Turnstile → trả về taskId
     */
    async _createTurnstileTask(task) {
        const resp = await axios.post(`${this.apiHost}/createTask`, {
            clientKey: this.apiKey,
            task
        }, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 20000
        });

        const data = resp.data;
        if (data.errorId !== 0) {
            throw new Error(`Solverify createTask (Turnstile) lỗi ${data.errorId}: ${data.errorDescription || data.errorCode || ''}`);
        }
        if (!data.taskId) {
            throw new Error('Solverify không trả về taskId (Turnstile)');
        }
        return data.taskId;
    }

    /**
     * Kiểm tra số dư tài khoản.
     * POST /getBalance → { balance: "..." }
     */
    async getBalance() {
        const resp = await axios.post(`${this.apiHost}/getBalance`, {
            clientKey: this.apiKey
        }, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 8000
        });

        const data = resp.data;
        if (data.errorId !== 0) {
            throw new Error(`Solverify getBalance lỗi ${data.errorId}: ${data.errorDescription || ''}`);
        }
        return data.balance ?? data.balance_usd ?? JSON.stringify(data);
    }
}

module.exports = SolverifyService;
