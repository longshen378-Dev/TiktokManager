# TikTok Manager

Công cụ web tiếng Việt để quản lý nhiều tài khoản TikTok từ link hồ sơ công khai. Không cần mật khẩu TikTok để đọc dữ liệu công khai. Có chế độ thử giải CAPTCHA cục bộ miễn phí không cần API key. SadCaptcha API trả phí là tùy chọn riêng.

## Chạy ứng dụng

### Trên máy cá nhân

Máy cloud chạy ứng dụng không đồng nghĩa máy cá nhân có thể mở ứng dụng đó; giao diện onboarding không cung cấp web preview. Khi mã nguồn đã có trên GitHub, bạn có thể tải toàn bộ dự án bằng **Code → Download ZIP**.

Giải nén gói mã nguồn, cài **Node.js 24.19 trở lên** và **Google Chrome hoặc Microsoft Edge**, rồi:

- Windows: mở `start.bat` trong thư mục dự án.
- macOS/Linux: mở terminal trong thư mục dự án và chạy `sh start.sh`.
- Hoặc chạy `npm run open` trong thư mục dự án trên cả ba hệ điều hành.

Lần đầu chạy, công cụ tự cài `playwright-core` theo lockfile (cần Internet), dùng Chrome/Edge đã có trên máy, rồi mở giao diện sau khi máy chủ sẵn sàng. Giữ cửa sổ terminal mở khi sử dụng. Nếu trình duyệt không tự mở, nhập `http://127.0.0.1:3000` vào thanh địa chỉ **trên máy vừa khởi động ứng dụng**. Không mở trực tiếp file `public/index.html` vì giao diện cần API của máy chủ.

### Trong workspace cloud

Yêu cầu **Node.js 24.19 trở lên**, Chrome/Edge/Chromium và phụ thuộc trong lockfile. Ứng dụng dùng HTTP và SQLite tích hợp sẵn.

```sh
cd /workspace/TiktokManager
npm ci --cache /workspace/.npm-cache --no-audit --no-fund
npm test
npm start
```

Ứng dụng mặc định lắng nghe trên `127.0.0.1:3000`. Khi chạy trên máy cá nhân, truy cập địa chỉ đó bằng trình duyệt. `npm run dev` tự khởi động lại máy chủ khi sửa code.

Biến tùy chọn: `PORT` (mặc định `3000`), `HOST` (mặc định `127.0.0.1`), `DATA_FILE` (đường dẫn SQLite, mặc định `data/accounts.sqlite`), `TIKTOK_BROWSER_PATH` (đường dẫn Chrome/Edge nếu không tự tìm thấy), `TIKTOK_HEADLESS=1` (không mở cửa sổ trình duyệt), `TIKTOK_SCAN_MODE=http` (video dùng HTML cũ, thường thiếu danh sách/chỉ số), `TIKTOK_PROFILE_MODE=http` (tắt phương án đọc hồ sơ bằng trình duyệt, chỉ dùng HTML). Linux không có DISPLAY tự dùng headless. Trong container Codex không hỗ trợ sandbox Chromium lồng bên trong, có thể đặt `TIKTOK_BROWSER_SANDBOX=0` riêng cho máy chủ trong container; tùy chọn này không tắt sandbox trên Windows/macOS và không thay đổi xác minh TLS. Dữ liệu tồn tại sau khi khởi động lại, không đưa vào Git. Sao lưu SQLite khi ứng dụng đã dừng; không chỉ sao chép file chính trong khi SQLite WAL đang hoạt động. Chỉ đặt `HOST=0.0.0.0` trong môi trường riêng được kiểm soát; ứng dụng chưa có đăng nhập/phân quyền và không dành cho triển khai công khai.

## Sử dụng

1. Dán `https://www.tiktok.com/@nopro0609` hoặc `@nopro0609`. Nhập nhiều tài khoản, mỗi dòng một link, tối đa 50 link/lần. Link video và link rút gọn không được hỗ trợ.
2. Bấm **Thêm tài khoản**. Link được lưu ngay; ứng dụng lấy tên và chỉ số hồ sơ ở nền, tuần tự từng tài khoản. Nếu HTML không cung cấp dữ liệu hoặc yêu cầu xác minh, công cụ tự chuyển sang Chrome/Edge. Tùy chọn **Tự quét video khi thêm kênh** mặc định bật, nhưng chỉ bắt đầu quét video sau khi lấy hồ sơ thành công. Khi nhập nhiều kênh cùng lúc, lấy xong các hồ sơ trước rồi mới chạy các lượt quét video dài. Tài khoản trùng username không bị nhân đôi. **Chế độ nhanh** mặc định bật: nghỉ 5 giây, lấy tối đa 20 video trên danh sách đang tải, không tự mở từng video. Nếu trình duyệt trả được cả hồ sơ và danh sách, dùng cùng một lượt mở trang cho cả hai.
3. Bấm tên tài khoản hoặc nút `⋯` để xem bio, tên hiển thị, avatar, xác minh, trạng thái riêng tư, follower, following, lượt thích, số video và lịch sử. Thêm nhóm, trạng thái và ghi chú trong cửa sổ này.
4. Tìm kiếm, lọc theo nhóm/trạng thái, sắp xếp, cập nhật từng kênh hoặc tất cả; xuất dữ liệu bằng **Xuất CSV**.

Khi thêm `https://www.tiktok.com/@thunder.movies7` lần đầu, username có dấu chấm được chấp nhận. Bảng hiển thị trực tiếp trạng thái xếp hàng, chờ tải dữ liệu, thời gian nghỉ, **Chờ xác minh TikTok** hoặc nguyên nhân lỗi; các chỉ số chưa biết vẫn là `—`. Nếu có CAPTCHA, hoàn tất trong cửa sổ Chrome/Edge mà công cụ mở, chờ tối đa 5 phút. Không cần nhấn cập nhật liên tục. Nút `■` dừng lượt lấy hồ sơ và bỏ quét video đang chờ của kênh đó. Khi lỗi, tài khoản, ghi chú và số liệu thành công lần trước vẫn được giữ; bấm `↻` để thử lại sau khi đã xử lý nguyên nhân. Nếu hồ sơ từng được lấy bằng trình duyệt, các lần cập nhật sau dùng lại phương án trình duyệt.

API thêm tài khoản: `POST /api/accounts` với `{"links":["https://www.tiktok.com/@thunder.movies7"],"refreshProfiles":true,"scanVideos":true,"fastMode":true}` trả ngay sau khi lưu. `GET /api/accounts` có `profileSync` chứa tiến độ/lỗi và `videoScan`; giao diện tự đọc lại khi có tác vụ. `POST /api/accounts/:username/refresh` cập nhật lại và gộp các yêu cầu trùng đang chạy; `/refresh/cancel` dừng tác vụ. Nếu chỉ gửi `links` mà không bật hai tùy chọn, API chỉ lưu link, giữ tương thích cách nhập cũ. Tác vụ đang chờ không tự tiếp tục sau khi khởi động lại máy chủ.

## Chế độ nhanh và CAPTCHA

- Bật **Chế độ nhanh** khi quản lý nhiều kênh. Khi bấm **Cập nhật tất cả**, hồ sơ thành công còn mới trong 5 phút được dùng lại với nguyên thời điểm lấy số liệu, không tạo mốc lịch sử giả. Bấm `↻` riêng một kênh luôn yêu cầu lấy mới. Tắt chế độ nhanh để dùng quy trình đối chiếu đầy đủ.
- Danh sách nhanh chỉ gồm phần video TikTok đã tải, có thể chưa đủ kênh. Video thiếu chỉ số được lưu link và đánh dấu chưa có dữ liệu; không mở thêm hàng loạt trang để đọc từng video. Các số liệu danh sách có thể được TikTok lưu đệm; thời điểm và nguồn được hiển thị rõ. Số liệu đã đọc từ trang video vẫn được giữ nếu danh sách trả dữ liệu cũ hơn.
- Hộp mời **Log in to TikTok / Đăng nhập TikTok** có nút đóng được tự bấm `×`, kể cả khi tab đang chờ. Dữ liệu công khai phía sau tiếp tục được đọc. CAPTCHA và yêu cầu đăng nhập bắt buộc không được coi là dữ liệu đã lấy thành công.
- TikTok có thể tự tải lại trang sau xác minh. Bộ quét chờ ổn định và thử đọc lại tài liệu, không tự tải trang liên tục; lỗi chuyển trang kéo dài có mã `BROWSER_NAVIGATION_ERROR`. Dữ liệu nhúng bị thiếu/sai kiểu được bỏ qua để vẫn đọc các link video hợp lệ.

Trong **CAPTCHA và tiện ích trình duyệt**, mặc định chọn **Chờ xác minh thủ công**. Nút **Mở tab TikTok đang chờ** đưa đúng tab quét lên trước; trong bảng video cũng có **Tab TikTok ↗**. Công cụ chờ tối đa 5 phút rồi báo lỗi nếu chưa xác minh xong.

Để dùng tiện ích bên ngoài:

1. Trên máy cá nhân, bấm **Quản lý tiện ích trong trình duyệt quét** để mở `chrome://extensions/` của hồ sơ riêng mà công cụ đang dùng.
2. Cài một tiện ích/dịch vụ hỗ trợ đúng CAPTCHA TikTok (kéo/xoay) và cấu hình tài khoản/API key trong chính tiện ích. Dịch vụ có thể yêu cầu trả phí. Tiện ích không được cài kèm; cấu hình trực tiếp SadCaptcha API bên dưới không cần tiện ích.
3. Chọn **Chờ tiện ích giải CAPTCHA đã cài**. Công cụ giữ tab, chờ CAPTCHA biến mất rồi tiếp tục; nếu chưa có tiện ích hoạt động, vẫn cần xác minh thủ công. Chrome chạy với các tiện ích đã cài được cho phép hoạt động. Chưa kiểm thử giải CAPTCHA TikTok thật bằng nhà cung cấp nào.

### Giải cục bộ miễn phí (thử nghiệm)

Chọn **CAPTCHA và tiện ích trình duyệt → Giải cục bộ miễn phí · xoay/kéo (thử nghiệm)** rồi cập nhật kênh. Công cụ so khớp ảnh ngay trên máy, không cần API key, Python, GPU hay dịch vụ giải bên ngoài. Nếu tab đang giữ CAPTCHA từ lượt trước, bấm **Thử giải miễn phí trên tab TikTok**; nếu tác vụ đã dừng, bấm `↻` sau khi xác minh thành công để lấy lại dữ liệu. Bản nâng cấp giữ chế độ đã lưu, nên cần chọn chế độ miễn phí lần đầu.

Hỗ trợ thử CAPTCHA xoay/kéo v1/v2. Xoay dùng tín hiệu màu tại đường nối hai vòng, đo chiều/tốc độ xoay thực tế của thanh trượt; kéo ghép hình dùng tương quan họa tiết mảnh ghép. Ảnh phẳng/lặp hoặc vị trí không đủ rõ sẽ bị từ chối trước khi kéo. Không chuyển ngầm sang dịch vụ trả phí; không kéo lặp cùng ảnh. Mã và ảnh thử được viết riêng sau khi nghiên cứu các dự án OpenCV. Xem [nghiên cứu, cách dùng và giới hạn](docs/CAPTCHA-LOCAL.md).

Đã kiểm tra bằng Chrome thật với ảnh/trang dựng có đáp án biết trước, gồm hai vòng quay ngược chiều. **Chưa kiểm tra được CAPTCHA TikTok thật**: yêu cầu mới ngày 03/12/2026 tới TikTok vẫn bị proxy cloud chặn CONNECT 403. Không bảo đảm tỷ lệ giải; khi thất bại công cụ giữ tab và số liệu cũ để bạn xác minh thủ công.

### Tích hợp SadCaptcha API (thử nghiệm)

Đã nghiên cứu tài liệu người dùng gửi và [mã nguồn chính thức gbiz123/tiktok-captcha-solver](https://github.com/gbiz123/tiktok-captcha-solver/tree/52a2b51b9c8fc5a2bb69fa854b72ffaf27f53add). Đây là bộ khách của dịch vụ SadCaptcha, cần tài khoản/API key và có thể tính phí; không phải bộ giải miễn phí chạy trên máy. Ứng dụng dùng bộ kết nối Node.js viết riêng theo giao thức công khai, không chép SDK Python, không cần cài Python hoặc tiện ích. Hiện hỗ trợ **xoay ảnh và kéo ghép hình, bố cục v1/v2** đã kiểm tra bằng fixture; chưa hỗ trợ chọn hình/icon và không bảo đảm bố cục TikTok tương lai.

1. Trong **CAPTCHA và tiện ích trình duyệt**, nhập API key vào ô mật khẩu rồi bấm **Lưu API key**. Không gửi khóa vào chat. Tài liệu mẫu chỉ có `YOUR_API_KEY_HERE`, không phải khóa dùng được.
2. Chọn **SadCaptcha API · xoay/kéo** trước khi cập nhật kênh để tự gọi dịch vụ khi gặp CAPTCHA. Chế độ nhanh và khoảng nghỉ hiện tại vẫn được giữ; lỗi 429 và thời gian nghỉ sau CAPTCHA vẫn có hiệu lực.
3. Để thử riêng, bắt đầu cập nhật một kênh, giữ tab TikTok đang có CAPTCHA, rồi bấm **Thử giải trên tab TikTok · có thể tính phí**. Nút không tự điều hướng hay tạo CAPTCHA mới. Nếu tab không có CAPTCHA thì không gửi yêu cầu giải. Một yêu cầu có thể dùng lượt giải của dịch vụ ngay cả khi TikTok không chấp nhận đáp án.
4. Xem **Lượt thử gần nhất**. Chỉ báo hộp CAPTCHA biến mất sau khi kéo và kiểm tra trang; HTTP 200 từ dịch vụ không được coi là thành công. Tác vụ đang chờ sẽ đọc tiếp; nếu tác vụ đã báo lỗi/dừng thì bấm `↻` để lấy lại dữ liệu.

API key nhập từ giao diện được lưu trong `data/captcha-secret.json`, không đưa vào Git; trên Unix file được tạo với quyền `0600`. Đây là file chứa khóa trên máy, không phải kho mã hóa. Có thể cấu hình `SADCAPTCHA_API_KEY` hoặc `TIKTOK_SADCAPTCHA_API_KEY` trong môi trường của tiến trình thay cho nhập giao diện. Biến môi trường được ưu tiên; **Xóa khóa trên máy** chỉ xóa file cục bộ. API trạng thái không trả lại giá trị khóa, ô mật khẩu được xóa sau khi lưu. Hồ sơ trình duyệt, cookie và nội dung kênh không gửi tới SadCaptcha: mỗi lượt chỉ gửi hai ảnh CAPTCHA, qua HTTPS tới `www.sadcaptcha.com`.

Mỗi ảnh hiện tại chỉ được gửi một lần trong phiên máy chủ (nhớ tối đa 200 ảnh gần nhất), các yêu cầu trùng đang chạy được gộp lại. Không tự gửi lại khi hết tiền, sai khóa, lỗi mạng, hết thời gian hoặc TikTok từ chối. Nếu muốn thử lại một ảnh đã thất bại, làm mới CAPTCHA trong trình duyệt trước. Không tải lại trang liên tục hoặc tạo CAPTCHA hàng loạt. Giữ tab để xử lý thủ công khi bố cục không được hỗ trợ.

Tùy chọn chế độ được lưu riêng trong `data/browser-settings.json`, không chứa API key. API `POST /api/browser/captcha/mode` nhận `{"mode":"manual"}`, `{"mode":"extension"}`, `{"mode":"local"}` hoặc `{"mode":"sadcaptcha"}`; `/key` nhận `{"apiKey":"..."}` để lưu, `/clear-key` xóa khóa cục bộ, `/test` thử trên tab hiện tại, `/focus` đưa tab lên trước và `/settings` mở trang quản lý tiện ích. `GET /api/accounts` có trạng thái `captcha`, khóa đã cấu hình hay chưa và kết quả gần nhất. Cloud headless chạy được bộ kết nối API nhưng không có cửa sổ để xác minh thủ công/cài tiện ích; dùng máy cá nhân cho các thao tác đó.

**Kết quả thử ngày 02/12/2026:** đã chạy Chrome thật với trang CAPTCHA xoay/kéo v1/v2 và phản hồi dịch vụ giả lập; thanh trượt được kéo và tác vụ đọc hồ sơ tiếp tục. Đã kiểm tra trường hợp dịch vụ trả đáp án nhưng trang vẫn giữ CAPTCHA: báo thất bại và không gửi lặp. **Chưa giải thử CAPTCHA TikTok thật:** không có API key sử dụng được; máy cloud hiện còn bị proxy chặn CONNECT 403 tới TikTok và SadCaptcha. Cần khóa dịch vụ và quyền mạng thực tế trước khi xác nhận kết quả thật. Không có yêu cầu giải tính phí nào được gửi trong các kiểm thử.

## Theo dõi hiệu suất video

Ở cột **Video**, bấm **Phân tích ↗** để mở bảng hiệu suất của kênh:

- **Quét tự động** mở hồ sơ bằng Chrome/Edge, đọc dữ liệu do trang TikTok tải và cuộn trang để tìm thêm video. Không cần nhập từng link. Chế độ nhanh mặc định lấy tối đa 20 video trên trang hiện tại; khi bật đối chiếu, có thể cuộn để quét thêm; có thể chọn 20/50/100/200. Danh sách vẫn có thể chỉ là một phần của kênh, không bảo đảm đủ mọi video.
- Chọn khoảng nghỉ **5/10/15/30/60 giây** giữa các lượt điều hướng/cuộn. Chế độ nhanh mặc định 5 giây, chế độ đối chiếu đầy đủ mặc định 15 giây; các kênh quét lần lượt. Khoảng nghỉ áp dụng sau lượt tải/cuộn trước đã hoàn tất, cả khi bấm tải lại từng video hoặc cập nhật tất cả. Đây là cách giảm tần suất thao tác, không bảo đảm tránh giới hạn: trang vẫn tự tải tài nguyên và API. Nếu gặp HTTP 429, công cụ dừng quét, giữ dữ liệu đã lấy và áp dụng thời gian chờ `Retry-After` (mặc định 60 giây, tối thiểu 30 giây).
- **Đọc lại từng video và cuộn thêm để đối chiếu chỉ số** mặc định tắt trong chế độ nhanh. Khi bật, sau khi tìm danh sách, công cụ đọc từng trang video, ưu tiên phản hồi JSON của trang đó hơn số liệu nhúng ban đầu. Khi tắt, không cuộn thêm hoặc mở từng video; số liệu danh sách được ghi rõ **chưa đối chiếu trang video**. Đọc từng video cần thêm thời gian, ví dụ 50 video với khoảng nghỉ 15 giây cần ít nhất khoảng 13 phút, chưa tính tải trang/quét danh sách/xác minh.
- Tiến độ hiển thị video đã tìm thấy, video có lượt xem, video đã xử lý, thời gian chờ và nguyên nhân lỗi. Các thông số xuất hiện ngay khi lấy được. **Dừng quét** giữ dữ liệu đã thu thập. Đóng bảng Phân tích không dừng tác vụ nền; khởi động lại máy chủ không tự tiếp tục tác vụ cũ.
- Nếu TikTok yêu cầu xác minh, hoàn tất trong cửa sổ Chrome/Edge mà công cụ mở trên máy cá nhân (chờ tối đa 5 phút, kể cả CAPTCHA xuất hiện sau khi đã thu thập một phần dữ liệu). Môi trường headless có thể thử giải cục bộ hoặc SadCaptcha API đã cấu hình; chế độ thủ công/tiện ích cần cửa sổ trình duyệt. Không thay đổi cookie hay cấu hình trình duyệt cá nhân: công cụ dùng hồ sơ riêng trong `data/browser-profile/`.
- Mục **Thêm link video thủ công (tùy chọn)** vẫn hỗ trợ link video của đúng kênh, mỗi dòng một link. Ví dụ: `https://www.tiktok.com/@nopro0609/video/7686876318604037384`. Link được lưu ngay và thử lấy số liệu. Link video của kênh khác hoặc link rút gọn bị từ chối.
- Khi cập nhật lỗi, bảng hiện nguyên nhân và nhãn **đang hiển thị số liệu cũ** cùng thời điểm lấy số liệu. CAPTCHA hoặc lỗi đóng trình duyệt làm dừng cập nhật cả loạt. Tab quét được giữ mở và dùng lại, không để tab `about:blank` riêng sau mỗi video. Chrome/Edge trên Windows/macOS bật sandbox; không thêm `--no-sandbox` trên máy cá nhân.
- Video có mô tả, link mở TikTok, ngày đăng, thời lượng và lượt xem/thích/bình luận/chia sẻ/lưu khi nguồn công khai cung cấp. Không tải file video về máy. Bấm **Cập nhật video** hoặc nút `↻` từng video để lấy lại số liệu.
- Bảng tổng hợp hiển thị tổng/trung bình/trung vị lượt xem, tổng tương tác, video nổi bật và biểu đồ so sánh lượt xem. Mỗi chỉ số cho biết có số liệu của bao nhiêu video. Chỉ phân tích các video đã theo dõi, không đại diện cho toàn bộ kênh nếu danh sách thiếu.
- Tỷ lệ tương tác có trọng số = `(tổng lượt thích + tổng bình luận + tổng chia sẻ) / tổng lượt xem × 100%`, chỉ tính trên video đủ cả bốn chỉ số và lượt xem lớn hơn 0. Lượt lưu được trình bày riêng. Không lấy trung bình đơn giản các tỷ lệ của từng video.
- Bộ lọc **Đăng trong 7/30/90 ngày** chọn theo ngày đăng; các chỉ số vẫn là số tích lũy của video, **không phải lượt xem phát sinh trong khoảng ngày đó**. Video chưa biết ngày đăng chỉ hiển thị trong bộ lọc tất cả.
- **Tăng lượt xem** là chênh lệch giữa hai mốc thành công gần nhất có cùng nguồn (trang video, danh sách kênh hoặc nhập tay), tránh coi việc sửa từ danh sách cũ sang trang video là tăng lượt xem. Bấm `▥` để xem thời điểm, nguồn và lịch sử; giữ tối đa 100 mốc/video. Các mốc có thể đến từ truy xuất công khai hoặc nhập tay, được đánh dấu riêng.
- Nếu truy xuất bị giới hạn, cửa sổ `▥` cho phép **Lưu số liệu nhập tay**. Lượt xem là bắt buộc; chỉ số chưa biết để trống. Đây là số liệu bạn cung cấp, không được gắn nhãn truy xuất từ TikTok.
- **Xuất CSV video** xuất các video trong bộ lọc đang chọn, kèm nguồn số liệu, thời điểm và lỗi cập nhật. Xóa video chỉ xóa dữ liệu theo dõi/lịch sử trong công cụ, không xóa video trên TikTok.

Trong chế độ HTML cũ, oEmbed chính thức có thể lấy mô tả/ảnh và xác minh chủ video. oEmbed **không cung cấp lượt xem và tương tác**: chỉ cập nhật mô tả, giữ số liệu cũ nếu có, báo `METRICS_UNAVAILABLE` và không tạo mốc hiệu suất giả. Với link ví dụ ở trên, lần kiểm tra HTML lấy được mô tả `#khangrong #tranbinh`, nhưng trang video bị WAF và trang nhúng trả HTTP 503. Bộ quét trình duyệt đã qua kiểm thử Chromium với trang/JSON giả lập; **chưa xác nhận được số liệu video thật trong cloud hiện tại**, do mạng nền tảng chưa cho phép tên miền TikTok. Không tắt xác minh TLS; có thể chạy trên máy cá nhân với Chrome/Edge và mạng bình thường.

TikTok có thể làm tròn số đang hiển thị (ví dụ 2,2M lượt xem, 217,6K lượt thích); công cụ hiển thị số nguyên do nguồn trả về, nên cần đối chiếu cùng thời điểm. Với video `7693523128688921864`, người dùng báo khoảng 2,2 triệu lượt xem, 217.600 lượt thích, 2.639 bình luận, 9.718 lượt lưu. Lần thử HTML trước chỉ đọc được metadata qua oEmbed; các số này chưa được xác nhận trực tiếp trong cloud hiện tại. Các số tham chiếu được dùng trong kiểm thử giả lập, không nạp vào dữ liệu ứng dụng.

Khi cập nhật phiên bản, giữ nguyên thư mục `data/` của bản đang dùng. Các bảng video mới được tạo bổ sung khi khởi động, giữ nguyên tài khoản và ghi chú cũ.

## Truy xuất TikTok

Hồ sơ tài khoản thử HTML công khai rồi chuyển sang Chrome/Edge nếu gặp trang yêu cầu xác minh, 403 hoặc dữ liệu thiếu. HTTP 429 được giữ nguyên thời gian nghỉ, không chuyển sang một yêu cầu khác để thử lại ngay. Video mặc định dùng Chrome/Edge. Trình duyệt đọc dữ liệu nhúng và phản hồi JSON do chính trang TikTok tải bình thường trên `www.tiktok.com`, kiểm tra đúng username và chờ dữ liệu JavaScript khi lần mở đầu chưa tải xong. Công cụ không tự ký/gọi API nội bộ. CAPTCHA được xử lý bằng so khớp cục bộ miễn phí, thủ công, tiện ích hoặc SadCaptcha API có khóa theo chế độ đã chọn; công cụ không kèm tài khoản dịch vụ hay số dư. Các yêu cầu được xếp hàng và có khoảng nghỉ; không đồng bộ định kỳ tự động. Hồ sơ trình duyệt riêng có thể chứa trạng thái xác minh/đăng nhập nếu bạn thao tác trong cửa sổ đó; giữ riêng thư mục `data/`, không gửi lên Git.

TikTok có thể trả về CAPTCHA, 403/429, trang thiếu dữ liệu hoặc thay đổi định dạng. Truy xuất trực tiếp **không được bảo đảm**. Khi thất bại, ứng dụng báo nguyên nhân, giữ dữ liệu thành công lần trước và thời điểm lấy dữ liệu; số liệu chưa biết là `—`, không tự tạo số liệu. Tổng chỉ cộng các kênh đã có số liệu và cho biết số kênh được tính. Không cung cấp email, số điện thoại, doanh thu, thông tin đăng nhập hoặc analytics riêng tư.

Môi trường cloud cần cho phép HTTPS tới `www.tiktok.com` và, nếu dùng bộ giải, `www.sadcaptcha.com`. Trong lần kiểm tra ngày 02/12/2026, máy cloud mới chỉ có danh sách tên miền của các trình quản lý gói; yêu cầu tới `@thunder.movies7` bị proxy từ chối CONNECT 403. Chưa xác nhận số liệu thực tế của kênh này. Quyền tên miền được lưu vào bản nháp để review/save trong Environment Settings rồi Publish; lưu bản nháp không tự áp dụng quyền cho máy đang chạy. Kiểm thử Chrome với trang/JSON giả lập vẫn chạy được và không nạp số liệu giả vào ứng dụng. Node dùng `--use-env-proxy` để giữ proxy nền tảng. Ảnh đại diện được tải trực tiếp bởi trình duyệt từ URL HTTPS trong hồ sơ; nếu tải ảnh lỗi, dùng avatar chữ.

## Kiểm tra

`npm test` chạy 56 kiểm thử về link hồ sơ/video, trích xuất dữ liệu, hiệu suất, SQLite, HTTP, CSV, hàng đợi, hủy, khoảng nghỉ, giữ số liệu đúng nguồn, chế độ nhanh, tự đóng hộp đăng nhập và xử lý chuyển trang. 17 bài mở Chrome/Chromium thật với trang/JSON giả lập, gồm CAPTCHA thủ công và SadCaptcha xoay/kéo v1/v2, kéo đúng tọa độ, chờ trang bỏ CAPTCHA và không coi đáp án dịch vụ là thành công nếu trang vẫn chặn. Máy chưa có trình duyệt sẽ bỏ qua các bài cần Chrome. Các bài SadCaptcha còn kiểm tra lưu/xóa khóa, ưu tiên biến môi trường, không trả lại khóa, lỗi dịch vụ và chặn gửi lặp ảnh thất bại. Bảy bài cục bộ mới kiểm tra đáp án tính từ ảnh, hai vòng quay ngược nhau, ảnh không rõ, chuyển động chuột thật, không gọi dịch vụ giải và không thử lặp cùng ảnh. Giao diện được kiểm tra thêm trên Chrome ở kích thước desktop/điện thoại: chọn chế độ, nhập mật khẩu, lưu/xóa và thử khi chưa có tab. Fixture không được nạp vào SQLite ứng dụng, phản hồi SadCaptcha là giả lập; đáp án cục bộ do thuật toán tính từ ảnh thủ tục, và cả hai không chứng minh giải CAPTCHA thật.

Mã nguồn: `server.js` (HTTP API), `lib/tiktok.js` (hồ sơ), `lib/videos.js` (parser và hiệu suất), `lib/browser-scanner.js` (Chrome/Edge), `lib/local-captcha.js` (bộ giải miễn phí), `lib/captcha-browser.js` (thao tác CAPTCHA), `lib/sadcaptcha.js` (khóa và API tùy chọn), `lib/scans.js` (tác vụ quét nền), `lib/pacer.js` (khoảng nghỉ), `lib/store.js` (SQLite), `public/` (giao diện). Lịch sử hồ sơ giữ tối đa 200 mốc/tài khoản, lịch sử hiệu suất giữ 100 mốc/video. Xóa tài khoản cũng xóa các video theo dõi và lịch sử của tài khoản đó.
