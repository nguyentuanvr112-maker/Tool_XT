'use strict';

const axios = require('axios');
const cheerio = require('cheerio');
const { CookieJar } = require('tough-cookie');
const { ACCOUNT_STATUS, LOGIN_ORIGIN, LOGIN_URL, PROFILE_URL } = require('./constants');
const { extractSmsDetails } = require('./assistedLoginInspection');
const { createAxiosTransport } = require('./proxyService');

// Sitekey Turnstile cố định của trang đăng nhập NRO (dùng làm fallback khi không parse được)
const NRO_TURNSTILE_SITEKEY = '0x4AAAAAAB0ZP2LlQgl9JHy7';
const NRO_LOGIN_FIELDS = Object.freeze({
    timestamp: 'ts',
    keyLog: 'keyLog',
    username: 'user',
    password: 'pass',
    server: 'server',
    turnstile: 'cf-turnstile-response'
});

function normalizeText(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/đ/g, 'd')
        .replace(/\s+/g, ' ')
        .trim();
}

function assertAllowedAuthUrl(candidate) {
    const parsed = new URL(candidate, LOGIN_URL);
    if (parsed.protocol !== 'https:' || parsed.origin !== LOGIN_ORIGIN) {
        throw new Error(`Từ chối gửi thông tin đăng nhập sang domain lạ: ${parsed.hostname}`);
    }
    return parsed.href;
}

function isRedirectStatus(status) {
    return [301, 302, 303, 307, 308].includes(status);
}

async function requestWithJar(jar, transport, config) {
    let url = assertAllowedAuthUrl(config.url);
    let method = String(config.method || 'GET').toUpperCase();
    let data = config.data;
    let headers = { ...(config.headers || {}) };
    const redirects = [];

    for (let redirect = 0; redirect <= 5; redirect++) {
        const cookie = await jar.getCookieString(url);
        const requestHeaders = { ...headers };
        if (cookie) requestHeaders.Cookie = cookie;
        else delete requestHeaders.Cookie;

        const response = await axios.request({
            ...transport,
            url,
            method,
            data,
            headers: requestHeaders,
            responseType: config.responseType,
            timeout: config.timeout || 25000,
            signal: config.signal,
            maxRedirects: 0,
            validateStatus: status => status >= 200 && status < 400
        });

        const rawSetCookieHeaders = response.headers['set-cookie'];
        const setCookieHeaders = Array.isArray(rawSetCookieHeaders)
            ? rawSetCookieHeaders
            : rawSetCookieHeaders ? [rawSetCookieHeaders] : [];
        for (const setCookie of setCookieHeaders) {
            await jar.setCookie(setCookie, url);
        }

        if (!isRedirectStatus(response.status) || !response.headers.location) {
            response.finalUrl = url;
            response.redirects = redirects;
            return response;
        }

        if (redirect === 5) throw new Error('Trang đăng nhập chuyển hướng quá nhiều lần');
        const nextUrl = assertAllowedAuthUrl(new URL(response.headers.location, url).href);
        redirects.push({
            status: response.status,
            from: url,
            to: nextUrl
        });
        url = nextUrl;
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
            method = 'GET';
            data = undefined;
            headers = { ...headers };
            delete headers['Content-Type'];
            delete headers['Content-Length'];
        }
    }
    throw new Error('Không thể hoàn tất request');
}

function findLoginForm($) {
    return $('form').filter((_index, element) => {
        return $(element).find('input[type="password"]').length > 0;
    }).first();
}

function findInputName($, form, matcher, fallbackTypes = []) {
    const inputs = form.find('input[name]').toArray();
    const matched = inputs.find(element => matcher.test(String($(element).attr('name') || '')));
    if (matched) return $(matched).attr('name');

    const fallback = inputs.find(element => {
        const type = String($(element).attr('type') || 'text').toLowerCase();
        return fallbackTypes.includes(type);
    });
    return fallback ? $(fallback).attr('name') : '';
}

function buildLoginPayload($, form, account, captchaCode) {
    const payload = new URLSearchParams();
    form.find('input[type="hidden"][name]').each((_index, element) => {
        payload.set($(element).attr('name'), $(element).attr('value') || '');
    });

    const usernameName = findInputName(
        $,
        form,
        /^(user(name)?|account|email|phone|login)$/i,
        ['text', 'email', 'tel']
    );
    const passwordName = findInputName($, form, /^(pass(word)?|pwd)$/i, ['password']);
    if (!usernameName || !passwordName) {
        throw new Error('Không xác định được ô tài khoản hoặc mật khẩu trên form đăng nhập');
    }

    payload.set(usernameName, account.username);
    payload.set(passwordName, account.password);

    const serverField = form.find('select[name], input[name]').filter((_index, element) => {
        return /^(server|sv|maychu)$/i.test(String($(element).attr('name') || ''));
    }).first();
    if (serverField.length && account.server) {
        payload.set(serverField.attr('name'), account.server);
    }

    if (captchaCode) {
        const captchaName = findInputName(
            $,
            form,
            /(captcha|capcha|verification|vcode|security.?code)/i,
            []
        );
        if (!captchaName) throw new Error('Trang có CAPTCHA nhưng không tìm thấy ô nhập CAPTCHA');
        payload.set(captchaName, captchaCode);
    }

    const submit = form.find('button[type="submit"][name], input[type="submit"][name]').first();
    if (submit.length) {
        payload.set(submit.attr('name'), submit.attr('value') || submit.text().trim() || '1');
    }
    return payload;
}

function validateNroLoginPayload(payload, { requireTurnstile = false } = {}) {
    const requiredFields = [
        NRO_LOGIN_FIELDS.timestamp,
        NRO_LOGIN_FIELDS.keyLog,
        NRO_LOGIN_FIELDS.username,
        NRO_LOGIN_FIELDS.password,
        NRO_LOGIN_FIELDS.server
    ];
    if (requireTurnstile) requiredFields.push(NRO_LOGIN_FIELDS.turnstile);

    const missing = requiredFields.filter(name => !payload.has(name) || !String(payload.get(name) || '').trim());
    if (missing.length) {
        throw new Error(
            `Form đăng nhập NRO thiếu dữ liệu động: ${missing.join(', ')}; dừng API login để không gửi request sai`
        );
    }

    const timestamp = String(payload.get(NRO_LOGIN_FIELDS.timestamp) || '');
    if (!/^\d{9,13}$/.test(timestamp)) {
        throw new Error('Trường ts của form đăng nhập NRO không hợp lệ');
    }

    const keyLog = String(payload.get(NRO_LOGIN_FIELDS.keyLog) || '');
    if (!/^[a-f0-9]{64}$/i.test(keyLog)) {
        throw new Error('Trường keyLog của form đăng nhập NRO không hợp lệ');
    }

    const username = String(payload.get(NRO_LOGIN_FIELDS.username) || '');
    const password = String(payload.get(NRO_LOGIN_FIELDS.password) || '');
    const server = String(payload.get(NRO_LOGIN_FIELDS.server) || '');
    if (username.length > 128 || password.length > 256 || server.length > 20) {
        throw new Error('Tài khoản, mật khẩu hoặc server vượt giới hạn cho phép');
    }

    if (requireTurnstile) {
        const token = String(payload.get(NRO_LOGIN_FIELDS.turnstile) || '');
        if (token.length < 20 || token.length > 8192) {
            throw new Error('Token Turnstile không hợp lệ');
        }
    }
    return payload;
}

function findCaptchaSource($, form) {
    const selectors = [
        'img[id*="captcha" i]',
        'img[class*="captcha" i]',
        'img[src*="captcha" i]',
        'img[src*="capcha" i]',
        'img[src*="verification" i]'
    ];
    for (const selector of selectors) {
        const local = form.find(selector).first().attr('src');
        if (local) return local;
        const global = $(selector).first().attr('src');
        if (global) return global;
    }
    return '';
}

/**
 * Tìm sitekey của Turnstile widget trong HTML.
 * Ưu tiên parse từ attribute data-sitekey, fallback về hằng số hardcoded.
 */
function findTurnstileSitekey($, rawHtml) {
    // Tìm trong DOM trước
    const widgetEl = $('.cf-turnstile, [data-sitekey]').first();
    const domKey = widgetEl.attr('data-sitekey');
    if (domKey) return String(domKey).trim();

    // Tìm trong raw HTML bằng regex
    const match = String(rawHtml || '').match(/data-sitekey=["']([^"']+)["']/);
    if (match?.[1]) return match[1].trim();

    // Fallback về sitekey cố định đã biết
    return NRO_TURNSTILE_SITEKEY;
}

/**
 * Kiểm tra trang có Turnstile widget không.
 */
function hasTurnstileWidget($, rawHtml) {
    if ($('.cf-turnstile, [data-turnstile], input[name="cf-turnstile-response"]').length) return true;
    if ($('iframe[src*="challenges.cloudflare.com/turnstile"]').length) return true;
    const html = String(rawHtml || '');
    return html.includes('cf-turnstile') || html.includes('challenges.cloudflare.com/turnstile');
}

function pathMatches(candidate, expectedPath) {
    try {
        const path = new URL(candidate, LOGIN_URL).pathname.replace(/\/+$/, '');
        return path === expectedPath || path.startsWith(`${expectedPath}/`);
    } catch {
        return false;
    }
}

function isLoginPageUrl(candidate) {
    return pathMatches(candidate, '/app/dang-nhap');
}

function isProfilePageUrl(candidate) {
    return pathMatches(candidate, '/app/thong-tin-ca-nhan')
        || pathMatches(candidate, '/app/thong-tin');
}

function classifyPageError($, pageText, pageUrl) {
    // Sau POST, website có thể chuyển về trang diễn đàn. Không được quét toàn bộ
    // bài viết ở đó vì các câu như "tài khoản bị khóa" chỉ là nội dung chung.
    if (!isLoginPageUrl(pageUrl) && !findLoginForm($).length) return '';

    const text = normalizeText(pageText);
    if ([
        'sai ma xac thuc',
        'sai captcha',
        'captcha khong dung',
        'ma bao mat khong dung'
    ].some(marker => text.includes(marker))) {
        return 'CAPTCHA';
    }
    if ([
        'sai mat khau',
        'mat khau khong dung',
        'tai khoan khong ton tai',
        'thong tin dang nhap khong chinh xac',
        'tai khoan hoac mat khau'
    ].some(marker => text.includes(marker))) {
        return 'CREDENTIALS';
    }
    if ([
        'tai khoan bi khoa',
        'tai khoan da bi khoa',
        'account is locked'
    ].some(marker => text.includes(marker))) {
        return 'LOCKED';
    }
    return '';
}

function isAuthenticatedPage($, pageText) {
    const navigationText = normalizeText(
        $('header, nav, aside, [role="navigation"], .navbar, .user-menu, .account-menu').text()
    );
    return Boolean(
        $('a[href*="dang-xuat"], a[href*="logout"], a[href*="signout"]').length
        || $('[data-user], .user-name, .account-name, .profile-user').length
        || navigationText.includes('dang xuat')
        || navigationText.includes('thong tin tai khoan')
    );
}

function findProfileUrl($, baseUrl) {
    const link = $('a[href]').toArray().find(element => {
        const href = String($(element).attr('href') || '');
        return /(profile|thong-tin-ca-nhan|thong-tin-tai-khoan|tai-khoan)/i.test(href)
            && !/dang-nhap|login/i.test(href);
    });
    if (!link) return '';
    try {
        return assertAllowedAuthUrl(new URL($(link).attr('href'), baseUrl).href);
    } catch {
        return '';
    }
}

function extractOtpFromHtml($, textContent) {
    const selectors = [
        '#otp',
        '.otp-code',
        '#verification-code',
        '.verification-code',
        '[data-otp]',
        '.code-auth'
    ];
    for (const selector of selectors) {
        const element = $(selector).first();
        const value = String(element.attr('data-otp') || element.text() || element.val() || '').trim();
        if (/^[A-Za-z0-9]{4,64}$/.test(value)) return value;
    }

    const patterns = [
        /Mã\s*xác\s*thực\s*:\s*([A-Za-z0-9]{4,64})/i,
        /Mã\s*OTP\s*:\s*([A-Za-z0-9]{4,64})/i,
        /Mã\s*bảo\s*mật\s*:\s*([A-Za-z0-9]{4,64})/i,
        /Verification\s*code\s*:\s*([A-Za-z0-9]{4,64})/i
    ];
    for (const pattern of patterns) {
        const match = String(textContent || '').match(pattern);
        if (match?.[1]) return match[1];
    }
    return null;
}

function extractSmsDetailsFromHtml($, textContent) {
    const smsCandidates = [];
    $('h2.select-all.font-mono, h2.select-all, h2.font-mono').each((_index, element) => {
        const command = String($(element).text() || '').trim();
        const container = String($(element).parent().text() || '').trim();
        if (command) smsCandidates.push(command);
        if (container) smsCandidates.push(container);
    });
    return extractSmsDetails({
        text: String(textContent || ''),
        smsCandidates
    });
}

function publicErrorMessage(error) {
    if (error?.code === 'ERR_CANCELED' || error?.name === 'CanceledError') return 'Đã hủy tác vụ';
    if (error?.response?.status) return `HTTP ${error.response.status} từ trang đăng nhập`;
    if (error?.code === 'ECONNABORTED') return 'Kết nối quá thời gian';
    if (error?.code) return `${error.message} (${error.code})`;
    return error?.message || 'Lỗi không xác định';
}

class NroLoginService {
    static async processAccount(account, solverifyService, options = {}) {
        const signal = options.signal;
        const loginUrl = assertAllowedAuthUrl(options.loginUrl || LOGIN_URL);
        const transport = createAxiosTransport(account.proxy || null, 25000);
        const report = (step, message, level = 'info') => {
            if (typeof options.onDiagnostic !== 'function') return;
            options.onDiagnostic({
                step: String(step || 'API'),
                message: String(message || '').slice(0, 300),
                level
            });
        };
        let lastError = '';

        for (let attempt = 1; attempt <= 3; attempt++) {
            if (signal?.aborted) {
                const error = new Error('Đã hủy tác vụ');
                error.code = 'ERR_CANCELED';
                throw error;
            }

            const jar = new CookieJar();
            try {
                report('GET_FORM', `Đang tải form đăng nhập, lần ${attempt}/3...`);
                const getResponse = await requestWithJar(jar, transport, {
                    url: loginUrl,
                    method: 'GET',
                    signal,
                    headers: NroLoginService.defaultHeaders()
                });
                const $ = cheerio.load(getResponse.data);
                const form = findLoginForm($);
                if (!form.length) {
                    throw new Error('Không tìm thấy form đăng nhập có ô mật khẩu; website có thể đã đổi giao diện');
                }
                report('FORM_OK', 'Đã tải form đăng nhập và tạo cookie phiên.');

                const captchaSource = findCaptchaSource($, form);
                let captchaCode = '';
                if (captchaSource) {
                    if (!solverifyService) {
                        return {
                            status: ACCOUNT_STATUS.FAILED,
                            otp: '-',
                            message: 'Trang yêu cầu CAPTCHA nhưng chưa cấu hình Solverify'
                        };
                    }
                    report('IMAGE_CAPTCHA', 'Đang giải CAPTCHA ảnh...');
                    const captchaUrl = assertAllowedAuthUrl(new URL(captchaSource, getResponse.finalUrl).href);
                    const imageResponse = await requestWithJar(jar, transport, {
                        url: captchaUrl,
                        method: 'GET',
                        responseType: 'arraybuffer',
                        signal,
                        headers: {
                            ...NroLoginService.defaultHeaders(),
                            Referer: getResponse.finalUrl
                        }
                    });
                    captchaCode = await solverifyService.solveImageCaptcha(
                        Buffer.from(imageResponse.data).toString('base64'),
                        signal
                    );
                    report('IMAGE_CAPTCHA_OK', 'Đã nhận kết quả CAPTCHA ảnh.');
                }

                const formAction = form.attr('action') || getResponse.finalUrl;
                const postUrl = assertAllowedAuthUrl(new URL(formAction, getResponse.finalUrl).href);
                const payload = buildLoginPayload($, form, account, captchaCode);
                validateNroLoginPayload(payload, { requireTurnstile: false });
                report('FIELDS_OK', 'Các trường ts, keyLog, user, pass và server hợp lệ.');

                // ── Turnstile ─────────────────────────────────────────────────
                // Nếu trang dùng Cloudflare Turnstile, gọi Solverify giải tự động
                // rồi thêm token vào payload (field cf-turnstile-response).
                let turnstileToken = '';
                const turnstileRequired = hasTurnstileWidget($, getResponse.data);
                if (turnstileRequired) {
                    if (!solverifyService) {
                        return {
                            status: ACCOUNT_STATUS.FAILED,
                            otp: '-',
                            message: 'Trang yêu cầu Turnstile captcha nhưng chưa cấu hình Solverify API Key'
                        };
                    }
                    const sitekey = findTurnstileSitekey($, getResponse.data);
                    report('TURNSTILE', 'Đang chờ Solverify trả token Turnstile...');
                    turnstileToken = await solverifyService.solveTurnstile(
                        getResponse.finalUrl || loginUrl,
                        sitekey,
                        signal
                    );
                    report('TURNSTILE_OK', 'Đã nhận token Turnstile hợp lệ về định dạng.');
                }

                // Gắn Turnstile token vào payload nếu có
                if (turnstileToken) {
                    payload.set(NRO_LOGIN_FIELDS.turnstile, turnstileToken);
                }
                validateNroLoginPayload(payload, { requireTurnstile: turnstileRequired });
                report('POST_LOGIN', 'Đang gửi POST /app/dang-nhap...');

                const postResponse = await requestWithJar(jar, transport, {
                    url: postUrl,
                    method: 'POST',
                    data: payload.toString(),
                    signal,
                    headers: {
                        ...NroLoginService.defaultHeaders(),
                        'Content-Type': 'application/x-www-form-urlencoded',
                        Origin: LOGIN_ORIGIN,
                        Referer: getResponse.finalUrl
                    }
                });
                const redirectSummary = Array.isArray(postResponse.redirects) && postResponse.redirects.length
                    ? postResponse.redirects.map(item => item.status).join(' → ')
                    : 'không có';
                const finalPath = new URL(postResponse.finalUrl).pathname;
                report(
                    'POST_RESULT',
                    `POST hoàn tất; redirect: ${redirectSummary}; trang cuối: ${finalPath}.`
                );

                let result$ = cheerio.load(postResponse.data);
                let resultText = result$.text();
                const returnedToLogin = isLoginPageUrl(postResponse.finalUrl)
                    || Boolean(findLoginForm(result$).length);
                const pageError = classifyPageError(result$, resultText, postResponse.finalUrl);
                if (pageError === 'CAPTCHA') {
                    lastError = `CAPTCHA không đúng, lần ${attempt}/3`;
                    report('REJECTED', lastError, 'warning');
                    continue;
                }
                if (pageError === 'CREDENTIALS') {
                    report('REJECTED', 'Máy chủ báo sai tài khoản hoặc mật khẩu.', 'error');
                    return {
                        status: ACCOUNT_STATUS.FAILED,
                        otp: '-',
                        message: 'Tài khoản hoặc mật khẩu không chính xác'
                    };
                }
                if (pageError === 'LOCKED') {
                    report('REJECTED', 'Máy chủ báo tài khoản đang bị khóa.', 'error');
                    return {
                        status: ACCOUNT_STATUS.FAILED,
                        otp: '-',
                        message: 'Tài khoản đang bị khóa'
                    };
                }

                let sms = extractSmsDetailsFromHtml(result$, resultText);
                let otp = sms.otp || extractOtpFromHtml(result$, resultText);
                let authenticated = isAuthenticatedPage(result$, resultText);
                report(
                    'SESSION_CHECK',
                    authenticated
                        ? 'Trang đích có dấu hiệu session đăng nhập.'
                        : returnedToLogin
                            ? 'Request quay lại form đăng nhập; chưa có session.'
                            : 'Chưa có dấu hiệu rõ ràng; sẽ kiểm tra trực tiếp trang cá nhân.',
                    authenticated ? 'success' : returnedToLogin ? 'error' : 'warning'
                );

                // ── Fetch trang Thông tin cá nhân để lấy OTP/SMS ──────────────
                // Nếu POST đã rời trang login, luôn thử trang cá nhân để xác nhận
                // session thật; không dựa vào câu chữ chung trên trang diễn đàn.
                if (!sms.command && !returnedToLogin) {
                    const profileUrl = (
                        findProfileUrl(result$, postResponse.finalUrl)
                        || assertAllowedAuthUrl(PROFILE_URL)
                    );
                    if (profileUrl) {
                        try {
                            report('PROFILE', 'Đang mở trang Thông tin cá nhân...');
                            const profileResponse = await requestWithJar(jar, transport, {
                                url: profileUrl,
                                method: 'GET',
                                signal,
                                headers: {
                                    ...NroLoginService.defaultHeaders(),
                                    Referer: postResponse.finalUrl
                                }
                            });
                            result$ = cheerio.load(profileResponse.data);
                            resultText = result$.text();
                            const profileHasLoginForm = Boolean(findLoginForm(result$).length);
                            const reachedProfile = isProfilePageUrl(profileResponse.finalUrl)
                                && !profileHasLoginForm;
                            authenticated = reachedProfile
                                || isAuthenticatedPage(result$, resultText)
                                || authenticated;
                            sms = extractSmsDetailsFromHtml(result$, resultText);
                            otp = sms.otp || extractOtpFromHtml(result$, resultText) || otp;
                            const profileFinalPath = new URL(profileResponse.finalUrl).pathname;
                            report(
                                'PROFILE_RESULT',
                                sms.command
                                    ? 'Đã tìm thấy cú pháp SMS trong trang cá nhân.'
                                    : reachedProfile
                                        ? 'Đã xác nhận session tại trang cá nhân nhưng chưa thấy cú pháp SMS.'
                                        : `Không vào được trang cá nhân; trang cuối: ${profileFinalPath}.`,
                                sms.command || reachedProfile ? 'success' : 'error'
                            );
                        } catch (error) {
                            report('PROFILE_ERROR', `Không tải được trang cá nhân: ${publicErrorMessage(error)}`, 'warning');
                            // Không fetch được trang profile → giữ nguyên kết quả đăng nhập
                        }
                    }
                }

                if (sms.command) {
                    const serializedJar = await jar.serialize();
                    report('SUCCESS', 'API login thành công và đã lấy đủ cú pháp SMS.', 'success');
                    return {
                        status: ACCOUNT_STATUS.SUCCESS,
                        otp: sms.otp || otp || '-',
                        smsCommand: sms.command,
                        smsDestination: sms.destination,
                        sessionCookies: Array.isArray(serializedJar.cookies)
                            ? serializedJar.cookies
                            : [],
                        message: 'Đăng nhập và lấy cú pháp SMS thành công'
                    };
                }
                if (authenticated) {
                    report('NO_SMS', 'Đăng nhập thành công nhưng chưa lấy được cú pháp SMS.', 'warning');
                    return {
                        status: ACCOUNT_STATUS.NO_OTP,
                        otp: otp || '-',
                        smsCommand: '',
                        smsDestination: '',
                        message: 'Đăng nhập thành công nhưng chưa lấy được cú pháp SMS'
                    };
                }

                report('FAILED', 'Không xác nhận được đăng nhập thành công.', 'error');
                return {
                    status: ACCOUNT_STATUS.FAILED,
                    otp: '-',
                    message: 'Không xác nhận được đăng nhập thành công; không đánh dấu thành công giả'
                };
            } catch (error) {
                if (error?.code === 'ERR_CANCELED' || error?.name === 'CanceledError') throw error;
                lastError = publicErrorMessage(error);
                report('ERROR', `Lần ${attempt}/3: ${lastError}`, 'error');

                const solverError = /^Solverify|^Ảnh CAPTCHA/.test(error?.message || '');
                const structuralError = /form đăng nhập|ô tài khoản|domain lạ|CAPTCHA nhưng/.test(error?.message || '');
                if (solverError || structuralError || attempt === 3) break;
                await new Promise(resolve => setTimeout(resolve, attempt * 800));
            }
        }

        return {
            status: ACCOUNT_STATUS.FAILED,
            otp: '-',
            message: lastError || 'Đăng nhập thất bại'
        };
    }

    static defaultHeaders() {
        return {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
            'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.7,en;q=0.6',
            'Cache-Control': 'no-cache'
        };
    }

    static extractOtpFromHtml($, textContent) {
        return extractOtpFromHtml($, textContent);
    }

    static extractSmsDetailsFromHtml($, textContent) {
        return extractSmsDetailsFromHtml($, textContent);
    }

    static isAuthenticatedPage($, textContent) {
        return isAuthenticatedPage($, textContent);
    }

    static classifyPageError($, textContent, pageUrl) {
        return classifyPageError($, textContent, pageUrl);
    }

    static buildLoginPayload($, form, account, captchaCode = '') {
        return buildLoginPayload($, form, account, captchaCode);
    }

    static validateNroLoginPayload(payload, options) {
        return validateNroLoginPayload(payload, options);
    }
}

module.exports = NroLoginService;
