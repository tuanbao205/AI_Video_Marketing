const progress = [
  /(?:\bI(?:'m| am) |\bwe(?:'re| are) |\bcurrently )(?:generating|rendering|creating)\b/i,
  /\b(?:video|clip|generation|render)\b.{0,35}\b(?:in progress|is queued|is (?:now )?being (?:generated|rendered|created))\b/i,
  /(?:đang tạo|đang dựng|đang xử lý)(?:.{0,20})(?:clip|video)/iu,
];

const requestsInput = [
  /[?？]/u,
  /\b(?:please (?:choose|select|specify|confirm|tell me|provide|upload|attach)|let me know|choose (?:one|between)|(?:I|we) need (?:your|you to)|before (?:I|we) can (?:start|proceed|generate))\b/i,
  /(?:vui lòng (?:chọn|xác nhận|cho biết|cung cấp|tải lên)|bạn muốn|bạn chọn)/iu,
];

const requiresUser = [
  /\b(?:credits?|tokens?|coins?|costs?|billing|payment|subscription|quota|fees?|purchase|upgrade|pricing|charged)\b/i,
  /\b(?:accounts?|sign[ -]?in|log[ -]?in|verify|verification|captcha|consent|permission|policy|guidelines)\b/i,
  /\b(?:upload|attach|provide|send)\s+(?:(?:me |with |a |an |the |your |another |new |reference |source |original |sample )*)(?:images?|photos?|files?|links?|videos?|assets?)\b/i,
  /(?:hạn mức|tín dụng|thanh toán|chi phí|nâng cấp|đăng nhập|xác minh|quyền truy cập|cho phép|chính sách|tải lên|đính kèm|gửi (?:ảnh|tệp|video))/iu,
];

const creativeOrReady = [
  /\b(?:camera|angle|shot|framing|focus|movement|style|realistic|cinematic|animated|aesthetic|lighting|palette|colors?|colours?|mood|tone|aspect ratio|wide[- ]screen|orientation|vertical|horizontal|portrait|landscape|duration|length|seconds?|speed|pacing|subject|setting|location|background|action|scene|music|audio|sound|voice(?:over)?|text|captions?|animation)\b/i,
  /\b(?:how long|where should|what should (?:it|the\b)|(?:shall|should|can|would you like) (?:I|me to) (?:proceed|start|begin|generate|create|render|make)|go ahead|confirm (?:the scene|to proceed|to generate))\b/i,
  /\b(?:generate|create|render|make) (?:it|(?:(?:this|the|a) )?(?:video|clip))\b/i,
  /(?:góc máy|khung hình|tỷ lệ|dọc hay ngang|thời lượng|bao nhiêu giây|ánh sáng|phong cách|màu sắc|bối cảnh|chủ thể|âm thanh|nhạc|chữ|tạo (?:clip|video)|bắt đầu|tiếp tục)/iu,
];

const cannotGenerate = [
  /\b(?:can't|cannot|unable to|could(?: not|n't)|don't have the ability to)\b[^.?!]{0,45}\b(?:generate|create|render|make)\b[^.?!]{0,45}\b(?:videos?|clips?)\b/i,
  /không thể.{0,35}(?:tạo|dựng|xuất).{0,35}(?:video|clip)/iu,
];

const supportedDuration = [
  /\b(?:I|we) (?:can|could) (?:only )?(?:generate|create|make|render|offer|provide) (?:an? )?(?:up to )?\d{1,2}(?:[- ]+seconds?\b|\s*s\b)\s+(?:clips?|videos?)\b/i,
  /\b(?:I|we) (?:can|could) (?:only )?(?:generate|create|make|render) (?:an? )?(?:clips?|videos?) (?:up to |of |for )?\d{1,2}(?:[- ]+seconds?\b|\s*s\b)/i,
  /(?:có thể (?:tạo|dựng|làm)|chỉ hỗ trợ|tối đa).{0,35}\b\d{1,2}\s*giây/iu,
];

export function classifyMuseReply(text: string) {
  const line = text.replace(/[‘’]/gu, "'").replace(/[‐‑–]/gu, "-").replace(/\s+/gu, " ").trim();
  const asking = requestsInput.some((pattern) => pattern.test(line));
  const refused = cannotGenerate.some((pattern) => pattern.test(line));
  const offersDuration = refused && supportedDuration.some((pattern) => pattern.test(line));
  if ((asking || offersDuration) && requiresUser.some((pattern) => pattern.test(line))) return "manual";
  if (offersDuration) return "creative";
  if (refused) return "error";
  if (!asking || progress.some((pattern) => pattern.test(line))) return;
  return creativeOrReady.some((pattern) => pattern.test(line)) ? "creative" : "manual";
}
