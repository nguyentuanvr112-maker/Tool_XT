'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLoginPartition } = require('../src/core/loginSession');

test('dùng lại cùng phiên cho cùng tài khoản, server và proxy', () => {
    const account = {
        username: 'account@example.com',
        server: '6',
        proxy: {
            protocol: 'http',
            ipVersion: 'ipv4',
            host: '127.0.0.1',
            port: 8080,
            username: 'proxy-user',
            password: 'proxy-password'
        }
    };

    const first = buildLoginPartition(account);
    const second = buildLoginPartition(account);
    assert.equal(first, second);
    assert.match(first, /^persist:nro-login-[a-f0-9]{32}$/);
    assert.equal(first.includes(account.username), false);
});

test('tách phiên giữa các tài khoản, server và proxy khác nhau', () => {
    const base = { username: 'tester', server: '1', proxy: null };
    const partitions = new Set([
        buildLoginPartition(base),
        buildLoginPartition({ ...base, username: 'tester-2' }),
        buildLoginPartition({ ...base, server: '2' }),
        buildLoginPartition({
            ...base,
            proxy: {
                protocol: 'http',
                ipVersion: 'ipv4',
                host: '127.0.0.1',
                port: 8080
            }
        })
    ]);
    assert.equal(partitions.size, 4);
});
