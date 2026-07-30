'use strict';

const LOGIN_URL = 'https://forum.ngocrongonline.com/app/dang-nhap';
const LOGIN_ORIGIN = 'https://forum.ngocrongonline.com';
const PROFILE_URL = 'https://forum.ngocrongonline.com/app/thong-tin-ca-nhan';
const SOLVERIFY_API_HOST = 'https://solver.solverify.net';

const ACCOUNT_STATUS = Object.freeze({
    PENDING: 'PENDING',
    AUTO_RUNNING: 'AUTO_RUNNING',
    MANUAL: 'MANUAL',
    SUCCESS: 'SUCCESS',
    NO_OTP: 'NO_OTP',
    FAILED: 'FAILED'
});

const STATUS_LABELS = Object.freeze({
    PENDING: 'Chờ xử lý',
    AUTO_RUNNING: 'Đang chạy',
    MANUAL: 'Đang nhập thủ công',
    SUCCESS: 'Thành công',
    NO_OTP: 'Đăng nhập được, không có OTP',
    FAILED: 'Thất bại'
});

module.exports = {
    ACCOUNT_STATUS,
    LOGIN_ORIGIN,
    LOGIN_URL,
    PROFILE_URL,
    SOLVERIFY_API_HOST,
    STATUS_LABELS
};
