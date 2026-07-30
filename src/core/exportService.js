'use strict';

const { STATUS_LABELS } = require('./constants');

function spreadsheetSafe(value) {
    const text = String(value ?? '-');
    return /^[=+\-@]/.test(text) ? `'${text}` : text;
}

class ExportService {
    static async generateExcel(accounts) {
        const { default: writeExcelFile } = await import('write-excel-file/node');
        const header = value => ({
            value,
            fontWeight: 'bold',
            backgroundColor: '#2563EB',
            textColor: '#FFFFFF'
        });

        const data = [
            ['STT', 'Tài khoản', 'Server', 'Proxy', 'Trạng thái', 'Mã xác thực', 'Cú pháp SMS', 'Tổng đài', 'Ghi chú', 'Thời gian']
                .map(header),
            ...accounts.map((account, index) => [
                index + 1,
                spreadsheetSafe(account.username),
                spreadsheetSafe(account.server),
                spreadsheetSafe(account.proxyLabel || '-'),
                STATUS_LABELS[account.status] || spreadsheetSafe(account.status),
                spreadsheetSafe(account.otp || '-'),
                spreadsheetSafe(account.smsCommand || '-'),
                spreadsheetSafe(account.smsDestination || '-'),
                spreadsheetSafe(account.message || '-'),
                spreadsheetSafe(account.timestamp || '-')
            ])
        ];

        return writeExcelFile(data).toBuffer();
    }

    static generateTxt(accounts, format = 'full') {
        return accounts
            .map(account => {
                if (format === 'otp_only') {
                    return account.status === 'SUCCESS' && account.otp && account.otp !== '-'
                        ? account.otp
                        : null;
                }
                if (format === 'sms_only') {
                    return account.smsCommand || null;
                }
                return [
                    account.username || '-',
                    account.server || '-',
                    account.otp || '-',
                    account.smsCommand || '-',
                    account.smsDestination || '-',
                    STATUS_LABELS[account.status] || account.status || '-'
                ].join('|');
            })
            .filter(Boolean)
            .join('\r\n');
    }
}

module.exports = ExportService;
