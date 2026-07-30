'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SOLVERIFY_API_HOST } = require('./constants');

function createDefaultState() {
    return {
        accounts: [],
        proxies: [],
        solverifyConfig: {
            apiKey: '',
            apiHost: SOLVERIFY_API_HOST,
            autoLogin: false
        }
    };
}

function normalizeState(value) {
    const source = value && typeof value === 'object' ? value : {};
    return {
        accounts: Array.isArray(source.accounts)
            ? source.accounts.map(account => ({
                ...account,
                smsCommand: typeof account?.smsCommand === 'string' ? account.smsCommand : '',
                smsDestination: typeof account?.smsDestination === 'string' ? account.smsDestination : ''
            }))
            : [],
        proxies: Array.isArray(source.proxies) ? source.proxies : [],
        solverifyConfig: {
            apiKey: typeof source.solverifyConfig?.apiKey === 'string'
                ? source.solverifyConfig.apiKey
                : '',
            apiHost: SOLVERIFY_API_HOST,
            autoLogin: Boolean(source.solverifyConfig?.autoLogin)
        }
    };
}

class SecureStateStore {
    constructor({ filePath, safeStorage }) {
        this.filePath = filePath;
        this.backupPath = `${filePath}.bak`;
        this.tempPath = `${filePath}.tmp`;
        this.safeStorage = safeStorage;
    }

    isEncryptionAvailable() {
        return Boolean(
            this.safeStorage
            && typeof this.safeStorage.isEncryptionAvailable === 'function'
            && this.safeStorage.isEncryptionAvailable()
        );
    }

    load() {
        const primary = this.#tryRead(this.filePath);
        if (primary.ok) return primary.state;

        const backup = this.#tryRead(this.backupPath);
        if (backup.ok) return backup.state;

        if (primary.error && primary.error.code !== 'ENOENT') {
            throw new Error(`Không đọc được dữ liệu ứng dụng: ${primary.error.message}`);
        }
        return createDefaultState();
    }

    save(state) {
        if (!this.isEncryptionAvailable()) {
            throw new Error('Windows Secure Storage chưa sẵn sàng; ứng dụng từ chối lưu mật khẩu ở dạng văn bản thường');
        }

        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        const plaintext = JSON.stringify(normalizeState(state));
        const encrypted = this.safeStorage.encryptString(plaintext);
        const envelope = JSON.stringify({
            version: 1,
            encrypted: true,
            payload: encrypted.toString('base64')
        });

        fs.writeFileSync(this.tempPath, envelope, { encoding: 'utf8', mode: 0o600 });
        if (fs.existsSync(this.filePath)) {
            fs.copyFileSync(this.filePath, this.backupPath);
        }
        fs.renameSync(this.tempPath, this.filePath);
    }

    #tryRead(candidatePath) {
        try {
            if (!fs.existsSync(candidatePath)) {
                const error = new Error('Không tìm thấy tệp');
                error.code = 'ENOENT';
                return { ok: false, error };
            }

            const envelope = JSON.parse(fs.readFileSync(candidatePath, 'utf8'));
            if (!envelope?.encrypted || envelope.version !== 1 || typeof envelope.payload !== 'string') {
                throw new Error('Định dạng dữ liệu không được mã hóa hoặc không được hỗ trợ');
            }
            if (!this.isEncryptionAvailable()) {
                throw new Error('Windows Secure Storage chưa sẵn sàng để giải mã dữ liệu');
            }

            const plaintext = this.safeStorage.decryptString(Buffer.from(envelope.payload, 'base64'));
            return { ok: true, state: normalizeState(JSON.parse(plaintext)) };
        } catch (error) {
            return { ok: false, error };
        }
    }
}

module.exports = {
    SecureStateStore,
    createDefaultState,
    normalizeState
};
