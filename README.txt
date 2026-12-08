CHATGPT CONTENT FLOW v1.4.0
===========================

CHỨC NĂNG
---------
Với mỗi tiêu đề trong danh sách, trong cuộc chat đang mở:
  1. Gửi "Topic <tiêu đề>" (tiền tố đổi được trong ⚙).
  2. Chờ ChatGPT viết xong một mạch. Nếu câu trả lời dài bị ngắt kèm nút "Continue generating / Tiếp tục tạo",
     extension tự bấm (tối đa 5 lần).
  3. Lưu câu trả lời thành file TXT mang tên tiêu đề, xóa tiêu đề khỏi danh sách, chuyển sang tiêu đề tiếp theo.
Nếu câu trả lời nằm trong Writing Block/canvas, extension chỉ lấy nội dung bên trong box.

CÁCH DÙNG
---------
1. Mở GPT/Project của bạn trên chatgpt.com.
2. Dán danh sách tiêu đề (mỗi dòng một tiêu đề) rồi bấm "Bắt đầu chạy".
3. Tab "File TXT": tải từng file, "Tải tất cả chưa tải", hoặc "Xóa file đã tải".

Nút dừng:
- "Dừng sau phản hồi": lưu xong tiêu đề đang viết rồi dừng.
- "Dừng ngay": dừng chờ lập tức, nhưng KHÔNG bấm nút Stop của ChatGPT. Tiêu đề đó vẫn còn trong danh sách.
  Đợi ChatGPT trả lời xong rồi mới bấm Bắt đầu; extension sẽ gửi lại tiêu đề đó.

Tùy chỉnh (⚙):
- Tiền tố trước tiêu đề (mặc định "Topic "; để trống thì chỉ gửi tiêu đề), thời gian chờ tối đa.
- "Chỉ chạy trong GPT/Project": bấm "Dùng trang này" khi đang mở GPT/Project của bạn, để không gửi nhầm vào
  chat thường.
- "Bỏ câu hỏi/đề nghị ở cuối": nếu đoạn cuối chỉ là câu kiểu "Bạn có muốn mình viết tiếp…?", nó không được
  đưa vào file. Câu hỏi thật trong bài (vd. "Còn bạn thì sao?") được giữ.

AN TOÀN KHI CHẠY
----------------
- Trong lúc chạy, ô danh sách bị khóa. Tiêu đề chỉ bị xóa khỏi danh sách sau khi file đã được lưu.
- Nếu trang chat bị đổi giữa chừng, extension dừng ngay và không gửi tiếp.
- Mỗi lần chỉ một tab ChatGPT được chạy.
- Nếu có lỗi mới hoặc đạt giới hạn, extension dừng. Lỗi cũ còn trên trang được bỏ qua.
  Câu trả lời rỗng cũng làm extension dừng và không lưu.

DỮ LIỆU
-------
Danh sách, cài đặt và file TXT nằm trong chrome.storage.local của extension; dữ liệu của bản cũ được chuyển
sang tự động. Không gỡ extension nếu muốn giữ file TXT chưa tải.

THAY ĐỔI
--------
v1.4.0
- Mỗi tiêu đề chỉ gửi một tin nhắn, ChatGPT viết một mạch, lưu TXT ngay. Bỏ các bước OK s1…s5.
- Tự bấm "Continue generating" khi câu trả lời dài bị ngắt.
v1.3.0
- Bỏ chức năng Prompt ảnh.
- Sửa lỗi kẹt chờ do nút "Dừng đọc to".
- Khóa danh sách khi chạy; dừng khi đổi trang chat; khóa giữa các tab; lưu cài đặt trong chrome.storage.
- Thêm "Dừng ngay", "Tải tất cả", "Xóa file đã tải", giới hạn GPT/Project, bỏ câu hỏi cuối.

CÀI ĐẶT / CẬP NHẬT
------------------
1. Thư mục này chính là extension (Load unpacked). Bản v1.2.7 cũ được sao lưu ở thư mục
   ChatGPT_Content_backup_v1.2.7 bên cạnh.
2. Mở chrome://extensions, bấm Reload ở ChatGPT Content Flow.
3. Tải lại tab ChatGPT và thử một tiêu đề trước khi chạy cả danh sách.
