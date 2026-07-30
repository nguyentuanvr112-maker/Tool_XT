'use strict';

const { ACCOUNT_STATUS } = require('./constants');

function normalizeText(value) {
    return String(value || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

function extractOtp(observation) {
    const candidates = Array.isArray(observation?.otpCandidates)
        ? observation.otpCandidates
        : [];
    for (const rawCandidate of candidates) {
        const candidate = String(rawCandidate || '').trim();
        if (/^[A-Za-z0-9]{4,64}$/.test(candidate)) return candidate;
        const embedded = candidate.match(/(?:Mã\s*(?:xác\s*thực|OTP|bảo\s*mật)|Verification\s*code)\s*:\s*([A-Za-z0-9]{4,64})/i);
        if (embedded?.[1]) return embedded[1];
    }

    const pageText = String(observation?.text || '');
    const patterns = [
        /Mã\s*xác\s*thực\s*:\s*([A-Za-z0-9]{4,64})/i,
        /Mã\s*OTP\s*:\s*([A-Za-z0-9]{4,64})/i,
        /Mã\s*bảo\s*mật\s*:\s*([A-Za-z0-9]{4,64})/i,
        /Verification\s*code\s*:\s*([A-Za-z0-9]{4,64})/i
    ];
    for (const pattern of patterns) {
        const match = pageText.match(pattern);
        if (match?.[1]) return match[1];
    }
    return '';
}

function extractSmsDetails(observation) {
    const candidates = [
        ...(Array.isArray(observation?.smsCandidates) ? observation.smsCandidates : []),
        observation?.text || ''
    ].map(value => String(value || ''));

    const hasSmsLabel = candidates.some(candidate => {
        return normalizeText(candidate).includes('cu phap sms soan');
    });
    if (!hasSmsLabel) return { command: '', destination: '', otp: '' };

    const destination = candidates
        .map(candidate => {
            return candidate.match(/Gửi\s*đến\s*tổng\s*đài\s*:\s*(\d{3,10})/i)
                || candidate.match(/Gui\s*den\s*tong\s*dai\s*:\s*(\d{3,10})/i);
        })
        .find(Boolean)?.[1] || '';

    for (const candidate of candidates) {
        const commandMatch = candidate.match(/\bGO\s+NRO\s*[-‐‑‒–—−]\s*XT\s+([^\s]+)\s+([A-Za-z0-9]{4,64})\b/i);
        if (!commandMatch) continue;
        return {
            command: `GO NRO-XT ${commandMatch[1]} ${commandMatch[2]}`,
            destination,
            otp: commandMatch[2]
        };
    }
    return { command: '', destination: '', otp: '' };
}

function classifyLoginObservation(observation = {}) {
    const text = normalizeText(observation.text);
    const sms = extractSmsDetails(observation);
    if (sms.command) {
        return {
            kind: 'success',
            status: ACCOUNT_STATUS.SUCCESS,
            otp: sms.otp,
            smsCommand: sms.command,
            smsDestination: sms.destination,
            message: 'Đã lấy cú pháp SMS trong Thông tin cá nhân'
        };
    }

    let onLoginPage = Boolean(observation.hasPasswordField);
    try {
        onLoginPage = onLoginPage || new URL(observation.url).pathname.includes('/app/dang-nhap');
    } catch {
        // URL trống trong một số lần trang đang chuyển hướng.
    }

    if (onLoginPage && [
        'sai mat khau',
        'mat khau khong dung',
        'tai khoan khong ton tai',
        'thong tin dang nhap khong chinh xac',
        'tai khoan hoac mat khau khong chinh xac'
    ].some(marker => text.includes(marker))) {
        return {
            kind: 'failed',
            status: ACCOUNT_STATUS.FAILED,
            otp: '-',
            message: 'Tài khoản hoặc mật khẩu không chính xác'
        };
    }

    if (onLoginPage && [
        'tai khoan bi khoa',
        'tai khoan da bi khoa',
        'account is locked'
    ].some(marker => text.includes(marker))) {
        return {
            kind: 'failed',
            status: ACCOUNT_STATUS.FAILED,
            otp: '-',
            message: 'Tài khoản đang bị khóa'
        };
    }

    const otp = extractOtp(observation);
    const authenticated = !onLoginPage && Boolean(
        observation.hasLogout
        || observation.hasUserMarker
        || observation.hasUserMenu
        || text.includes('dang xuat')
        || text.includes('thong tin tai khoan')
        || text.includes('thong tin ca nhan')
        || text.includes('chao mung')
        || text.includes('diem tich luy')
        || text.includes('cu phap sms')
        || otp
    );
    return {
        kind: authenticated ? 'authenticated' : 'waiting',
        authenticated,
        otp: otp || '-',
        profileUrl: String(observation.profileUrl || ''),
        captchaKind: String(observation.captchaKind || '')
    };
}

function buildLoginObservationScript() {
    return `(() => {
        'use strict';
        const otpSelectors = [
            '#otp',
            '.otp-code',
            '#verification-code',
            '.verification-code',
            '[data-otp]',
            '.code-auth'
        ];
        const otpCandidates = [];
        for (const selector of otpSelectors) {
            for (const element of document.querySelectorAll(selector)) {
                otpCandidates.push(
                    element.getAttribute('data-otp')
                    || element.value
                    || element.textContent
                    || ''
                );
            }
        }
        const normalize = value => String(value || '')
            .normalize('NFD')
            .replace(/[\\u0300-\\u036f]/g, '')
            .toLowerCase()
            .replace(/\\s+/g, ' ')
            .trim();
        const smsCandidates = [];
        for (const element of document.querySelectorAll('h2.select-all.font-mono, h2.select-all, h2.font-mono')) {
            const command = String(element.innerText || element.textContent || '').trim();
            const container = String(element.parentElement?.innerText || element.parentElement?.textContent || '').trim();
            if (command) smsCandidates.push(command);
            if (container) smsCandidates.push(container);
        }
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let textNode = walker.nextNode();
        while (textNode && smsCandidates.length < 25) {
            const value = normalize(textNode.nodeValue);
            if (value.includes('cu phap sms soan') || value.includes('go nro-xt')) {
                let element = textNode.parentElement;
                for (let depth = 0; element && depth < 6; depth += 1) {
                    const candidate = String(element.innerText || element.textContent || '').trim();
                    if (candidate && candidate.length <= 12000) smsCandidates.push(candidate);
                    element = element.parentElement;
                }
            }
            textNode = walker.nextNode();
        }
        const profileLink = Array.from(document.querySelectorAll('a[href]')).find(element => {
            const text = normalize(element.textContent);
            const href = normalize(element.getAttribute('href'));
            return text.includes('thong tin ca nhan')
                || text.includes('thong tin tai khoan')
                || text.includes('tai khoan')
                || href.includes('thong-tin-ca-nhan')
                || href.includes('thong-tin-tai-khoan')
                || href.includes('/app/thong-tin');
        });
        let profileUrl = '';
        if (profileLink) {
            try {
                profileUrl = new URL(profileLink.getAttribute('href'), location.href).href;
            } catch {
                profileUrl = '';
            }
        }
        const hasTurnstile = Boolean(
            document.querySelector('iframe[src*="turnstile"], input[name="cf-turnstile-response"], .cf-turnstile')
        );
        const hasImageCaptcha = Boolean(
            document.querySelector('img[id*="captcha" i], img[class*="captcha" i], img[src*="captcha" i], img[src*="capcha" i]')
        );
        return {
            url: location.href,
            text: String(document.body?.innerText || '').slice(0, 200000),
            otpCandidates,
            smsCandidates: Array.from(new Set(smsCandidates)),
            profileUrl,
            captchaKind: hasTurnstile ? 'turnstile' : hasImageCaptcha ? 'image' : '',
            hasPasswordField: Boolean(document.querySelector('input[type="password"]')),
            hasLogout: Boolean(document.querySelector(
                'a[href*="dang-xuat"], a[href*="logout"], a[href*="signout"], '
                + 'button[onclick*="logout"], .logout-btn, .dang-xuat'
            )),
            hasUserMarker: Boolean(document.querySelector(
                '[data-user], .user-name, .account-name, .profile-user, '
                + '.user-info, .user-avatar, .username, nav .user'
            )),
            hasUserMenu: Boolean(document.querySelector(
                'a[href*="thong-tin-ca-nhan"], a[href*="thong-tin-tai-khoan"], '
                + 'a[href*="/app/profile"], .nav-profile, .profile-link'
            ))
        };
    })()`;
}

module.exports = {
    buildLoginObservationScript,
    classifyLoginObservation,
    extractOtp,
    extractSmsDetails,
    normalizeText
};
