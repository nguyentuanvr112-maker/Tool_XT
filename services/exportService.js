const STATUS_LABELS = {
    PENDING: 'Chờ xử lý',
    MANUAL: 'Đang nhập thủ công',
    SUCCESS: 'Thành công',
    FAILED: 'Không lấy được mã'
};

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
            ['STT', 'Tài khoản', 'Server', 'Trạng thái', 'Mã xác thực', 'Ghi chú', 'Thời gian']
                .map(header),
            ...accounts.map((account, index) => [
                index + 1,
                account.username || '-',
                account.server || '-',
                STATUS_LABELS[account.status] || account.status || '-',
                account.otp || '-',
                account.message || '-',
                account.timestamp || '-'
            ])
        ];

        return writeExcelFile(data).toBuffer();
    }

    static generateTxt(accounts, format = 'full') {
        return accounts
            .map(account => {
                if (format === 'otp_only') {
                    return account.otp && account.otp !== '-' ? account.otp : null;
                }

                return [
                    account.username || '-',
                    account.server || '-',
                    account.otp || '-',
                    STATUS_LABELS[account.status] || account.status || '-'
                ].join('|');
            })
            .filter(Boolean)
            .join('\r\n');
    }
}

module.exports = ExportService;
