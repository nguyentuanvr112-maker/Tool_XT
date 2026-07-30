'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('mọi DOM id được renderer tham chiếu đều tồn tại trong HTML', () => {
    const renderer = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
    const referenced = new Set([...renderer.matchAll(/\$\('([^']+)'\)/g)].map(match => match[1]));
    const declared = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]));
    const missing = [...referenced].filter(id => !declared.has(id));
    assert.deepEqual(missing, []);
});

test('mọi IPC invoke trong preload đều có handler trong main process', () => {
    const preload = fs.readFileSync(path.join(root, 'src/preload.js'), 'utf8');
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    const invoked = new Set([...preload.matchAll(/invoke\('([^']+)'/g)].map(match => match[1]));
    const handled = new Set([...main.matchAll(/safeHandler\('([^']+)'/g)].map(match => match[1]));
    assert.deepEqual([...invoked].filter(channel => !handled.has(channel)), []);
});

test('desktop app không còn mở Express hoặc localhost API', () => {
    const sourceFiles = [
        'src/main/main.js',
        'src/preload.js',
        'src/renderer/app.js'
    ].map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
    assert.equal(/\bexpress\b|127\.0\.0\.1|\/api\//i.test(sourceFiles), false);
});

test('đăng nhập thủ công dùng cửa sổ cô lập thay vì trình duyệt ngoài', () => {
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    assert.equal(main.includes('shell.openExternal'), false);
    assert.match(main, /executeJavaScript/);
    assert.match(main, /nodeIntegration:\s*false/);
    assert.match(main, /contextIsolation:\s*true/);
    assert.match(main, /sandbox:\s*true/);
});

test('đồng bộ đúng endpoint và trường form đăng nhập hiện tại', () => {
    const constants = fs.readFileSync(path.join(root, 'src/core/constants.js'), 'utf8');
    const fill = fs.readFileSync(path.join(root, 'src/core/manualLoginFill.js'), 'utf8');
    const login = fs.readFileSync(path.join(root, 'src/core/nroLoginService.js'), 'utf8');
    assert.match(constants, /https:\/\/forum\.ngocrongonline\.com\/app\/dang-nhap/);
    assert.match(fill, /element\.name\) === 'user'/);
    assert.match(fill, /element\.name\) === 'pass'/);
    assert.match(fill, /element\.name\) === 'server'/);
    for (const field of ['ts', 'keyLog', 'user', 'pass', 'server', 'cf-turnstile-response']) {
        assert.equal(login.includes(`'${field}'`), true, `Thiếu trường form ${field}`);
    }
    assert.match(login, /application\/x-www-form-urlencoded/);
    assert.match(login, /validateNroLoginPayload/);
});

test('chạy tự động dùng trình duyệt hỗ trợ, proxy Electron và không tự submit Turnstile', () => {
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    const fill = fs.readFileSync(path.join(root, 'src/core/manualLoginFill.js'), 'utf8');
    const inspection = fs.readFileSync(path.join(root, 'src/core/assistedLoginInspection.js'), 'utf8');
    assert.match(main, /loginExecutor:\s*processAssistedLogin/);
    assert.match(main, /session\.setProxy/);
    assert.match(main, /authInfo\?\.isProxy/);
    assert.equal(/\.click\s*\(|\.submit\s*\(|requestSubmit\s*\(/.test(`${main}\n${fill}\n${inspection}`), false);
});

test('đăng nhập thủ công vẫn tự quan sát trang và lưu cú pháp SMS', () => {
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    const controller = fs.readFileSync(path.join(root, 'src/core/appController.js'), 'utf8');
    assert.match(main, /observeManualLoginWindow/);
    assert.match(main, /waitForAssistedLogin\(loginWindow/);
    assert.match(main, /smsCommand:\s*result\.smsCommand/);
    assert.match(controller, /saveManualResult[\s\S]*?smsCommand/);
});

test('redirect đăng nhập và cửa sổ NRO bị khóa đúng host forum', () => {
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    const login = fs.readFileSync(path.join(root, 'src/core/nroLoginService.js'), 'utf8');
    assert.match(main, /hostname === 'forum\.ngocrongonline\.com'/);
    assert.match(
        login,
        /nextUrl = assertAllowedAuthUrl\(new URL\(response\.headers\.location, url\)\.href\)/
    );
});

test('giao diện giữ chẩn đoán API và cho phép sao chép báo lỗi đã lọc secret', () => {
    const html = fs.readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8');
    const renderer = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
    const controller = fs.readFileSync(path.join(root, 'src/core/appController.js'), 'utf8');
    const login = fs.readFileSync(path.join(root, 'src/core/nroLoginService.js'), 'utf8');

    assert.match(html, /id="apiDiagnosticPanel"/);
    assert.match(html, /id="btnCopyApiDiagnostic"/);
    assert.match(renderer, /buildApiDiagnosticReport/);
    assert.match(controller, /sanitizeDiagnosticMessage/);
    assert.match(controller, /onApiDiagnostic/);
    for (const step of ['GET_FORM', 'FIELDS_OK', 'TURNSTILE', 'POST_LOGIN', 'POST_RESULT', 'SESSION_CHECK']) {
        assert.equal(login.includes(`'${step}'`), true, `Thiếu bước chẩn đoán ${step}`);
    }
});

test('nút Chạy dùng phiên persistent riêng theo tài khoản', () => {
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    const sessionHelper = fs.readFileSync(path.join(root, 'src/core/loginSession.js'), 'utf8');
    assert.match(main, /const partition = buildLoginPartition\(account\)/);
    assert.match(main, /webPreferences:[\s\S]*?\n\s+partition\n/);
    assert.match(main, /persistHttpSessionCookies/);
    assert.match(main, /electronSession\.fromPartition\(buildLoginPartition\(account\)\)/);
    assert.match(main, /persistentSession\.cookies\.flushStore/);
    assert.match(sessionHelper, /persist:nro-login-/);
});

test('sau đăng nhập app mở trang cá nhân và lưu cú pháp SMS', () => {
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    const controller = fs.readFileSync(path.join(root, 'src/core/appController.js'), 'utf8');
    const renderer = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
    assert.match(main, /loadURL\(targetProfileUrl\)/);
    assert.match(main, /PROFILE_URL/);
    assert.match(controller, /account\.smsCommand/);
    assert.match(renderer, /copy-sms/);
    assert.match(renderer, /sms_only/);
});

test('không tự đóng phiên chỉ vì chưa tìm thấy cú pháp sau 15 giây', () => {
    const main = fs.readFileSync(path.join(root, 'src/main/main.js'), 'utf8');
    assert.match(main, /app giữ nguyên cửa sổ và tiếp tục kiểm tra/);
    assert.equal(main.includes('Quá 5 phút chưa hoàn tất đăng nhập'), false);
    assert.equal(main.includes('không tìm thấy cú pháp SMS sau 15 giây'), false);
});
