# Bộ giải CAPTCHA cục bộ miễn phí — nghiên cứu và giới hạn

Ngày nghiên cứu: 03/12/2026. Chức năng này xử lý ảnh ngay trên máy chạy TikTok Manager, không cần API key, Python, GPU hoặc mua lượt giải. Dữ liệu kênh vẫn phải được tải từ TikTok bình thường. Không có dịch vụ giải bên ngoài trong chế độ `local`.

## Kết quả nghiên cứu

- [devlenni/TikTok-Captcha-Rotate-Captcha](https://github.com/devlenni/TikTok-Captcha-Rotate-Captcha/tree/c455abbb7086595ab353cbdd9dd5233ae924d71f): ví dụ OpenCV cũ; tác giả ghi rõ độ chính xác còn hạn chế. Hệ số kéo và tọa độ cố định trong ví dụ không phù hợp để dùng nguyên trạng.
- [Ghost-rider-HCMUT/TikTok-Captcha-Rotate](https://github.com/Ghost-rider-HCMUT/TikTok-Captcha-Rotate/tree/ea24778879f86293af6405ca145c5b612a41757d): tham khảo cách so khớp vành tròn, chuyển góc tương đối thành góc quay khi hai vòng xoay ngược chiều; kéo ghép hình dùng so khớp đặc trưng ảnh. Kho có cặp ảnh xoay lưu sẵn. Bộ ước lượng cục bộ đã đọc được cặp ảnh đó và đưa ra một góc đề xuất, nhưng cặp ảnh không có nhãn đáp án hay phản hồi TikTok để xác nhận đúng/sai.
- [gbiz123/tiktok-captcha-solver](https://github.com/gbiz123/tiktok-captcha-solver/tree/52a2b51b9c8fc5a2bb69fa854b72ffaf27f53add): bộ khách API SadCaptcha cần khóa, không cung cấp mô hình giải miễn phí. Dùng để tham khảo bố cục DOM; tích hợp API cũ vẫn là lựa chọn riêng.

Không tìm thấy giấy phép cho phép sao chép trong hai kho OpenCV đã xem, nên không đưa mã hoặc ảnh mẫu của họ vào dự án. Mã JavaScript được viết riêng, dùng các phép xử lý ảnh thông dụng; bộ kiểm thử dùng ảnh thủ tục do dự án tự tạo. Không cài các thành phần đăng nhập, stealth hoặc thay đổi bảo mật trình duyệt trong các ví dụ bên ngoài.

## Cách sử dụng

1. Cập nhật mã nguồn, giữ nguyên `data/`, dừng và mở lại `start.bat` trên Windows hoặc `sh start.sh` trên macOS/Linux.
2. Trong **CAPTCHA và tiện ích trình duyệt**, chọn **Giải cục bộ miễn phí · xoay/kéo (thử nghiệm)**. Không cần nhập khóa. Lựa chọn được lưu trong `data/browser-settings.json`.
3. Cập nhật một kênh. Khi nhận diện CAPTCHA phù hợp trong tác vụ, công cụ tự thử. Nếu CAPTCHA đang nằm lại trên tab sau một lỗi cũ, bấm **Thử giải miễn phí trên tab TikTok**. Khi hộp CAPTCHA được bỏ nhưng tác vụ cũ đã dừng, bấm `↻` ở kênh để lấy lại dữ liệu.
4. Xem **Lượt thử gần nhất**. Nếu ảnh không rõ hoặc chưa được hỗ trợ, giữ tab để xác minh thủ công. Đổi chế độ sang thủ công khi cần. Công cụ giữ chế độ đã lưu trước đó; nâng cấp không tự bật một dịch vụ trả phí.

SadCaptcha API là tùy chọn độc lập có thể tính phí; ô khóa chỉ hiện khi chọn chế độ này. Chế độ cục bộ không chuyển ngầm sang SadCaptcha khi thất bại, kể cả máy đã có khóa.

## Phương pháp

- Chrome đọc hai ảnh gốc của CAPTCHA hiện tại, giải mã vào canvas trong bộ nhớ và giảm kích thước để giới hạn lượng tính toán. Không tải video hoặc gửi ảnh tới máy chủ giải.
- CAPTCHA xoay: lấy tín hiệu màu quanh hai bên đường nối giữa vòng trong/ngoài, so khớp các góc tương đối cách nhau 0,5 độ. Loại ảnh phẳng, ảnh lặp và kết quả không có đỉnh rõ. Trước khi kéo, đo biến đổi CSS của hai ảnh và chuyển động thực tế của nút trượt bằng một bước ngắn; từ đó xác định chiều và tốc độ xoay, kể cả hai vòng xoay ngược nhau. Không dùng hệ số pixel cố định từ một máy khác.
- CAPTCHA kéo ghép hình: so khớp tương quan chuẩn hóa phần có họa tiết, không trong suốt của mảnh ghép với hàng tương ứng trong ảnh nền. Chỉ chấp nhận khi vị trí tốt nhất đủ khác vị trí thứ hai; phần tương phản tuyến tính giúp chịu được ô đích tối hơn. Bước kéo kiểm tra vị trí thực tế của mảnh ghép vì mảnh và nút trượt có thể di chuyển theo tỷ lệ khác nhau.
- Mỗi ảnh chỉ được kéo một lần trong phiên máy chủ, nhớ tối đa 200 ảnh gần nhất. Các lượt gọi đồng thời dùng chung một tác vụ, không kéo hai lần. Đổi chế độ bị chặn khi một lượt giải còn đang chạy. Không tự tạo ảnh CAPTCHA mới hay lặp vô hạn.
- Luôn thả nút chuột khi lỗi/hủy. Sau khi kéo, kiểm tra các hộp CAPTCHA trong trang/iframe đã biến mất ổn định. Đáp án tính được không đồng nghĩa xác minh đã thành công. 429 và khoảng nghỉ hiện có được giữ nguyên.

## Những gì đã và chưa kiểm tra

Bảy bài kiểm thử mới kiểm tra góc có đáp án biết trước; ảnh phẳng/lặp/không hợp lệ; mảnh ghép có alpha và ô đích tối hơn; bố cục v1/v2; chuyển động hai vòng ngược chiều; tọa độ chuột thực tế; tiếp tục đọc hồ sơ sau xác minh; từ chối trước khi kéo nếu không chắc; TikTok giả lập không chấp nhận; gộp lượt đồng thời và chặn thử lại cùng ảnh. Các bài trình duyệt dùng Chrome thật nhưng trang và ảnh được dựng trong bộ thử. Đáp án được thuật toán tính từ pixel, không được tiêm sẵn vào bộ giải.

Toàn bộ kiểm thử không phải bằng chứng về tỷ lệ giải thành công trên TikTok thật. Mạng cloud ngày 03/12/2026 vẫn không có quyền tên miền TikTok: yêu cầu mới tới `@.music.cm.xc` bị proxy từ chối CONNECT 403. Chưa thể chạy thử trực tiếp CAPTCHA trong ảnh người dùng trên máy Windows từ cloud này.

Bộ giải là bản thử nghiệm: có thể không đọc được ảnh do CORS, chưa hỗ trợ chọn hình/icon/audio/WAF, bố cục đổi hoặc vòng/mảnh ghép thiếu họa tiết. Cả CAPTCHA nhìn giống nhau cũng có thể yêu cầu kiểm tra khác ở phía TikTok. Không có cam kết tỷ lệ thành công hoặc tốc độ xử lý hàng trăm kênh. Ngay cả khi ghép ảnh đúng, TikTok vẫn có thể giữ xác minh. Khi đó công cụ báo lỗi, dừng và giữ dữ liệu thành công lần trước.
