import { useEffect, useRef, useState } from "react";
import { deleteFile, logoExtensions, saveFile, useFileUrl, validateMedia } from "./media";
import { activeGeneration, approvedScenes, formatSeconds, formatTime, id, moveScene, resolveBackgroundMusic, sceneVideoText, updateScene } from "./model";
import { createMusePlan } from "./muse-client";
import MuseJobStatus from "./MuseJobStatus";
import { writeExportSettings, writeProject } from "./store";
import type { ExportSettings, Project, StoryboardScene, StudioData } from "./types";
import type { MuseJobControl } from "./useMuseJob";
import { SceneStatus } from "./SceneCard";
import { Button, DemoBadge, Empty, Field, IconButton, Mark, MediaViewer } from "./ui";
import s from "./studio.module.css";

type PreviewState = { ids: string[]; index: number; elapsed: number };

function durationOf(scene: StoryboardScene) {
  return Math.round((scene.edit.end - scene.edit.start) * 10) / 10;
}

function trimEdit(scene: StoryboardScene, edge: "start" | "end", value: number) {
  if (!Number.isFinite(value)) return scene;
  const rounded = Math.round(value * 10) / 10;
  const other = scene.edit[edge === "start" ? "end" : "start"];
  const bounded = edge === "start" ? Math.max(0, Math.min(other - 0.5, rounded)) : Math.min(scene.duration, Math.max(other + 0.5, rounded));
  const next = Math.round(bounded * 10) / 10;
  return scene.edit[edge] === next ? scene : { ...scene, edit: { ...scene.edit, [edge]: next } };
}

export default function ExportPanel({ project, data, muse, onStoryboard }:
  { project: Project; data: StudioData; muse: MuseJobControl; onStoryboard: () => void }) {
  const [selectedId, setSelectedId] = useState<string>();
  const [playing, setPlaying] = useState<PreviewState>();
  const [clock, setClock] = useState(() => Date.now());
  const [error, setError] = useState("");
  const [savingLogo, setSavingLogo] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  const exportSettings = project.exportSettings;
  const audioEnabled = resolveBackgroundMusic(exportSettings) === "original";
  const subtitlesEnabled = exportSettings.subtitlesEnabled !== false;
  const logoPreview = useFileUrl(exportSettings.logo?.id);
  const approved = approvedScenes(project);
  const realSources = approved.length > 0 && approved.every((scene) => scene.source?.kind === "media");
  const realPlan = realSources ? createMusePlan(project, data, { onlyExisting: true }) : undefined;
  const duration = Math.round(approved.reduce((total, scene) => total + durationOf(scene), 0) * 10) / 10;
  const selected = project.scenes.find((scene) => scene.id === selectedId) ?? approved[0] ?? project.scenes[0];
  const currentId = playing?.ids[playing.index];
  const playingScene = currentId ? approved.find((scene) => scene.id === currentId) : undefined;
  const previewScene = playingScene ?? selected;
  const previewText = previewScene && sceneVideoText(previewScene, exportSettings);
  const source = previewScene?.source;
  const asset = source?.kind === "media" ? project.media.find((item) => item.id === source.id) : undefined;
  const run = project.exportRun;
  const isExporting = Boolean(run && clock < run.endsAt);
  const progress = run ? Math.round(Math.min(1, Math.max(0, (clock - run.startsAt) / (run.endsAt - run.startsAt))) * 100) : 0;
  const hasScenes = approved.length > 0;

  useEffect(() => {
    if (!run) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock(now);
      if (now >= run.endsAt) window.clearInterval(timer);
    }, 120);
    return () => window.clearInterval(timer);
  }, [run]);

  useEffect(() => {
    if (!playing) return;
    const nextDuration = playingScene ? durationOf(playingScene) : 0;
    const timer = window.setTimeout(() => {
      setPlaying((state) => state && state.index + 1 < state.ids.length
        ? { ...state, index: state.index + 1, elapsed: state.elapsed + nextDuration }
        : undefined);
    }, nextDuration * 1000);
    return () => window.clearTimeout(timer);
  }, [playing, playingScene]);

  function updateExport(patch: Partial<ExportSettings>) {
    writeExportSettings(project.id, patch);
  }

  function editScene(sceneId: string, change: (scene: StoryboardScene) => StoryboardScene) {
    setPlaying(undefined);
    writeProject(project.id, (current) => updateScene(current, sceneId, change));
  }

  async function changeLogo(file?: File) {
    if (!file) return;
    setError("");
    const checked = validateMedia(file, true);
    if ("error" in checked) { setError(checked.error); return; }
    setSavingLogo(true);
    const fileId = id();
    try {
      await saveFile(fileId, file.type === checked.mimeType ? file : file.slice(0, file.size, checked.mimeType));
      let previousId: string | undefined;
      const result = writeProject(project.id, (current) => {
        previousId = current.exportSettings.logo?.id;
        return {
          ...current, exportRun: null,
          exportSettings: { ...current.exportSettings, logo: { id: fileId, name: file.name, size: file.size, mimeType: checked.mimeType } },
        };
      });
      if (result === "unchanged") await deleteFile(fileId);
      if (result === "saved" && previousId) await deleteFile(previousId);
    } catch {
      setError("Không lưu hoặc dọn được tệp logo trong trình duyệt.");
    } finally {
      setSavingLogo(false);
    }
  }

  async function removeLogo() {
    const logo = exportSettings.logo;
    if (!logo) return;
    const result = writeProject(project.id, (current) => ({
      ...current, exportRun: null, exportSettings: { ...current.exportSettings, logo: null },
    }));
    if (result !== "saved") return;
    try { await deleteFile(logo.id); }
    catch { setError("Logo đã được gỡ khỏi dự án. Không thể dọn tệp trong bộ nhớ trình duyệt."); }
  }

  function exportDemo(now: number) {
    setClock(now);
    writeProject(project.id, (current) => {
      const scenes = approvedScenes(current);
      const seconds = Math.round(scenes.reduce((total, scene) => total + durationOf(scene), 0) * 10) / 10;
      if (!scenes.length || scenes.some(activeGeneration) || (current.exportRun && current.exportRun.endsAt > now)) return current;
      return {
        ...current, exportRun: {
          startsAt: now, endsAt: now + 1900, seconds, sceneCount: scenes.length, resolution: current.exportSettings.resolution,
        },
      };
    });
  }

  if (!project.scenes.length) {
    return (
      <section className={s.panel}>
        <Empty icon="export" title="Chưa có cảnh để dựng">Tạo storyboard và duyệt clip hoặc chọn media thật để bắt đầu dựng.</Empty>
        <div className={s.centerActions}><Button variant="primary" onClick={onStoryboard}><Mark name="back" /> Mở storyboard</Button></div>
      </section>
    );
  }

  return (
    <div className={s.workStack}>
      <MuseJobStatus control={muse} preview />
      <div className={s.exportGrid}>
      <section className={`${s.panel} ${s.exportPreviewPanel}`} aria-labelledby="export-preview-heading">
        <div className={s.panelHeader}><div className={s.titleWithIcon}>
          <span className={s.headerIcon}><Mark name="film" /></span><h2 id="export-preview-heading">Xem trước</h2>
        </div><span className={s.pill}>9:16</span></div>
        <div className={s.exportPreviewBody}>
          <div className={s.phonePreview} aria-label="Khung xem trước 9:16">
            {asset && previewScene ? (
              <MediaViewer key={`${previewScene.id}:${asset.id}:${Boolean(playing)}`} asset={asset} imageStyle="cover" video={{
                autoPlay: Boolean(playing), muted: !audioEnabled, controls: !playing,
                onLoadedMetadata: (event) => {
                  const video = event.currentTarget;
                  video.currentTime = Math.min(previewScene.edit.start, Math.max(0, video.duration - 0.1));
                },
                onTimeUpdate: (event) => {
                  const video = event.currentTarget;
                  if (video.currentTime >= previewScene.edit.end) video.pause();
                },
              }} />
            ) : (
              <Empty icon="film" title={source ? "Cảnh DEMO" : "Chưa có nguồn cảnh"}>
                {source ? "Duyệt video hoặc ảnh thật ở storyboard để xem hình ảnh." : "Chọn một phiên bản hoặc media ở storyboard."}
              </Empty>
            )}
            {logoPreview?.url && (
              // eslint-disable-next-line @next/next/no-img-element -- Browser-local Blob URLs need no optimizer.
              <img className={s.previewLogo} src={logoPreview.url} alt="Logo video" />
            )}
            <div className={s.previewText}>
              {previewText?.overlay && <strong>{previewText.overlay}</strong>}
              {previewText?.subtitle && <span>{previewText.subtitle}</span>}
              {exportSettings.cta && (!playing || playing.index === playing.ids.length - 1) && <b>{exportSettings.cta}</b>}
            </div>
          </div>
          <div className={s.previewControls}>
            <Button disabled={!approved.length} aria-pressed={Boolean(playing)} onClick={() => {
              setPlaying(playing ? undefined : { ids: approved.map((scene) => scene.id), index: 0, elapsed: 0 });
            }}>{playing ? "Dừng xem trước" : "Phát cảnh đã duyệt"}</Button>
            <span>{formatTime(playing?.elapsed ?? 0)} / {formatTime(duration)}</span>
          </div>
          {previewScene && <p className={s.muted}>{previewScene.name || "Cảnh chưa đặt tên"} · {formatSeconds(durationOf(previewScene))}</p>}
        </div>
      </section>

      <div className={s.workStack}>
        <section className={s.panel} aria-labelledby="timeline-heading">
          <div className={s.panelHeader}><div className={s.titleWithIcon}>
            <span className={s.headerIcon}><Mark name="scenes" /></span><h2 id="timeline-heading">Thứ tự cảnh</h2>
          </div><span className={s.counter}>{approved.length}/{project.scenes.length} đã duyệt</span></div>
          <div className={s.panelContent}>
            <p className={s.muted}>Tổng thời lượng cảnh đã duyệt · {formatSeconds(duration)}</p>
            <ol className={s.timeline}>
              {project.scenes.map((scene, index) => (
                <li key={scene.id} className={selected?.id === scene.id ? s.timelineSelected : ""}>
                  <button type="button" aria-pressed={selected?.id === scene.id} onClick={() => { setPlaying(undefined); setSelectedId(scene.id); }}>
                    <span className={s.sceneNumber}>{String(index + 1).padStart(2, "0")}</span>
                    <span><strong>{scene.name || "Cảnh chưa đặt tên"}</strong><small>{formatSeconds(durationOf(scene))}</small></span>
                  </button>
                  <div className={s.actions}>
                    <SceneStatus scene={scene} />
                    <IconButton icon="up" label={`Đưa cảnh ${index + 1} lên`} disabled={muse.busy || index === 0} onClick={() => {
                      setPlaying(undefined);
                      writeProject(project.id, (current) => ({ ...current, scenes: moveScene(current.scenes, scene.id, -1), exportRun: null }));
                    }} />
                    <IconButton icon="down" label={`Đưa cảnh ${index + 1} xuống`} disabled={muse.busy || index === project.scenes.length - 1} onClick={() => {
                      setPlaying(undefined);
                      writeProject(project.id, (current) => ({ ...current, scenes: moveScene(current.scenes, scene.id, 1), exportRun: null }));
                    }} />
                  </div>
                </li>
              ))}
            </ol>
            {selected && (
              <div className={s.stack}>
                <div className={s.formGrid}>
                  <Field label="Cắt từ (giây)">
                    <input key={`${selected.id}:start:${selected.edit.start}`} type="number" min="0" step="0.1" disabled={muse.busy}
                      max={Math.round((selected.edit.end - 0.5) * 10) / 10} defaultValue={selected.edit.start}
                      onBlur={(event) => {
                        const value = event.currentTarget.valueAsNumber;
                        editScene(selected.id, (scene) => trimEdit(scene, "start", value));
                        event.currentTarget.value = String(trimEdit(selected, "start", value).edit.start);
                      }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                  </Field>
                  <Field label="Cắt đến (giây)">
                    <input key={`${selected.id}:end:${selected.edit.end}`} type="number" step="0.1" disabled={muse.busy}
                      min={Math.round((selected.edit.start + 0.5) * 10) / 10} max={selected.duration} defaultValue={selected.edit.end}
                      onBlur={(event) => {
                        const value = event.currentTarget.valueAsNumber;
                        editScene(selected.id, (scene) => trimEdit(scene, "end", value));
                        event.currentTarget.value = String(trimEdit(selected, "end", value).edit.end);
                      }} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                  </Field>
                </div>
                <Field label="Phụ đề">
                  <textarea rows={2} maxLength={500} disabled={muse.busy || !subtitlesEnabled} value={selected.edit.subtitle}
                    placeholder={exportSettings.subtitlesEnabled ? selected.dialogue : undefined} onChange={(event) => {
                    const subtitle = event.target.value;
                    editScene(selected.id, (scene) => ({ ...scene, edit: { ...scene.edit, subtitle } }));
                  }} />
                </Field>
                <Field label="Chữ hiển thị trên cảnh">
                  <input maxLength={300} disabled={muse.busy} value={sceneVideoText(selected, exportSettings).overlay} onChange={(event) => {
                    const overlay = event.target.value;
                    editScene(selected.id, (scene) => ({ ...scene, edit: { ...scene.edit, overlay } }));
                  }} />
                </Field>
              </div>
            )}
          </div>
        </section>
        <section className={s.panel} aria-labelledby="export-heading">
          <div className={s.panelHeader}><div className={s.titleWithIcon}>
            <span className={s.headerIcon}><Mark name="export" /></span><h2 id="export-heading">Cấu hình xuất</h2>
          </div>{!realSources && <DemoBadge />}</div>
          <div className={s.panelContent}>
            <div className={s.formGrid}>
              <Field label="Độ phân giải dọc 9:16">
                <select value={exportSettings.resolution} disabled={muse.busy} onChange={(event) => updateExport({ resolution: event.target.value as ExportSettings["resolution"] })}>
                  <option value="1080">1080 × 1920</option><option value="720">720 × 1280</option>
                </select>
              </Field>
            </div>
            <p className={s.muted}>Âm thanh: {audioEnabled ? "Giữ nguyên âm thanh từ clip Muse, không thêm hoặc chỉnh nhạc." : "Xuất video không có âm thanh."}</p>
            <Field label="CTA">
              <input value={exportSettings.cta} maxLength={200} disabled={muse.busy} placeholder="Ví dụ: Liên hệ để được tư vấn"
                onChange={(event) => updateExport({ cta: event.target.value })} />
            </Field>
            <div className={s.splitActions}>
              <input ref={logoInput} type="file" accept={logoExtensions} className={s.visuallyHidden} tabIndex={-1} aria-label="Chọn tệp logo"
                onChange={(event) => { void changeLogo(event.target.files?.[0]); event.target.value = ""; }} />
              <Button disabled={savingLogo || muse.busy} onClick={() => logoInput.current?.click()}><Mark name="upload" /> {savingLogo ? "Đang lưu…" : "Tải logo"}</Button>
              {exportSettings.logo && <div className={s.actions}>
                <span className={s.fileName}>{exportSettings.logo.name}</span>
                <IconButton icon="close" label="Gỡ logo" disabled={savingLogo || muse.busy} onClick={() => void removeLogo()} />
              </div>}
            </div>
            {(error || logoPreview?.error) && <p role="alert" className={s.error}>{error || logoPreview?.error}</p>}
            {!realSources && <p className={s.notice}>Các cảnh DEMO chưa có tệp video. Chọn nguồn thật hoặc tạo video với Muse.ai để xuất MP4.</p>}
            {!hasScenes && <p className={s.muted}>Duyệt ít nhất một cảnh để xuất video.</p>}
            <div className={s.splitActions}>
              <span className={s.muted}>MP4 · 9:16 · {formatSeconds(duration)}</span>
              {realSources ? (
                <Button variant="primary" disabled={!realPlan?.plan || muse.busy} onClick={() => {
                  if (realPlan?.plan) void muse.start(realPlan.plan);
                }}>Xuất MP4 thật <Mark name="export" /></Button>
              ) : (
                <Button variant="primary" onClick={() => exportDemo(Date.now())} disabled={!hasScenes || isExporting || muse.busy || approved.some(activeGeneration)}>
                  {isExporting ? "Đang mô phỏng xuất…" : "Xuất MP4 (DEMO)"} <Mark name="export" />
                </Button>
              )}
            </div>
            {run && <div role="status" className={s.stack}>
              <progress className={s.progress} max={100} value={progress} aria-label="Tiến trình xuất DEMO" />
              <p className={s.muted}>{isExporting ? `Đang mô phỏng ghép ${run.sceneCount} cảnh · ${progress}%` : "Mô phỏng xuất hoàn tất. Chưa có tệp MP4."}</p>
            </div>}
          </div>
        </section>
      </div>
      </div>
    </div>
  );
}
