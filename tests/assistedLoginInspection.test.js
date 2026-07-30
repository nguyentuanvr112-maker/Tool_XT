'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    buildLoginObservationScript,
    classifyLoginObservation
} = require('../src/core/assistedLoginInspection');

test('nhận OTP nhưng tiếp tục chờ cú pháp SMS', () => {
    const result = classifyLoginObservation({
        text: 'Xin chào. Mã xác thực: A12B34',
        otpCandidates: []
    });
    assert.equal(result.kind, 'authenticated');
    assert.equal(result.otp, 'A12B34');
});

test('trích xuất đúng cú pháp SMS, OTP và tổng đài như trang Thông tin cá nhân', () => {
    const result = classifyLoginObservation({
        text: `
            2. SOẠN TIN NHẮN SMS THEO CÚ PHÁP
            MÃ OTP XÁC MINH
            z F b n d o 0 4
            Cú pháp SMS soạn:
            GO NRO-XT
            02266317409 zFbndo04
            Gửi đến tổng đài: 6020
        `
    });
    assert.equal(result.kind, 'success');
    assert.equal(result.status, 'SUCCESS');
    assert.equal(result.otp, 'zFbndo04');
    assert.equal(result.smsCommand, 'GO NRO-XT 02266317409 zFbndo04');
    assert.equal(result.smsDestination, '6020');
});

test('trích xuất đúng nội dung động từ thẻ h2 thực tế, không hard-code tài khoản', () => {
    const result = classifyLoginObservation({
        text: 'Cú pháp SMS soạn: Gửi đến tổng đài: 6020',
        smsCandidates: [
            'GO NRO-XT 02266317409 WJAZeUAu'
        ]
    });
    assert.equal(result.smsCommand, 'GO NRO-XT 02266317409 WJAZeUAu');
    assert.equal(result.otp, 'WJAZeUAu');
    assert.equal(result.smsDestination, '6020');
});

test('trích xuất được khi nhãn, lệnh và tổng đài nằm ở các phần tử khác nhau', () => {
    const result = classifyLoginObservation({
        text: 'Thông tin tài khoản',
        smsCandidates: [
            'Cú pháp SMS soạn:',
            'GO NRO–XT email@example.com Ab12Cd34',
            'Gửi đến tổng đài: 6020'
        ],
        hasLogout: true
    });
    assert.equal(result.kind, 'success');
    assert.equal(result.smsCommand, 'GO NRO-XT email@example.com Ab12Cd34');
    assert.equal(result.smsDestination, '6020');
});

test('nhận đăng nhập thành công nhưng tiếp tục chờ OTP', () => {
    const result = classifyLoginObservation({
        text: 'Thông tin tài khoản',
        hasLogout: true,
        otpCandidates: []
    });
    assert.equal(result.kind, 'authenticated');
    assert.equal(result.authenticated, true);
});

test('không đánh dấu thành công khi form đăng nhập vẫn đang chờ Turnstile', () => {
    const result = classifyLoginObservation({
        text: 'Đăng nhập tài khoản. Sử dụng tài khoản Ngọc Rồng để tiếp tục.',
        hasPasswordField: true,
        hasLogout: false,
        hasUserMarker: false
    });
    assert.equal(result.kind, 'waiting');
});

test('không nhận nhầm menu chung hoặc OTP trên trang đăng nhập là session hợp lệ', () => {
    const result = classifyLoginObservation({
        url: 'https://forum.ngocrongonline.com/app/dang-nhap',
        text: 'Đăng nhập tài khoản. Mã OTP: ABC12345',
        hasPasswordField: true,
        hasUserMenu: true,
        hasLogout: false
    });
    assert.equal(result.kind, 'waiting');
    assert.equal(result.authenticated, false);
});

test('nhận lỗi sai thông tin đăng nhập', () => {
    const result = classifyLoginObservation({
        url: 'https://forum.ngocrongonline.com/app/dang-nhap',
        text: 'Tài khoản hoặc mật khẩu không chính xác',
        hasPasswordField: true
    });
    assert.equal(result.kind, 'failed');
    assert.equal(result.status, 'FAILED');
});

test('không nhận câu chữ trong bài diễn đàn là lỗi đăng nhập', () => {
    const result = classifyLoginObservation({
        url: 'https://forum.ngocrongonline.com/app/dien-dan-0',
        text: 'Bài viết hướng dẫn khi tài khoản hoặc mật khẩu không chính xác',
        hasPasswordField: false,
        hasLogout: true
    });
    assert.equal(result.kind, 'authenticated');
});

test('script quan sát không tự bấm hoặc submit form', () => {
    const script = buildLoginObservationScript();
    assert.equal(/\.click\s*\(|\.submit\s*\(|requestSubmit\s*\(/.test(script), false);
    assert.match(script, /otpCandidates/);
    assert.match(script, /profileUrl/);
    assert.match(script, /captchaKind/);
    assert.match(script, /createTreeWalker/);
    assert.match(script, /h2\.select-all\.font-mono/);
    assert.match(script, /200000/);
});
