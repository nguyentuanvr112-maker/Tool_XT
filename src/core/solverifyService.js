'use strict';

const axios = require('axios');
const { SOLVERIFY_API_HOST } = require('./constants');

function throwIfAborted(signal) {
    if (signal?.aborted) {
        const error = new Error('Đã hủy tác vụ');
        error.code = 'ERR_CANCELED';
        throw error;
    }
}

class SolverifyService {
    constructor(apiKey) {
        this.apiKey = String(apiKey || '').trim();
        this.apiHost = SOLVERIFY_API_HOST;
    }

    async solveImageCaptcha(base64Image, signal) {
        if (!this.apiKey) throw new Error('Chưa cấu hình API Key Solverify');
        throwIfAborted(signal);

        const cleanBase64 = String(base64Image || '').replace(/^data:image\/[\w.+-]+;base64,/, '');
        if (!cleanBase64) throw new Error('Ảnh CAPTCHA trống');
        if (cleanBase64.length > 5_242_880) {
            throw new Error('Ảnh CAPTCHA vượt giới hạn 5.242.880 ký tự Base64');
        }

        const taskId = await this.#createOcrTask(cleanBase64, signal);
        return this.#pollResult(taskId, 45_000, signal);
    }

    async #createOcrTask(cleanBase64, signal) {
        const response = await axios.post(`${this.apiHost}/createTask`, {
            clientKey: this.apiKey,
            task: {
                type: 'ocr',
                base64: cleanBase64
            }
        }, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 20000,
            signal
        });

        const data = response.data || {};
        if (data.errorId !== 0) {
            throw new Error(`Solverify createTask: ${data.errorDescription || data.errorCode || `lỗi ${data.errorId}`}`);
        }
        if (!data.taskId) throw new Error('Solverify không trả về taskId');
        return data.taskId;
    }

    /**
     * Giải Cloudflare Turnstile widget qua Solverify API.
     * @param {string} websiteURL  URL đầy đủ của trang có Turnstile widget
     * @param {string} websiteKey  data-sitekey của Turnstile (tìm trong HTML trang)
     * @param {AbortSignal} [signal]  Tín hiệu hủy tác vụ
     * @returns {Promise<string>}  Token cf-turnstile-response để POST vào form đăng nhập
     */
    async solveTurnstile(websiteURL, websiteKey, signal) {
        if (!this.apiKey) throw new Error('Chưa cấu hình API Key Solverify');
        throwIfAborted(signal);
        if (!websiteURL) throw new Error('solveTurnstile: websiteURL không được để trống');
        if (!websiteKey) throw new Error('solveTurnstile: websiteKey không được để trống');

        const taskId = await this.#createTurnstileTask(websiteURL, websiteKey, signal);
        // Turnstile có thể chạy đến 130 giây theo tài liệu Solverify
        return this.#pollResult(taskId, 130_000, signal);
    }

    async #createTurnstileTask(websiteURL, websiteKey, signal) {
        const response = await axios.post(`${this.apiHost}/createTask`, {
            clientKey: this.apiKey,
            task: {
                type: 'turnstile',
                websiteURL,
                websiteKey
            }
        }, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 20000,
            signal
        });

        const data = response.data || {};
        if (data.errorId !== 0) {
            throw new Error(`Solverify createTask (Turnstile): ${data.errorDescription || data.errorCode || `lỗi ${data.errorId}`}`);
        }
        if (!data.taskId) throw new Error('Solverify không trả về taskId (Turnstile)');
        return data.taskId;
    }

    async #pollResult(taskId, deadlineMs, signal) {
        const deadline = Date.now() + deadlineMs;
        while (Date.now() < deadline) {
            await this.#delay(2000, signal);
            const response = await axios.post(`${this.apiHost}/getTaskResult`, {
                clientKey: this.apiKey,
                taskId
            }, {
                headers: { 'Content-Type': 'application/json' },
                timeout: 12000,
                signal
            });

            const data = response.data || {};
            if (data.errorId !== 0) {
                throw new Error(`Solverify getTaskResult: ${data.errorDescription || data.errorCode || `lỗi ${data.errorId}`}`);
            }
            if (data.status === 'completed') {
                const value = String(data.solution?.value || '').trim();
                if (!value) throw new Error('Solverify trả về kết quả trống');
                return value;
            }
            if (data.status === 'failed') {
                throw new Error(`Solverify task thất bại: ${data.errorDescription || data.errorCode || 'unknown'}`);
            }
            if (!['pending', 'processing'].includes(data.status)) {
                throw new Error(`Trạng thái Solverify không hợp lệ: ${data.status || 'trống'}`);
            }
        }
        throw new Error(`Solverify quá thời gian chờ ${Math.round(deadlineMs / 1000)} giây`);
    }

    async getBalance(signal) {
        if (!this.apiKey) throw new Error('Chưa cấu hình API Key Solverify');
        const response = await axios.post(`${this.apiHost}/getBalance`, {
            clientKey: this.apiKey
        }, {
            headers: { 'Content-Type': 'application/json' },
            timeout: 10000,
            signal
        });

        const data = response.data || {};
        if (data.errorId !== 0) {
            throw new Error(`Solverify getBalance: ${data.errorDescription || data.errorCode || `lỗi ${data.errorId}`}`);
        }
        return data.balance ?? data.balance_usd ?? '-';
    }

    #delay(ms, signal) {
        return new Promise((resolve, reject) => {
            const finish = () => {
                signal?.removeEventListener('abort', abort);
                resolve();
            };
            const abort = () => {
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
                const error = new Error('Đã hủy tác vụ');
                error.code = 'ERR_CANCELED';
                reject(error);
            };
            const timer = setTimeout(finish, ms);
            if (!signal) return;
            signal.addEventListener('abort', abort, { once: true });
        });
    }
}

module.exports = SolverifyService;
