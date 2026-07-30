const axios = require('axios');
const cheerio = require('cheerio');
const { wrapper } = require('axios-cookiejar-support');
const { CookieJar } = require('tough-cookie');

/**
 * Service xử lý Đăng Nhập & Bóc tách mã xác thực trên NgocRongOnline.com (Hỗ trợ Proxy)
 */
class NroLoginService {
    /**
     * Chuẩn hóa chuỗi Proxy → trả về object { host, port, auth? } cho axios
     * Hỗ trợ: ip:port, ip:port:user:pass, http://user:pass@ip:port
     */
    static normalizeProxy(proxyStr) {
        if (!proxyStr) return null;
        let str = proxyStr.trim();
        if (!str) return null;

        // Nếu dạng ip:port:user:pass (4 phần)
        const simpleParts = str.split(':');
        if (simpleParts.length === 4 && !str.includes('://')) {
            return `http://${simpleParts[2]}:${simpleParts[3]}@${simpleParts[0]}:${simpleParts[1]}`;
        }
        // Nếu dạng ip:port
        if (simpleParts.length === 2 && !str.includes('://')) {
            return `http://${simpleParts[0]}:${simpleParts[1]}`;
        }
        return str;
    }

    /**
     * Parse proxy URL string → axios proxy config object
     */
    static parseProxyForAxios(proxyUrl) {
        if (!proxyUrl) return null;
        try {
            const url = new URL(proxyUrl);
            const config = {
                protocol: url.protocol.replace(':', ''),
                host: url.hostname,
                port: Number(url.port) || 8080
            };
            if (url.username) {
                config.auth = {
                    username: decodeURIComponent(url.username),
                    password: decodeURIComponent(url.password || '')
                };
            }
            return config;
        } catch (_) {
            return null;
        }
    }

    /**
     * @param {Object} account { username, password, server, proxy }
     * @param {Object} solverifyService Instance của SolverifyService
     * @param {Object} options Options nâng cao (targetUrl, userAgent)
     */
    static async processAccount(account, solverifyService, options = {}) {
        const jar = new CookieJar();
        const axiosConfig = {
            jar,
            withCredentials: true,
            timeout: 35000,
            maxRedirects: 10,
            headers: {
                'User-Agent': options.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
                'Cache-Control': 'no-cache'
            }
        };

        // Thiết lập Proxy dùng axios native proxy config (tương thích với axios-cookiejar-support v5)
        const proxyUrl = NroLoginService.normalizeProxy(account.proxy);
        if (proxyUrl) {
            const proxyConfig = NroLoginService.parseProxyForAxios(proxyUrl);
            if (proxyConfig) {
                axiosConfig.proxy = proxyConfig;
            } else {
                return {
                    status: 'FAILED',
                    message: `Lỗi định dạng Proxy: ${proxyUrl}`,
                    otp: '-'
                };
            }
        }

        const client = wrapper(axios.create(axiosConfig));

        // ─── URL mới: trang đăng nhập forum ───────────────────────────────
        const baseUrl  = options.baseUrl  || 'https://forum.ngocrongonline.com';
        const loginUrl = options.loginUrl || `${baseUrl}/app/dang-nhap`;

        // Turnstile sitekey cố định của trang (backup nếu không parse được)
        const TURNSTILE_SITEKEY = '0x4AAAAAAB0ZP2LlQgl9JHy7';

        let lastError = '';
        const maxRetries = 3;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                // ─── 1. Tải trang đăng nhập để lấy hidden fields ─────────────
                const getResp = await client.get(loginUrl, {
                    headers: { 'Referer': baseUrl }
                });
                const $ = cheerio.load(getResp.data);

                // Lấy hidden fields: ts và keyLog
                const tsValue     = $('input[name="ts"]').val()     || $('input[name="ts"]').attr('value')     || '';
                const keyLogValue = $('input[name="keyLog"]').val() || $('input[name="keyLog"]').attr('value') || '';

                // Detect Turnstile sitekey từ HTML (ưu tiên parse, fallback hardcoded)
                const sitekeyMatch = getResp.data.match(/data-sitekey="([^"]+)"/);
                const sitekey = (sitekeyMatch && sitekeyMatch[1]) ? sitekeyMatch[1] : TURNSTILE_SITEKEY;

                // ─── 2. Kiểm tra có captcha image cũ không (OCR) ─────────────
                let captchaImgSrc = $('#captcha, img[src*="captcha"], img[src*="Capcha"], img[src*="code"]').attr('src');
                let captchaCode   = '';

                if (captchaImgSrc && solverifyService) {
                    // Xử lý image captcha OCR (legacy fallback)
                    if (!captchaImgSrc.startsWith('http')) {
                        captchaImgSrc = new URL(captchaImgSrc, baseUrl).href;
                    }
                    const imgResp   = await client.get(captchaImgSrc, { responseType: 'arraybuffer' });
                    const base64Img = Buffer.from(imgResp.data, 'binary').toString('base64');
                    captchaCode = await solverifyService.solveImageCaptcha(base64Img);
                }

                // ─── 3. Giải Cloudflare Turnstile ────────────────────────────
                let turnstileToken = '';
                const hasTurnstile = getResp.data.includes('cf-turnstile') || getResp.data.includes('challenges.cloudflare.com/turnstile');

                if (hasTurnstile && solverifyService) {
                    // Parse proxy để truyền vào Solverify (tùy chọn)
                    let solverProxy = null;
                    if (proxyUrl) {
                        try {
                            const u = new URL(proxyUrl);
                            solverProxy = {
                                type:     'http',
                                address:  u.hostname,
                                port:     Number(u.port) || 8080,
                                login:    u.username ? decodeURIComponent(u.username) : '',
                                password: u.password ? decodeURIComponent(u.password) : ''
                            };
                        } catch (_) { /* dùng proxy hệ thống của Solverify */ }
                    }
                    turnstileToken = await solverifyService.solveTurnstile(loginUrl, sitekey, solverProxy);
                } else if (hasTurnstile && !solverifyService) {
                    return {
                        status:  'FAILED',
                        message: 'Trang yêu cầu Turnstile captcha nhưng chưa cấu hình Solverify API Key',
                        otp:     '-'
                    };
                }

                // ─── 4. Chuẩn bị payload POST đăng nhập ──────────────────────
                const postData = new URLSearchParams();

                // Hidden fields từ trang
                if (tsValue)     postData.append('ts',     tsValue);
                if (keyLogValue) postData.append('keyLog', keyLogValue);

                // Thông tin tài khoản (đúng field name của trang mới)
                postData.append('user', account.username);
                postData.append('pass', account.password);
                if (account.server) {
                    postData.append('server', account.server);
                }

                // Captcha tokens
                if (turnstileToken) {
                    postData.append('cf-turnstile-response', turnstileToken);
                }
                if (captchaCode) {
                    postData.append('captcha', captchaCode);
                    postData.append('capcha',  captchaCode);
                    postData.append('vcode',   captchaCode);
                }

                // ─── 5. Gửi POST đăng nhập ───────────────────────────────────
                const formAction = $('form').attr('action');
                const targetPostUrl = formAction && formAction.startsWith('http')
                    ? formAction
                    : loginUrl;

                const postResp = await client.post(targetPostUrl, postData.toString(), {
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'Referer':      loginUrl,
                        'Origin':       baseUrl
                    }
                });

                const post$    = cheerio.load(postResp.data);
                const pageText = post$.text();

                // ─── 6. Kiểm tra lỗi captcha / tài khoản ────────────────────
                if (
                    pageText.includes('Sai mã xác thực') ||
                    pageText.includes('Sai captcha') ||
                    pageText.includes('Captcha không đúng') ||
                    pageText.includes('captcha') && pageText.includes('sai')
                ) {
                    lastError = `Sai Captcha (Lần ${attempt}/${maxRetries})`;
                    continue;
                }

                if (
                    pageText.includes('Sai mật khẩu') ||
                    pageText.includes('Tài khoản không tồn tại') ||
                    pageText.includes('Mật khẩu không đúng') ||
                    pageText.includes('sai mật khẩu') ||
                    pageText.includes('không chính xác')
                ) {
                    return {
                        status:  'FAILED',
                        message: 'Tài khoản hoặc mật khẩu không chính xác',
                        otp:     '-'
                    };
                }

                // ─── 7. Trích xuất Mã Xác Thực (OTP) ────────────────────────
                let otpCode = NroLoginService.extractOtpFromHtml(post$, pageText);

                // Nếu chưa có OTP, thử lấy từ trang profile/thông tin tài khoản
                if (!otpCode) {
                    const profileUrls = [
                        `${baseUrl}/app/thong-tin`,
                        `${baseUrl}/app/index.php?for=profile`,
                        `${baseUrl}/app/profile`
                    ];
                    for (const profileUrl of profileUrls) {
                        try {
                            const profileResp = await client.get(profileUrl, {
                                headers: { 'Referer': loginUrl }
                            });
                            const profile$ = cheerio.load(profileResp.data);
                            otpCode = NroLoginService.extractOtpFromHtml(profile$, profile$.text());
                            if (otpCode) break;
                        } catch (_) { /* ignore */ }
                    }
                }

                if (otpCode) {
                    return {
                        status:  'SUCCESS',
                        message: 'Đăng nhập & Lấy mã thành công',
                        otp:     otpCode
                    };
                } else {
                    // Kiểm tra xem có đăng nhập thành công không
                    const isLoggedIn =
                        postResp.data.includes('dang-xuat') ||
                        postResp.data.includes('dang-ky') === false && postResp.data.includes('thong-tin') ||
                        pageText.includes('Đăng xuất') ||
                        pageText.includes('Tài khoản:') ||
                        pageText.includes('Chào mừng');

                    return {
                        status:  'SUCCESS',
                        message: isLoggedIn
                            ? 'Đăng nhập thành công (Không tìm thấy OTP)'
                            : 'Đăng nhập có thể thành công (Không có OTP)',
                        otp: 'Không có OTP'
                    };
                }

            } catch (err) {
                lastError = err.message;
            }
        }

        return {
            status:  'FAILED',
            message: lastError || 'Đăng nhập thất bại',
            otp:     '-'
        };
    }

    static extractOtpFromHtml($, textContent) {
        const otpSelectors = [
            '#otp', '.otp-code', '#verification-code', '.verification-code',
            '#code', '.code-auth', 'span[id*="code"]', 'b[id*="code"]'
        ];

        for (const selector of otpSelectors) {
            const val = $(selector).text().trim() || $(selector).val();
            if (val && val.length >= 4) {
                return val;
            }
        }

        const patterns = [
            /Mã\s*xác\s*thực\s*:\s*([A-Za-z0-9]{4,8})/i,
            /Mã\s*OTP\s*:\s*([A-Za-z0-9]{4,8})/i,
            /Code\s*:\s*([A-Za-z0-9]{4,8})/i,
            /Mã\s*bảo\s*mật\s*:\s*([A-Za-z0-9]{4,8})/i
        ];

        for (const pattern of patterns) {
            const match = textContent.match(pattern);
            if (match && match[1]) {
                return match[1].trim();
            }
        }

        return null;
    }
}

module.exports = NroLoginService;
