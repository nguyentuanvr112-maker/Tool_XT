'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const AppController = require('../src/core/appController');

function waitUntil(predicate, timeoutMs = 1500) {
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
        const poll = () => {
            if (predicate()) {
                resolve();
                return;
            }
            if (Date.now() - startedAt >= timeoutMs) {
                reject(new Error('Quá thời gian chờ điều kiện kiểm thử'));
                return;
            }
            setTimeout(poll, 10);
        };
        poll();
    });
}

test('chế độ trình duyệt luôn chạy tuần tự dù renderer gửi concurrency lớn', async () => {
    const state = {
        accounts: [
            {
                id: 'a1',
                username: 'u1',
                password: 'p1',
                server: '1',
                proxyId: '',
                proxyOverride: false,
                status: 'PENDING',
                otp: '-',
                message: '',
                timestamp: '-'
            },
            {
                id: 'a2',
                username: 'u2',
                password: 'p2',
                server: '1',
                proxyId: '',
                proxyOverride: false,
                status: 'PENDING',
                otp: '-',
                message: '',
                timestamp: '-'
            }
        ],
        proxies: [],
        solverifyConfig: { apiKey: '', apiHost: 'https://solver.solverify.net' }
    };
    const store = {
        load: () => state,
        save: () => {},
        isEncryptionAvailable: () => true
    };

    let active = 0;
    let maximumActive = 0;
    const controller = new AppController({
        store,
        loginExecutor: async () => {
            active += 1;
            maximumActive = Math.max(maximumActive, active);
            await new Promise(resolve => setTimeout(resolve, 25));
            active -= 1;
            return {
                status: 'SUCCESS',
                otp: 'ABC12345',
                smsCommand: 'GO NRO-XT u1 ABC12345',
                smsDestination: '6020',
                message: 'Đã lấy cú pháp SMS'
            };
        }
    });

    controller.startAll({ concurrency: 20, delayMs: 0 });
    await waitUntil(() => !controller.snapshot().job.running);
    assert.equal(maximumActive, 1);
    assert.deepEqual(
        controller.snapshot().accounts.map(account => account.status),
        ['SUCCESS', 'SUCCESS']
    );
    assert.equal(controller.snapshot().accounts[0].smsCommand, 'GO NRO-XT u1 ABC12345');
    assert.equal(controller.snapshot().accounts[0].smsDestination, '6020');
});

test('quan sát cửa sổ thủ công tự lưu SMS nhưng không ghi đè kết quả người dùng đã chọn', () => {
    const state = {
        accounts: [{
            id: 'a1',
            username: 'u1',
            password: 'p1',
            server: '1',
            proxyId: '',
            proxyOverride: false,
            status: 'PENDING',
            otp: '-',
            smsCommand: '',
            smsDestination: '',
            message: '',
            timestamp: '-'
        }],
        proxies: [],
        solverifyConfig: { apiKey: '', apiHost: 'https://solver.solverify.net' }
    };
    const controller = new AppController({
        store: {
            load: () => state,
            save: () => {},
            isEncryptionAvailable: () => true
        }
    });

    controller.markManual('a1');
    controller.saveManualResult('a1', {
        status: 'SUCCESS',
        otp: 'ABC12345',
        smsCommand: 'GO NRO-XT u1 ABC12345',
        smsDestination: '6020',
        note: 'Đã tự lấy cú pháp SMS',
        observed: true
    });
    assert.equal(controller.snapshot().accounts[0].smsCommand, 'GO NRO-XT u1 ABC12345');

    controller.markManual('a1');
    controller.saveManualResult('a1', {
        status: 'FAILED',
        otp: '',
        note: 'Người dùng đánh dấu thất bại'
    });
    const lateResult = controller.saveManualResult('a1', {
        status: 'SUCCESS',
        otp: 'LATE1234',
        smsCommand: 'GO NRO-XT u1 LATE1234',
        smsDestination: '6020',
        observed: true
    });
    assert.equal(lateResult.ignored, true);
    assert.equal(controller.snapshot().accounts[0].status, 'FAILED');
    assert.equal(controller.snapshot().accounts[0].smsCommand, '');
});

test('đăng nhập API bằng Solverify là tùy chọn và tắt mặc định', () => {
    const state = {
        accounts: [],
        proxies: [],
        solverifyConfig: {
            apiKey: '',
            apiHost: 'https://solver.solverify.net',
            autoLogin: false
        }
    };
    const controller = new AppController({
        store: {
            load: () => state,
            save: () => {},
            isEncryptionAvailable: () => true
        }
    });

    assert.equal(controller.snapshot().solverifyConfig.autoLogin, false);
    assert.throws(
        () => controller.saveSolverifyAutoLogin(true),
        /lưu API key Solverify trước/
    );
    controller.saveSolverifyKey('test-key');
    controller.saveSolverifyAutoLogin(true);
    assert.equal(controller.snapshot().solverifyConfig.autoLogin, true);
    controller.saveSolverifyKey('');
    assert.equal(controller.snapshot().solverifyConfig.autoLogin, false);
});

test('giữ chẩn đoán API theo từng bước và loại bỏ dữ liệu nhạy cảm', async () => {
    const state = {
        accounts: [{
            id: 'a1',
            username: 'private-user',
            password: 'private-password',
            server: '6',
            proxyId: '',
            proxyOverride: false,
            status: 'PENDING',
            otp: '-',
            smsCommand: '',
            smsDestination: '',
            message: '',
            timestamp: '-'
        }],
        proxies: [],
        solverifyConfig: {
            apiKey: 'private-api-key',
            apiHost: 'https://solver.solverify.net',
            autoLogin: true
        }
    };
    const controller = new AppController({
        store: {
            load: () => state,
            save: () => {},
            isEncryptionAvailable: () => true
        },
        loginExecutor: async (_account, _solver, options) => {
            options.onApiDiagnostic({
                step: 'POST_LOGIN',
                message: 'token=very-secret https://proxy-user:proxy-pass@1.2.3.4:8080',
                level: 'error'
            });
            return {
                status: 'FAILED',
                otp: '-',
                smsCommand: '',
                smsDestination: '',
                message: 'API thất bại'
            };
        }
    });

    controller.startSingle('a1');
    await waitUntil(() => !controller.snapshot().job.running);
    const diagnostics = controller.snapshot().apiDiagnostics;
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].step, 'POST_LOGIN');
    assert.equal(diagnostics[0].accountRef, 'STT 1 · Server 6');
    assert.equal(diagnostics[0].message.includes('very-secret'), false);
    assert.equal(diagnostics[0].message.includes('proxy-user'), false);
    assert.equal(diagnostics[0].message.includes('proxy-pass'), false);
    assert.match(diagnostics[0].message, /token=\[ẩn\]/);

    controller.clearApiDiagnostics();
    assert.deepEqual(controller.snapshot().apiDiagnostics, []);
});

test('reset dữ liệu đưa tài khoản về ban đầu nhưng giữ thông tin đăng nhập và proxy', () => {
    const state = {
        accounts: [{
            id: 'a1',
            username: 'u1',
            password: 'p1',
            server: '6',
            proxyId: 'px1',
            proxyOverride: true,
            status: 'SUCCESS',
            otp: 'ABC12345',
            smsCommand: 'GO NRO-XT u1 ABC12345',
            smsDestination: '6020',
            message: 'Đã lấy cú pháp SMS',
            timestamp: '12:34:56'
        }, {
            id: 'a2',
            username: 'u2',
            password: '',
            server: '1',
            proxyId: '',
            proxyOverride: false,
            status: 'FAILED',
            otp: '-',
            smsCommand: '',
            smsDestination: '',
            message: 'Sai mật khẩu',
            timestamp: '12:35:00'
        }],
        proxies: [{
            id: 'px1',
            protocol: 'http',
            ipVersion: 'ipv4',
            host: '1.2.3.4',
            port: 8080,
            username: '',
            password: ''
        }],
        solverifyConfig: {
            apiKey: '',
            apiHost: 'https://solver.solverify.net',
            autoLogin: false
        }
    };
    const controller = new AppController({
        store: {
            load: () => state,
            save: () => {},
            isEncryptionAvailable: () => true
        }
    });

    const result = controller.resetAccountsData();
    const accounts = controller.snapshot().accounts;
    assert.equal(result.resetCount, 2);
    assert.deepEqual(
        accounts.map(account => ({
            username: account.username,
            server: account.server,
            proxyId: account.proxyId,
            hasPassword: account.hasPassword,
            status: account.status,
            otp: account.otp,
            smsCommand: account.smsCommand,
            smsDestination: account.smsDestination,
            message: account.message,
            timestamp: account.timestamp
        })),
        [{
            username: 'u1',
            server: '6',
            proxyId: 'px1',
            hasPassword: true,
            status: 'PENDING',
            otp: '-',
            smsCommand: '',
            smsDestination: '',
            message: 'Sẵn sàng tự động',
            timestamp: '-'
        }, {
            username: 'u2',
            server: '1',
            proxyId: '',
            hasPassword: false,
            status: 'PENDING',
            otp: '-',
            smsCommand: '',
            smsDestination: '',
            message: 'Chờ đăng nhập thủ công',
            timestamp: '-'
        }]
    );
});
