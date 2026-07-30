'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCredentialFillScript } = require('../src/core/manualLoginFill');

test('script điền đúng dữ liệu có ký tự đặc biệt bằng JSON an toàn', () => {
    const credentials = {
        username: 'user"\\@example.com',
        password: 'p@ss"\\word',
        server: '1'
    };
    const script = buildCredentialFillScript(credentials);
    assert.equal(script.includes(JSON.stringify(credentials)), true);
    assert.match(script, /dispatchEvent/);
});

test('script chỉ điền form, không tự submit hoặc bấm đăng nhập', () => {
    const script = buildCredentialFillScript({
        username: 'tester',
        password: 'secret',
        server: '1'
    });
    assert.equal(/\.click\s*\(|\.submit\s*\(|requestSubmit\s*\(/.test(script), false);
    assert.equal(/console\.(log|info|debug|warn|error)/.test(script), false);
});

test('ưu tiên đúng tên trường của form đăng nhập hiện tại', () => {
    const script = buildCredentialFillScript({
        username: 'tester',
        password: 'secret',
        server: '6'
    });
    assert.match(script, /normalize\(element\.name\) === 'user'/);
    assert.match(script, /normalize\(element\.name\) === 'pass'/);
    assert.match(script, /normalize\(element\.name\) === 'server'/);
});
