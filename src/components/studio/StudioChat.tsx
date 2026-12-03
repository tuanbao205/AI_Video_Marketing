import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";
import type { Project } from "./types";
import { projectIdea } from "./model";
import { defaultBoxPackaging, validBoxPackaging } from "./box-packaging";
import { packagingFamilyOptions } from "./packaging-intelligence";
import type { BoxPackagingSettings } from "./types";
import { Button, IconButton, Mark } from "./ui";
import { filterSuggestions, handleSuggestionKey, skills, Suggestions, tokenAt } from "./suggestions";
import type { Suggestion } from "./suggestions";
import s from "./studio.module.css";

const placeholder = "Ví dụ: Một buổi sáng ở Hội An nhìn từ chiếc xe đạp.";

export default function StudioChat({ project, upload, onDraft, onBoxChange, onSend, onPromptSettings, promptConfigured, creating, creatingProgress }:
  { project: Project; upload: RefObject<HTMLInputElement | null>; onDraft: (text: string) => void;
    onBoxChange: (settings: BoxPackagingSettings) => void;
    onSend: () => void; onPromptSettings: () => void;
    promptConfigured: boolean; creating?: string; creatingProgress?: string }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [caret, setCaret] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const draft = project.chatDraft;
  const box = validBoxPackaging(project.boxPackaging) ? project.boxPackaging : defaultBoxPackaging;
  const token = caret === null ? null : tokenAt(draft, caret);
  const mention = token?.value.startsWith("@");
  const options = token
    ? filterSuggestions(mention ? project.media.map((asset) => ({
      key: `@${asset.alias}`, label: `@${asset.alias}`, description: asset.name,
    })) : skills, token.value)
    : [];
  const selected = Math.min(index, options.length - 1);
  const canCreate = Boolean(projectIdea(project).text || project.media.length);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [project.messages.length]);

  function choose(option: Suggestion) {
    if (!token) return;
    const text = draft.slice(0, token.start) + option.key + " " + draft.slice(token.end).replace(/^ /, "");
    const nextCaret = token.start + option.key.length + 1;
    onDraft(text);
    setCaret(null);
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function insert(symbol: "@" | "/") {
    const start = editor.current?.selectionStart ?? draft.length;
    const end = editor.current?.selectionEnd ?? start;
    const prefix = draft.slice(0, start);
    const separator = prefix && !/\s$/.test(prefix) ? " " : "";
    const nextCaret = start + separator.length + 1;
    onDraft(prefix + separator + symbol + draft.slice(end));
    setIndex(0);
    setCaret(nextCaret);
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  const command = /(?:^|\s)\/(?:kịch_bản|chia_cảnh|tạo_video|sửa_cảnh)(?=\s|$)/u.test(draft);
  const canSend = !creating && (canCreate || command);

  function send() {
    if (!canSend) return;
    setCaret(null);
    onSend();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (token && handleSuggestionKey(event, options, selected, choose, setIndex, () => setCaret(null))) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  }

  return (
    <section className={`${s.panel} ${s.chatPanel}`} aria-labelledby="studio-chat-title">
      <div className={s.panelHeader}>
        <div className={s.titleWithIcon}><span className={s.headerIcon}><Mark name="chat" /></span><h2 id="studio-chat-title">Trợ lý kịch bản</h2></div>
        {!promptConfigured && <Button variant="ghost" onClick={onPromptSettings}>Kết nối AI tạo prompt</Button>}
      </div>
      <div className={s.chatLog} ref={log} role="log" aria-label="Lịch sử tin nhắn" aria-live="polite">
        {project.messages.length ? (
          <div className={s.messages}>
            {project.messages.map((message) => (
              <div key={message.id} className={`${s.message} ${message.role === "user" ? s.userMessage : ""}`}>
                <span className={s.messageLabel}>{message.role === "user" ? "Bạn" : "Studio"}</span>
                <p>{message.text}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className={s.chatWelcome}>
            <div className={s.welcomeArt} aria-hidden="true">
              <span className={s.filmBack} /><span className={s.filmFront}><span /></span>
            </div>
            <h2>Bạn muốn làm video gì?</h2>
            <p>Một câu là đủ. AI sẽ chia cảnh và viết prompt để bạn xem hoặc chỉnh sửa.</p>
          </div>
        )}
      </div>
      <div className={s.boxMode}>
        <label className={s.checkLabel}>
          <input type="checkbox" checked={box.enabled} disabled={Boolean(creating)}
            onChange={(event) => onBoxChange({ ...box, enabled: event.target.checked })} />
          <strong>Chế độ quảng cáo hộp giấy / bao bì</strong>
        </label>
        {box.enabled && <>
          <div className={s.boxDimensionGrid}>
            {([
              ["lengthCm", "Dài (cm)"], ["widthCm", "Rộng (cm)"], ["thicknessCm", "Dày khi đóng (cm)"],
            ] as const).map(([key, label]) => <label className={s.field} key={key}>
              <span className={s.fieldLabel}>{label}</span>
              <input type="number" min="0.1" max="300" step="0.1" value={box[key]} disabled={Boolean(creating)}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value) && value >= 0.1 && value <= 300) onBoxChange({ ...box, [key]: value });
                }} />
            </label>)}
          </div>
          <label className={s.field}>
            <span className={s.fieldLabel}>Loại bao bì (không bắt buộc)</span>
            <select value={box.familyId ?? ""} disabled={Boolean(creating)}
              onChange={(event) => onBoxChange({ ...box, familyId: event.target.value || undefined })}>
              <option value="">Tự nhận diện khi có đủ bằng chứng</option>
              {packagingFamilyOptions.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
            </select>
          </label>
          <p className={s.muted}>AI dùng kiến thức loại bao bì Hupuna để viết cảnh phù hợp, nhưng không tự suy đoán cơ cấu mở nắp nếu ảnh không chứng minh. Ba số đo mặc định là ví dụ của hộp FACOLOS; hãy đổi theo sản phẩm đang tạo. Không dùng thông số mẫu trên website. Ảnh thật vẫn là chuẩn về logo và cấu tạo. Với MC nói, hãy bật “Giữ âm thanh gốc”.</p>
        </>}
      </div>
      <div className={s.chatBottom}>
        <div className={s.composer}>
          <textarea ref={editor} aria-label="Ý tưởng video" placeholder={placeholder} value={draft} rows={3}
            maxLength={6000} aria-autocomplete="list" aria-controls={token ? listId : undefined}
            aria-activedescendant={token && selected >= 0 ? `${listId}-${selected}` : undefined}
            onChange={(event) => {
              onDraft(event.target.value);
              setCaret(event.target.selectionStart);
              setIndex(0);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onBlur={() => setCaret(null)}
            onKeyDown={onKeyDown} />
          {token && <Suggestions id={listId} label={mention ? "Media tham chiếu" : "Kỹ năng"} options={options}
            index={selected} choose={choose}
            empty={mention ? "Không tìm thấy media phù hợp." : "Không tìm thấy kỹ năng phù hợp."} />}
          <div className={s.composerActions}>
            <div className={s.actions}>
              <IconButton icon="attach" label="Đính kèm ảnh hoặc video" onClick={() => upload.current?.click()} />
              <Button variant="ghost" className={s.shortcut} onClick={() => insert("@")} aria-label="Nhắc đến media">@</Button>
              <Button variant="ghost" className={s.shortcut} onClick={() => insert("/")} aria-label="Mở danh sách kỹ năng">/</Button>
            </div>
            <Button variant="primary" disabled={!canSend} onClick={send}>
              {creating === project.id ? creatingProgress || "Đang tạo kịch bản…" : creating ? "Đang tạo kịch bản cho dự án khác…"
                : command ? "Chạy lệnh" : "Tạo kịch bản"} {!creating && <Mark name="send" />}
            </Button>
          </div>
        </div>
        <div className={s.chatFooter}>
          <span>Enter để gửi · Shift + Enter để xuống dòng · Có thể ghi “8 cảnh, 30 giây” để AI chia đúng số cảnh</span>
        </div>
      </div>
    </section>
  );
}
