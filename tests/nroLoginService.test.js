'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');
const NroLoginService = require('../src/core/nroLoginService');

test('trích xuất OTP từ selector rõ ràng', () => {
    const $ = cheerio.load('<div class="otp-code">A12B34</div>');
    assert.equal(NroLoginService.extractOtpFromHtml($, $.text()), 'A12B34');
});

test('trích xuất OTP từ nội dung tiếng Việt', () => {
    const html = '<main>Mã xác thực: 839201</main>';
    const $ = cheerio.load(html);
    assert.equal(NroLoginService.extractOtpFromHtml($, $.text()), '839201');
});

test('không nhận chuỗi ngắn hoặc text chung làm OTP', () => {
    const $ = cheerio.load('<div id="code">abc</div><p>Code nguồn ứng dụng</p>');
    assert.equal(NroLoginService.extractOtpFromHtml($, $.text()), null);
});

test('nhận diện trang đã đăng nhập bằng nút đăng xuất', () => {
    const $ = cheerio.load('<header><a href="/app/dang-xuat">Đăng xuất</a></header>');
    assert.equal(NroLoginService.isAuthenticatedPage($, $.text()), true);
});

test('không nhận trang đăng nhập làm trang đã xác thực', () => {
    const $ = cheerio.load('<form><input name="user"><input type="password" name="pass"><button>Đăng nhập</button></form>');
    assert.equal(NroLoginService.isAuthenticatedPage($, $.text()), false);
});

test('không nhận câu khóa tài khoản trong bài diễn đàn là lỗi đăng nhập', () => {
    const $ = cheerio.load(`
        <main>
            <article>Cách xử lý khi tài khoản bị khóa và quên mật khẩu.</article>
        </main>
    `);
    assert.equal(
        NroLoginService.classifyPageError(
            $,
            $.text(),
            'https://forum.ngocrongonline.com/app/dien-dan-0'
        ),
        ''
    );
});

test('vẫn nhận lỗi khóa tài khoản khi máy chủ trả trên trang đăng nhập', () => {
    const $ = cheerio.load(`
        <main>
            <div class="alert">Tài khoản đã bị khóa</div>
            <form action="/app/dang-nhap">
                <input name="user">
                <input type="password" name="pass">
            </form>
        </main>
    `);
    assert.equal(
        NroLoginService.classifyPageError(
            $,
            $.text(),
            'https://forum.ngocrongonline.com/app/dang-nhap'
        ),
        'LOCKED'
    );
});

test('không nhận câu đăng xuất trong nội dung bài viết là session đăng nhập', () => {
    const $ = cheerio.load('<article>Hướng dẫn đăng xuất và xem thông tin tài khoản</article>');
    assert.equal(NroLoginService.isAuthenticatedPage($, $.text()), false);
});

test('tạo đúng payload form POST đăng nhập NRO đã ghi nhận từ trình duyệt', () => {
    const $ = cheerio.load(`
        <form action="/app/dang-nhap" method="post">
            <input type="hidden" name="ts" value="1785395254">
            <input type="hidden" name="keyLog" value="20f7c06193cdcbb48ab31b7752cc0f3e694500d4b2588765859893da72cd2c1a">
            <input name="user">
            <input type="password" name="pass">
            <select name="server"><option value="6">Vũ trụ 6</option></select>
            <input type="hidden" name="cf-turnstile-response" value="">
        </form>
    `);
    const form = $('form').first();
    const payload = NroLoginService.buildLoginPayload($, form, {
        username: 'account-example',
        password: 'password-example',
        server: '6'
    });
    payload.set('cf-turnstile-response', 'turnstile-token-example-value');

    assert.equal(payload.get('ts'), '1785395254');
    assert.equal(payload.get('keyLog'), '20f7c06193cdcbb48ab31b7752cc0f3e694500d4b2588765859893da72cd2c1a');
    assert.equal(payload.get('user'), 'account-example');
    assert.equal(payload.get('pass'), 'password-example');
    assert.equal(payload.get('server'), '6');
    assert.equal(payload.get('cf-turnstile-response'), 'turnstile-token-example-value');
    assert.doesNotThrow(() => {
        NroLoginService.validateNroLoginPayload(payload, { requireTurnstile: true });
    });
});

test('không gọi API login nếu form thiếu ts hoặc keyLog động', () => {
    const payload = new URLSearchParams({
        user: 'account-example',
        pass: 'password-example',
        server: '6',
        'cf-turnstile-response': 'turnstile-token-example-value'
    });
    assert.throws(
        () => NroLoginService.validateNroLoginPayload(payload, { requireTurnstile: true }),
        /ts, keyLog/
    );
});

test('không gọi API login với token Turnstile rỗng hoặc quá ngắn', () => {
    const payload = new URLSearchParams({
        ts: '1785395254',
        keyLog: '20f7c06193cdcbb48ab31b7752cc0f3e694500d4b2588765859893da72cd2c1a',
        user: 'account-example',
        pass: 'password-example',
        server: '6',
        'cf-turnstile-response': 'short'
    });
    assert.throws(
        () => NroLoginService.validateNroLoginPayload(payload, { requireTurnstile: true }),
        /Token Turnstile/
    );
});

test('nhánh HTTP cũng trích xuất đầy đủ cú pháp SMS động từ trang cá nhân', () => {
    const $ = cheerio.load(`
        <section>
            <p>Cú pháp SMS soạn:</p>
            <h2 class="font-black select-all font-mono">
                GO NRO-XT
                02266317409
                WJAZeUAu
            </h2>
            <p>Gửi đến tổng đài: 6020</p>
        </section>
    `);
    const result = NroLoginService.extractSmsDetailsFromHtml($, $.text());
    assert.deepEqual(result, {
        command: 'GO NRO-XT 02266317409 WJAZeUAu',
        destination: '6020',
        otp: 'WJAZeUAu'
    });
});
