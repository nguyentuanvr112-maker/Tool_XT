# Tool XT Desktop v3.2.7

Ứng dụng Electron chạy trực tiếp trên Windows, không mở web server localhost.

## Chức năng

- Nhập và quản lý tài khoản NRO.
- Reset toàn bộ dữ liệu kết quả về trạng thái ban đầu mà vẫn giữ tài khoản, mật khẩu, server và proxy đã gán.
- Đăng nhập thủ công trong cửa sổ NRO cô lập: app tự điền tài khoản/mật khẩu đã lưu, người dùng hoàn thành Turnstile và tự bấm đăng nhập; app vẫn tự mở Thông tin cá nhân và lưu cú pháp SMS.
- Nút Chạy giữ phiên trình duyệt riêng theo tài khoản, server và proxy để dùng lại phiên còn hiệu lực ở lần chạy sau.
- Chạy tự động hỗ trợ theo một tài khoản, khoảng STT hay toàn bộ: mặc định luôn mở trình duyệt, tự điền form, chờ người dùng bấm đăng nhập, phát hiện session, mở Thông tin cá nhân rồi chuyển sang tài khoản kế tiếp.
- Tự lấy và lưu riêng cú pháp SMS, OTP và tổng đài của từng tài khoản; hỗ trợ sao chép nhanh và xuất SMS only/TXT/Excel.
- Không tự đóng phiên nếu trang cá nhân tải chậm hoặc chưa tìm thấy cú pháp SMS; cửa sổ chỉ đóng sau khi lưu thành công, khi người dùng đóng hoặc khi bấm Dừng.
- Sau đăng nhập, app mở trực tiếp `/app/thong-tin-ca-nhan` và đọc lệnh động từ thẻ `h2.select-all.font-mono`; không hard-code tài khoản hoặc OTP của một nick cụ thể.
- Chạy tuần tự một cửa sổ, delay 0–60.000 ms và có thể dừng tác vụ. Người dùng vẫn hoàn thành Turnstile và tự bấm đăng nhập.
- Proxy IPv4/IPv6 với HTTP hoặc SOCKS5, có/không có username/password.
- Cửa sổ đăng nhập dùng đúng proxy đã gán cho tài khoản, bao gồm proxy có xác thực.
- Kiểm tra IP ra của từng proxy trước khi sử dụng.
- Solverify hỗ trợ kiểm tra số dư, giải CAPTCHA ảnh và nhánh đăng nhập API tùy chọn; công tắc này tắt mặc định.
- API đăng nhập đồng bộ đúng form thực tế `POST /app/dang-nhap`: tự lấy mới `ts` và `keyLog` từ form cho từng phiên, gửi `user`, `pass`, `server`, `cf-turnstile-response`, giữ cookie qua redirect `302` rồi mở trang Thông tin cá nhân.
- API không hard-code hoặc lưu lại `ts`, `keyLog`, token Turnstile; nếu thiếu trường động, token không hợp lệ, SSL/proxy lỗi hoặc chưa lấy được SMS thì tự chuyển về cửa sổ trình duyệt, không làm mất luồng cũ.
- Bảng Chẩn đoán API hiển thị trực tiếp từng bước GET form, kiểm tra trường động, Turnstile, POST, redirect, session, trang cá nhân và SMS. Có nút sao chép báo cáo đã loại bỏ mật khẩu, API key, cookie, token và thông tin xác thực proxy.
- Tool kiểm tra `ts`, `keyLog`, `user`, `pass`, `server` trước khi gọi giải Turnstile để không tiêu lượt Solverify khi form đã thay đổi hoặc thiếu dữ liệu.
- Không còn nhận nhầm các câu “tài khoản bị khóa”, “sai mật khẩu” hoặc “đăng xuất” trong bài viết diễn đàn thành kết quả đăng nhập. Lỗi tài khoản chỉ được phân loại khi phản hồi thực sự nằm ở trang/form đăng nhập.
- Sau redirect khỏi trang đăng nhập, API luôn thử mở trực tiếp trang Thông tin cá nhân; chỉ session thực sự vào được trang này mới được dùng để lấy và lưu cú pháp SMS.
- Cập nhật trạng thái và log trực tiếp trong ứng dụng.
- Xuất Excel, TXT hoặc danh sách OTP.
- Mã hóa state bằng Windows DPAPI qua Electron Safe Storage.

## Định dạng tài khoản

```text
username|password|server
username|server
username|password|server|http://user:pass@1.2.3.4:8080
username|password|server|socks5://user:pass@[2001:db8::10]:1080
```

Proxy riêng trong dòng tài khoản nên ghi đầy đủ `http://` hoặc `socks5://`.

## Định dạng proxy

Chọn loại IP và giao thức trên giao diện, sau đó nhập:

IPv4:

```text
1.2.3.4:8080
1.2.3.4:8080:user:pass
http://user:pass@1.2.3.4:8080
socks5://user:pass@1.2.3.4:1080
```

IPv6 bắt buộc đặt địa chỉ trong ngoặc vuông:

```text
[2001:db8::10]:8080
[2001:db8::10]:8080:user:pass
http://user:pass@[2001:db8::10]:8080
socks5://user:pass@[2001:db8::10]:1080
```

Nếu một dòng có `http://` hoặc `socks5://`, giao thức trong URL được ưu tiên. Loại IPv4/IPv6 vẫn phải khớp lựa chọn trên giao diện.

## Chạy thử trên Windows

1. Cài Node.js LTS.
2. Chạy `run-dev.bat`.

Hoặc dùng lệnh:

```powershell
npm ci
npm start
```

## Tạo file cài đặt và portable

Chạy `build-windows.bat`. Sau khi hoàn tất, thư mục `dist` sẽ có:

- Bộ cài NSIS.
- Bản portable `.exe`.

## Lưu ý

- Hãy thay API key Solverify cũ vì key từng nằm trong bản RAR trước đã không còn an toàn.
- Chỉ sử dụng với các tài khoản bạn sở hữu hoặc được phép quản lý.
- Cloudflare Turnstile không phải CAPTCHA ảnh. Với cấu hình mặc định, cả luồng thủ công và tự động hỗ trợ đều không vượt qua hoặc tự bấm Turnstile; bạn hoàn thành bước này trực tiếp trong cửa sổ NRO.
- App phát hiện được Turnstile hoặc CAPTCHA ảnh và hiển thị bước đang chờ. CAPTCHA vẫn do người dùng hoàn thành trên trang.
- Chỉ khi người dùng chủ động bật “Đăng nhập API tự động”, app mới gọi form POST qua Solverify. Nhánh này chỉ được công nhận thành công khi lấy đủ cú pháp SMS; nếu thiếu SMS hoặc thất bại kỹ thuật, app quay lại cửa sổ trình duyệt và giữ luồng thủ công.
- Website NRO có thể đổi form đăng nhập. Phiên bản này sẽ báo thất bại khi không xác nhận được đăng nhập, thay vì báo thành công giả.
