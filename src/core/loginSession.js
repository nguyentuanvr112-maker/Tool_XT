'use strict';

const { createHash } = require('node:crypto');

function proxyIdentity(proxy) {
    if (!proxy) return null;
    return {
        protocol: String(proxy.protocol || '').toLowerCase(),
        ipVersion: String(proxy.ipVersion || '').toLowerCase(),
        host: String(proxy.host || proxy.hostname || ''),
        port: String(proxy.port || ''),
        username: String(proxy.username || '')
    };
}

function buildLoginPartition(account = {}) {
    const identity = JSON.stringify({
        username: String(account.username || ''),
        server: String(account.server || '1'),
        proxy: proxyIdentity(account.proxy)
    });
    const digest = createHash('sha256').update(identity).digest('hex').slice(0, 32);
    return `persist:nro-login-${digest}`;
}

module.exports = { buildLoginPartition };
