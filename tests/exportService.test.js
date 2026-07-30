'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExportService = require('../src/core/exportService');

test('xuất SMS only mỗi tài khoản một cú pháp', () => {
    const output = ExportService.generateTxt([
        { status: 'SUCCESS', smsCommand: 'GO NRO-XT account1 ABC12345' },
        { status: 'NO_OTP', smsCommand: '' },
        { status: 'SUCCESS', smsCommand: 'GO NRO-XT account2 DEF67890' }
    ], 'sms_only');
    assert.equal(
        output,
        'GO NRO-XT account1 ABC12345\r\nGO NRO-XT account2 DEF67890'
    );
});
