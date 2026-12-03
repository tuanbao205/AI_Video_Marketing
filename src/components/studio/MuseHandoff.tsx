import { useRef, useState } from "react";
import { deleteFile, saveFile, useFileUrl, validateMedia } from "./media";
import { activeGeneration, buildScenePrompt, id, mediaAlias, museVideoSettings, updateScene } from "./model";
import { buildMusePrompt, museClipInstructions } from "./muse-prompt";
import { museReferencesForScene } from "./muse-reference-assets";
import { writeProject } from "./store";
import type { GenerationSettings, MediaAsset, Project, StoryboardScene } from "./types";
import { Button, Dialog, Field, Mark } from "./ui";
import s from "./studio.module.css";

function ReferenceImage({ asset }: { asset: MediaAsset }) {
  const file = useFileUrl(asset.id);
  return (
    <li>
      <span>{asset.name}</span>
      {file?.url ? (
        <a href={file.url} download={asset.name} className={s.textLink} aria-label={"Lưu ảnh " + asset.name}>Lưu ảnh</a>
      ) : <small>{file?.error || "Đang mở ảnh…"}</small>}
    </li>
  );
}

export default function MuseHandoff({ project, scene, settings, onClose }: {
  project: Project; scene: StoryboardScene; settings: GenerationSettings; onClose: () => void;
}) {
  const [language, setLanguage] = useState<"vi" | "en">("en");
  const [copyStatus, setCopyStatus] = useState("");
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const clipInput = useRef<HTMLInputElement>(null);
  const references = museReferencesForScene(project, scene);
  const images = references.filter((asset) => asset.kind === "image");
  const videos = references.filter((asset) => asset.kind === "video");
  const brief = project.storyboardRun?.idea.trim();
  const prompt = scene.creationMode === "manual" || language === "en"
    ? buildMusePrompt(scene, settings, references, project.exportSettings, project) : [
    "Tạo một clip video tỷ lệ " + settings.aspectRatio + ".",
    brief && !scene.promptVi.includes(brief) ? "Ý tưởng gốc: " + brief : "",
    buildScenePrompt(scene.promptVi, project, images, "vi"),
    museClipInstructions(project.exportSettings, "vi"),
  ].filter(Boolean).join("\n\n");

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyStatus("Đã sao chép prompt.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setCopyStatus("Prompt đã được chọn. Nhấn Ctrl+C hoặc ⌘C để sao chép.");
    }
  }

  async function importClip(file: File | undefined) {
    if (!file || importing) return;
    const checked = validateMedia(file);
    if ("error" in checked || checked.kind !== "video") {
      setImportError("error" in checked ? checked.error : "Chọn tệp video MP4 hoặc MOV.");
      return;
    }
    setImporting(true);
    setImportError("");
    const fileId = id();
    try {
      await saveFile(fileId, file.type === checked.mimeType ? file : file.slice(0, file.size, checked.mimeType));
      const result = writeProject(project.id, (current) => {
        const target = current.scenes.find((item) => item.id === scene.id);
        if (!target || activeGeneration(target) || target.revision !== scene.revision
          || target.source?.id !== scene.source?.id) return current;
        const alias = mediaAlias(file.name, new Set(current.media.map((asset) => asset.alias)));
        const asset: MediaAsset = { id: fileId, name: file.name, alias, size: file.size, mimeType: checked.mimeType, kind: "video" };
        return updateScene({ ...current, media: [...current.media, asset] }, target.id, (item) => ({
          ...item, source: { kind: "media", id: fileId }, review: "pending",
        }));
      });
      if (result === "unchanged") {
        await deleteFile(fileId);
        setImportError("Cảnh đã thay đổi. Mở lại cửa sổ này để nhập clip.");
        return;
      }
      onClose();
    } catch {
      setImportError("Không lưu được clip vào bộ nhớ trình duyệt.");
    } finally {
      setImporting(false);
    }
  }

  return (
    <Dialog title={"Tạo thủ công trên Muse.ai · " + scene.name} onClose={onClose} wide>
      <div className={s.stack}>
        <p>Mở Muse.ai, dán prompt, đính kèm ảnh tham chiếu rồi gửi. Tải clip về để nhập lại vào cảnh này.</p>
        {scene.creationMode !== "manual" && (
          <Field label="Ngôn ngữ prompt">
            <select value={language} onChange={(event) => {
              setLanguage(event.target.value === "en" ? "en" : "vi");
              setCopyStatus("");
            }}>
              <option value="en">Tiếng Anh</option>
              <option value="vi">Tiếng Việt</option>
            </select>
          </Field>
        )}
        <Field label="Prompt cho Muse.ai">
          <textarea ref={field} readOnly rows={7} value={prompt} />
        </Field>
        <div className={s.actions}>
          <Button disabled={!prompt} onClick={() => void copyPrompt()}>Sao chép prompt</Button>
          <a className={s.button + " " + s.primary + " " + s.externalButton} href={museVideoSettings.website}
            target="_blank" rel="noopener noreferrer">Mở Muse.ai <Mark name="arrow" /></a>
        </div>
        {copyStatus && <p className={s.muted} role="status">{copyStatus}</p>}
        {images.length > 0 && (
          <div className={s.stack}>
            <strong>Ảnh cần đính kèm trên Muse.ai ({images.length})</strong>
            <ul className={s.referenceFiles}>{images.map((asset) => <ReferenceImage key={asset.id} asset={asset} />)}</ul>
          </div>
        )}
        {videos.length > 0 && <p className={s.notice}>
          Cảnh có video tham chiếu ({videos.map((asset) => asset.name).join(", ")}).
          Nếu Muse yêu cầu ảnh, hãy dùng ảnh tĩnh từ video đó. Các video vẫn được giữ trong cảnh.
        </p>}
        <p className={s.muted}>Tính năng tạo clip phụ thuộc quyền truy cập tài khoản. Nếu thời lượng clip khác storyboard, chỉnh lại ở bước dựng.</p>
        <div className={s.splitActions}>
          <input ref={clipInput} type="file" accept=".mp4,.mov" tabIndex={-1} className={s.visuallyHidden}
            aria-label="Chọn clip Muse" disabled={importing} onChange={(event) => {
              void importClip(event.target.files?.[0]);
              event.target.value = "";
            }} />
          <Button disabled={importing} onClick={() => clipInput.current?.click()}>
            <Mark name="upload" /> {importing ? "Đang nhập clip…" : "Nhập clip đã tải"}
          </Button>
        </div>
        {importError && <p role="alert" className={s.error}>{importError}</p>}
      </div>
    </Dialog>
  );
}
