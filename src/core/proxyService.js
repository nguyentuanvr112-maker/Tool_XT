'use strict';

const net = require('node:net');
const tls = require('node:tls');
const { randomUUID } = require('node:crypto');
const axios = require('axios');
const { Agent } = require('agent-base');
const { HttpProxyAgent } = require('http-proxy-agent');
const { HttpsProxyAgent } = require('https-proxy-agent');
const { SocksClient } = require('socks');

const SUPPORTED_PROTOCOLS = new Set(['http', 'socks5']);
const SUPPORTED_IP_VERSIONS = new Set(['ipv4', 'ipv6', 'auto']);

function stripIpv6Brackets(host) {
    return String(host || '').replace(/^\[|\]$/g, '');
}

function normalizeChoice(value, allowed, fallback, label) {
    const normalized = String(value || fallback).toLowerCase();
    if (!allowed.has(normalized)) {
        throw new Error(`${label} không được hỗ trợ: ${value}`);
    }
    return normalized;
}

function validatePort(rawPort) {
    if (!/^\d+$/.test(String(rawPort || ''))) {
        throw new Error('Port proxy phải là số');
    }
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Port proxy phải nằm trong khoảng 1–65535');
    }
    return port;
}

function detectIpVersion(host) {
    const version = net.isIP(stripIpv6Brackets(host));
    if (version === 4) return 'ipv4';
    if (version === 6) return 'ipv6';
    throw new Error('Host proxy phải là địa chỉ IPv4 hoặc IPv6 hợp lệ');
}

function validateIpVersion(host, requested) {
    const actual = detectIpVersion(host);
    if (requested !== 'auto' && requested !== actual) {
        throw new Error(`Proxy là ${actual.toUpperCase()} nhưng đang chọn ${requested.toUpperCase()}`);
    }
    return actual;
}

function parseUrlProxy(text) {
    let parsed;
    try {
        parsed = new URL(text);
    } catch {
        throw new Error('URL proxy không hợp lệ');
    }

    const protocol = parsed.protocol.replace(':', '').toLowerCase();
    if (!SUPPORTED_PROTOCOLS.has(protocol)) {
        throw new Error('Chỉ hỗ trợ proxy HTTP hoặc SOCKS5');
    }
    if (!parsed.hostname || !parsed.port) {
        throw new Error('Proxy phải có host và port');
    }

    return {
        protocol,
        host: stripIpv6Brackets(parsed.hostname),
        port: validatePort(parsed.port),
        username: decodeURIComponent(parsed.username || ''),
        password: decodeURIComponent(parsed.password || '')
    };
}

function parsePlainIpv4(text) {
    const parts = text.split(':');
    if (parts.length < 2) {
        throw new Error('IPv4 proxy phải có dạng ip:port hoặc ip:port:user:pass');
    }
    const [host, rawPort, username = '', ...passwordParts] = parts;
    return {
        host,
        port: validatePort(rawPort),
        username,
        password: passwordParts.join(':')
    };
}

function parsePlainIpv6(text) {
    const match = text.match(/^\[([^\]]+)\]:(\d+)(?::([^:]*)(?::(.*))?)?$/);
    if (!match) {
        throw new Error('IPv6 proxy phải đặt IP trong ngoặc vuông: [IPv6]:port hoặc [IPv6]:port:user:pass');
    }
    return {
        host: match[1],
        port: validatePort(match[2]),
        username: match[3] || '',
        password: match[4] || ''
    };
}

function parseProxyLine(line, defaults = {}) {
    const text = String(line || '').trim();
    if (!text) throw new Error('Dòng proxy trống');

    const defaultProtocol = normalizeChoice(
        defaults.protocol,
        SUPPORTED_PROTOCOLS,
        'http',
        'Giao thức'
    );
    const requestedIpVersion = normalizeChoice(
        defaults.ipVersion,
        SUPPORTED_IP_VERSIONS,
        'auto',
        'Loại IP'
    );

    let raw;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
        raw = parseUrlProxy(text);
    } else {
        const plainIpVersion = text.startsWith('[') ? 'ipv6' : requestedIpVersion;
        if (plainIpVersion === 'auto') {
            const candidate = text.split(':', 1)[0];
            raw = net.isIP(candidate) === 4 ? parsePlainIpv4(text) : parsePlainIpv6(text);
        } else {
            raw = plainIpVersion === 'ipv6' ? parsePlainIpv6(text) : parsePlainIpv4(text);
        }
        raw.protocol = defaultProtocol;
    }

    raw.host = stripIpv6Brackets(raw.host);
    raw.ipVersion = validateIpVersion(raw.host, requestedIpVersion);

    if ((raw.username && !raw.password) || (!raw.username && raw.password)) {
        throw new Error('Proxy có xác thực phải có đủ username và password');
    }

    return {
        id: defaults.id || `px_${randomUUID()}`,
        protocol: raw.protocol,
        ipVersion: raw.ipVersion,
        host: raw.host,
        port: raw.port,
        username: raw.username || '',
        password: raw.password || ''
    };
}

function formatHost(proxy) {
    return proxy.ipVersion === 'ipv6' ? `[${stripIpv6Brackets(proxy.host)}]` : proxy.host;
}

function formatProxyUrl(proxy, includeSecrets = true) {
    const auth = includeSecrets && proxy.username
        ? `${encodeURIComponent(proxy.username)}:${encodeURIComponent(proxy.password)}@`
        : '';
    return `${proxy.protocol}://${auth}${formatHost(proxy)}:${proxy.port}`;
}

function proxyKey(proxy) {
    return [
        proxy.protocol,
        proxy.ipVersion,
        proxy.host.toLowerCase(),
        proxy.port,
        proxy.username,
        proxy.password
    ].join('|');
}

function toSafeProxy(proxy) {
    return {
        id: proxy.id,
        protocol: proxy.protocol,
        ipVersion: proxy.ipVersion,
        host: proxy.host,
        port: proxy.port,
        hasAuth: Boolean(proxy.username),
        label: `${proxy.protocol.toUpperCase()} · ${proxy.ipVersion.toUpperCase()} · ${formatHost(proxy)}:${proxy.port}`,
        maskedUrl: proxy.username
            ? `${proxy.protocol}://***:***@${formatHost(proxy)}:${proxy.port}`
            : formatProxyUrl(proxy, false)
    };
}

class Socks5Agent extends Agent {
    constructor(options = {}) {
        super(options);
        this.proxyDefinition = options.proxyDefinition;
        this.connectionTimeout = options.connectionTimeout || 20000;
    }

    async connect(_request, options) {
        const proxy = this.proxyDefinition;
        if (!proxy) throw new Error('Thiếu cấu hình SOCKS5 proxy');

        const result = await SocksClient.createConnection({
            command: 'connect',
            proxy: {
                host: stripIpv6Brackets(proxy.host),
                port: proxy.port,
                type: 5,
                userId: proxy.username || undefined,
                password: proxy.password || undefined
            },
            destination: {
                host: stripIpv6Brackets(options.host),
                port: Number(options.port)
            },
            timeout: this.connectionTimeout
        });

        if (!options.secureEndpoint) return result.socket;

        const servername = options.servername
            || (net.isIP(stripIpv6Brackets(options.host)) ? undefined : stripIpv6Brackets(options.host));

        return tls.connect({
            socket: result.socket,
            servername,
            ALPNProtocols: ['http/1.1'],
            rejectUnauthorized: options.rejectUnauthorized !== false
        });
    }
}

function createAxiosTransport(proxy, timeout = 25000) {
    if (!proxy) {
        return { proxy: false };
    }

    if (proxy.protocol === 'http') {
        const proxyUrl = formatProxyUrl(proxy, true);
        return {
            proxy: false,
            httpAgent: new HttpProxyAgent(proxyUrl),
            httpsAgent: new HttpsProxyAgent(proxyUrl)
        };
    }

    if (proxy.protocol === 'socks5') {
        const agent = new Socks5Agent({
            proxyDefinition: proxy,
            connectionTimeout: timeout
        });
        return {
            proxy: false,
            httpAgent: agent,
            httpsAgent: agent
        };
    }

    throw new Error(`Giao thức proxy không hỗ trợ: ${proxy.protocol}`);
}

async function testProxy(proxy, signal) {
    const transport = createAxiosTransport(proxy, 15000);
    const response = await axios.get('https://api64.ipify.org?format=json', {
        ...transport,
        timeout: 15000,
        signal,
        validateStatus: status => status >= 200 && status < 300
    });
    const exitIp = String(response.data?.ip || '').trim();
    return {
        success: true,
        exitIp,
        exitIpVersion: net.isIP(exitIp) === 6 ? 'ipv6' : net.isIP(exitIp) === 4 ? 'ipv4' : 'unknown'
    };
}

module.exports = {
    Socks5Agent,
    createAxiosTransport,
    detectIpVersion,
    formatProxyUrl,
    parseProxyLine,
    proxyKey,
    testProxy,
    toSafeProxy
};
