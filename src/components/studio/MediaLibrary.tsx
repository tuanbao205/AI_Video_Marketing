import { useRef, useState } from "react";
import type { RefObject } from "react";
import { deleteFile, formatSize, mediaExtensions, saveFile, validateMedia } from "./media";
import { deleteMedia, id, mediaAlias } from "./model";
import { writeProject } from "./store";
import type { MediaAsset, Project } from "./types";
import { Button, Dialog, IconButton, Mark, MediaThumbnail, MediaViewer } from "./ui";
import s from "./studio.module.css";

export default function MediaLibrary({ project, input }: { project: Project; input: RefObject<HTMLInputElement | null> }) {
  const [errors, setErrors] = useState<string[]>([]);
  const [previewId, setPreviewId] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [loading, setLoading] = useState(false);
  const running = useRef(false);
  const preview = project.media.find((asset) => asset.id === previewId);

  async function addFiles(files: File[]) {
    if (!files.length || running.current) return;
    running.current = true;
    setLoading(true);
    setErrors([]);
    const added: Omit<MediaAsset, "alias">[] = [];
    const issues: string[] = [];
    try {
      for (const file of files) {
        const result = validateMedia(file);
        if ("error" in result) {
          issues.push(result.error);
          continue;
        }
        const fileId = id();
        try {
          await saveFile(fileId, file.type === result.mimeType ? file : file.slice(0, file.size, result.mimeType));
          added.push({ id: fileId, name: file.name, size: file.size, mimeType: result.mimeType, kind: result.kind });
        } catch {
          issues.push(`${file.name}: không lưu được vào bộ nhớ trình duyệt.`);
        }
      }
      if (added.length) {
        const result = writeProject(project.id, (current) => {
          const aliases = new Set(current.media.map((asset) => asset.alias));
          const assets = added.map((asset) => {
            const alias = mediaAlias(asset.name, aliases);
            aliases.add(alias);
            return { ...asset, alias };
          });
          return { ...current, media: [...current.media, ...assets] };
        });
        if (result === "unchanged") await Promise.allSettled(added.map((asset) => deleteFile(asset.id)));
      }
      setErrors(issues);
    } finally {
      running.current = false;
      setLoading(false);
    }
  }

  async function remove(asset: MediaAsset) {
    const result = writeProject(project.id, (current) => deleteMedia(current, asset));
    if (result !== "saved") return;
    try {
      await deleteFile(asset.id);
    } catch {
      setErrors(["Media đã được gỡ khỏi dự án. Không thể dọn tệp trong bộ nhớ trình duyệt."]);
    }
  }

  return (
    <section className={`${s.panel} ${s.mediaPanel}`} aria-labelledby="media-title">
      <div className={s.panelHeader}>
        <div className={s.titleWithIcon}><span className={s.headerIcon}><Mark name="media" /></span><h2 id="media-title">Media tham chiếu</h2></div>
        {project.media.length > 0 && <span className={s.counter}>{project.media.length} tệp</span>}
      </div>
      <div className={s.mediaBody}>
        <input ref={input} type="file" accept={mediaExtensions} multiple className={s.visuallyHidden}
          tabIndex={-1} aria-label="Chọn ảnh và video tham chiếu"
          onChange={(event) => {
            void addFiles(Array.from(event.target.files ?? []));
            event.target.value = "";
          }} />
        <div className={`${s.dropzone} ${dragging ? s.dragging : ""}`}
          onDragEnter={(event) => {
            if (!Array.from(event.dataTransfer.types).includes("Files")) return;
            event.preventDefault();
            dragDepth.current += 1;
            setDragging(true);
          }}
          onDragOver={(event) => {
            if (!Array.from(event.dataTransfer.types).includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }}
          onDragLeave={(event) => {
            event.preventDefault();
            dragDepth.current = Math.max(0, dragDepth.current - 1);
            if (dragDepth.current === 0) setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            dragDepth.current = 0;
            setDragging(false);
            void addFiles(Array.from(event.dataTransfer.files));
          }}>
          <span className={s.dropIcon}><Mark name="upload" /></span>
          <strong>Kéo thả ảnh hoặc video</strong>
          <p>JPG, PNG, WebP · MP4, MOV</p>
          <Button disabled={loading} onClick={() => input.current?.click()}>
            {loading ? "Đang lưu tệp…" : "Chọn tệp"}
          </Button>
        </div>
        <p className={s.limitNote}>Ảnh tối đa 20 MB · Video tối đa 100 MB mỗi tệp. Muse tự nhận tất cả ảnh trong dự án nếu cảnh chưa chọn nguồn. Bạn cũng có thể gắn media cụ thể cho từng cảnh.</p>
        {errors.length > 0 && <div role="alert" className={s.error}>{errors.map((error, index) => <p key={index}>{error}</p>)}</div>}
        {project.media.length > 0 && (
          <ul className={s.mediaList} aria-label="Tệp tham chiếu của dự án">
            {project.media.map((asset) => (
              <li key={asset.id}>
                <button type="button" className={s.mediaOpen} aria-label={`Xem trước ${asset.name}`} onClick={() => setPreviewId(asset.id)}>
                  <MediaThumbnail asset={asset} />
                  <span>
                    <strong title={asset.name}>{asset.name}</strong>
                    <small>{formatSize(asset.size)}{project.mainMediaId === asset.id ? " · Tham chiếu chính" : ""}</small>
                  </span>
                </button>
                <div className={s.actions}>
                  <IconButton icon="main" label={`Tham chiếu chính: ${asset.name}`} aria-pressed={project.mainMediaId === asset.id}
                    onClick={() => writeProject(project.id, (current) => ({
                      ...current, mainMediaId: current.mainMediaId === asset.id ? null : asset.id,
                    }))} />
                  <IconButton icon="close" label={`Xóa ${asset.name}`} onClick={() => void remove(asset)} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {project.media.length === 0 && !loading && <div className={s.mediaEmpty}>Tệp đã thêm sẽ xuất hiện ở đây.</div>}
      </div>
      {preview && (
        <Dialog title={preview.name} onClose={() => setPreviewId(undefined)} wide>
          <div className={s.previewMedia}><MediaViewer key={preview.id} asset={preview} /></div>
          <p className={s.muted}>@{preview.alias} · {formatSize(preview.size)}</p>
        </Dialog>
      )}
    </section>
  );
}
