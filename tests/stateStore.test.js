'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SecureStateStore } = require('../src/core/stateStore');

function fakeSafeStorage() {
    return {
        isEncryptionAvailable: () => true,
        encryptString: value => Buffer.from(`encrypted:${value}`, 'utf8'),
        decryptString: value => value.toString('utf8').replace(/^encrypted:/, '')
    };
}

test('state được bọc trong payload mã hóa, không ghi secret dạng rõ', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-xt-state-'));
    const filePath = path.join(directory, 'state.secure.json');
    const store = new SecureStateStore({ filePath, safeStorage: fakeSafeStorage() });
    const state = {
        accounts: [{ username: 'tester', password: 'super-secret' }],
        proxies: [],
        solverifyConfig: { apiKey: 'api-secret' }
    };
    store.save(state);
    const raw = fs.readFileSync(filePath, 'utf8');
    assert.equal(raw.includes('super-secret'), false);
    assert.equal(raw.includes('api-secret'), false);
    assert.equal(store.load().accounts[0].password, 'super-secret');
    assert.equal(store.load().solverifyConfig.apiKey, 'api-secret');
});

test('từ chối lưu khi mã hóa hệ điều hành chưa sẵn sàng', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-xt-state-'));
    const store = new SecureStateStore({
        filePath: path.join(directory, 'state.secure.json'),
        safeStorage: { isEncryptionAvailable: () => false }
    });
    assert.throws(() => store.save({}), /từ chối lưu mật khẩu/);
});

test('state cũ được bổ sung trường cú pháp SMS khi đọc lại', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tool-xt-state-'));
    const filePath = path.join(directory, 'state.secure.json');
    const store = new SecureStateStore({ filePath, safeStorage: fakeSafeStorage() });
    store.save({
        accounts: [{ username: 'legacy', password: 'secret' }],
        proxies: [],
        solverifyConfig: { apiKey: '' }
    });
    const account = store.load().accounts[0];
    assert.equal(account.smsCommand, '');
    assert.equal(account.smsDestination, '');
    assert.equal(store.load().solverifyConfig.autoLogin, false);
});
