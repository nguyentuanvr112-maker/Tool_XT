'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    Socks5Agent,
    createAxiosTransport,
    formatProxyUrl,
    parseProxyLine,
    proxyKey,
    toSafeProxy
} = require('../src/core/proxyService');

test('parse IPv4 HTTP proxy không xác thực', () => {
    const proxy = parseProxyLine('1.2.3.4:8080', {
        protocol: 'http',
        ipVersion: 'ipv4',
        id: 'test'
    });
    assert.deepEqual(proxy, {
        id: 'test',
        protocol: 'http',
        ipVersion: 'ipv4',
        host: '1.2.3.4',
        port: 8080,
        username: '',
        password: ''
    });
});

test('parse IPv4 SOCKS5 có username/password và password chứa dấu hai chấm', () => {
    const proxy = parseProxyLine('10.0.0.1:1080:user:p:a:ss', {
        protocol: 'socks5',
        ipVersion: 'ipv4',
        id: 'test'
    });
    assert.equal(proxy.protocol, 'socks5');
    assert.equal(proxy.username, 'user');
    assert.equal(proxy.password, 'p:a:ss');
});

test('parse IPv6 SOCKS5 dạng ngoặc vuông', () => {
    const proxy = parseProxyLine('[2001:db8::10]:1080:user:pass', {
        protocol: 'socks5',
        ipVersion: 'ipv6',
        id: 'test'
    });
    assert.equal(proxy.host, '2001:db8::10');
    assert.equal(proxy.ipVersion, 'ipv6');
    assert.equal(formatProxyUrl(proxy), 'socks5://user:pass@[2001:db8::10]:1080');
});

test('parse URL proxy có encode credential', () => {
    const proxy = parseProxyLine('http://user:p%40ss%3Aword@8.8.8.8:3128', {
        protocol: 'socks5',
        ipVersion: 'ipv4',
        id: 'test'
    });
    assert.equal(proxy.protocol, 'http');
    assert.equal(proxy.password, 'p@ss:word');
    assert.equal(formatProxyUrl(proxy), 'http://user:p%40ss%3Aword@8.8.8.8:3128');
});

test('từ chối IPv6 khi chọn IPv4', () => {
    assert.throws(
        () => parseProxyLine('[2001:db8::1]:8080', { protocol: 'http', ipVersion: 'ipv4' }),
        /Proxy là IPV6 nhưng đang chọn IPV4/
    );
});

test('từ chối host, port và credential không hợp lệ', () => {
    assert.throws(() => parseProxyLine('not-an-ip:8080', { ipVersion: 'ipv4' }), /IPv4/);
    assert.throws(() => parseProxyLine('1.2.3.4:99999', { ipVersion: 'ipv4' }), /1–65535/);
    assert.throws(() => parseProxyLine('1.2.3.4:8080:user', { ipVersion: 'ipv4' }), /đủ username và password/);
});

test('safe proxy không lộ credential', () => {
    const proxy = parseProxyLine('1.2.3.4:8080:secretUser:secretPass', {
        protocol: 'http',
        ipVersion: 'ipv4',
        id: 'test'
    });
    const safe = toSafeProxy(proxy);
    assert.equal(safe.maskedUrl, 'http://***:***@1.2.3.4:8080');
    assert.equal(JSON.stringify(safe).includes('secretUser'), false);
    assert.equal(JSON.stringify(safe).includes('secretPass'), false);
});

test('khóa dedup phân biệt protocol và credential', () => {
    const first = parseProxyLine('1.2.3.4:8080:user:one', { protocol: 'http', ipVersion: 'ipv4' });
    const second = parseProxyLine('1.2.3.4:8080:user:two', { protocol: 'http', ipVersion: 'ipv4' });
    assert.notEqual(proxyKey(first), proxyKey(second));
});

test('tạo đúng transport HTTP và SOCKS5', () => {
    const httpProxy = parseProxyLine('1.2.3.4:8080', { protocol: 'http', ipVersion: 'ipv4' });
    const socksProxy = parseProxyLine('[2001:db8::10]:1080', { protocol: 'socks5', ipVersion: 'ipv6' });
    const httpTransport = createAxiosTransport(httpProxy);
    const socksTransport = createAxiosTransport(socksProxy);
    assert.equal(httpTransport.proxy, false);
    assert.ok(httpTransport.httpAgent);
    assert.ok(httpTransport.httpsAgent);
    assert.ok(socksTransport.httpAgent instanceof Socks5Agent);
    assert.equal(socksTransport.httpAgent, socksTransport.httpsAgent);
});
