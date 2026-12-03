# AI Video Marketing Studio

## Chạy local

Yêu cầu:

- Node.js 20.9 trở lên
- Google Chrome trên Windows
- Tài khoản Muse.ai
- Gemini API key hoặc OpenAI API key để tạo storyboard/prompt
- FFmpeg và FFprobe trong `PATH`

### 1. Cấu hình API prompt

Sao chép `.env.example` thành `.env.local`, sau đó thêm key mới:

```text
GEMINI_API_KEY=YOUR_NEW_GEMINI_KEY
GEMINI_MODEL=gemini-3.5-flash-lite
```

Hoặc dùng OpenAI:

```text
OPENAI_API_KEY=YOUR_NEW_OPENAI_KEY
OPENAI_MODEL=gpt-5.4-mini
```

Không commit `.env.local`. Nếu key đã từng xuất hiện trong chat, terminal hoặc file cũ, hãy thu hồi và tạo key mới.

### 2. Cấu hình Muse.ai

Muse hiện không dùng API key trong dự án. Studio điều khiển Muse.ai bằng Chromium/Chrome và tài khoản đăng nhập của bạn.

```text
STUDIO_MUSE_URL=https://muse.ai
STUDIO_MUSE_CHROMIUM_ONLY=0
```

- `STUDIO_MUSE_CHROMIUM_ONLY=1`: dùng cửa sổ Chromium riêng do Playwright quản lý.
- `STUDIO_MUSE_CHROMIUM_ONLY=0`: trên Windows cho phép chọn hồ sơ Chrome hiện có.

Khi tạo video lần đầu:

1. Chọn cấu hình Muse.ai trong mục AI tạo clip.
2. Chọn hồ sơ Chrome nếu dùng Chrome hiện có.
3. Cho phép Chrome kết nối Remote Debugging nếu Chrome hỏi.
4. Đăng nhập Muse.ai trong cửa sổ vừa mở.
5. Hoàn tất xác minh tài khoản nếu Muse yêu cầu.
6. Bấm tạo video và chờ Studio gửi prompt, đính kèm và tải clip.

### 3. Chạy

```powershell
npm install
npm run dev
```

Mở `http://127.0.0.1:3000/studio`.
