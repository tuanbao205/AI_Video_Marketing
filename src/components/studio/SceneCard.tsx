import { useState } from "react";
import type { GenerationSettings, Project, StoryboardScene } from "./types";
import {
  activeGeneration, changeDuration, describeSettings, formatCost, formatSeconds, isMuseVideoSettings,
  reviseScene, sceneStatus, updateScene,
} from "./model";
import { writeProject } from "./store";
import { generationReady } from "./GenerationDialog";
import MuseHandoff from "./MuseHandoff";
import { shouldAutoTranslateScene } from "./manual-workflow";
import References from "./References";
import { Button, DemoBadge, Empty, Field, IconButton, Mark, MediaViewer } from "./ui";
import s from "./studio.module.css";

export function SceneStatus({ scene }: { scene: StoryboardScene }) {
  const status = sceneStatus(scene);
  const tone = status === "Đã duyệt" ? "good" : status === "Lỗi DEMO" || status === "Cần sửa" ? "bad"
    : status === "Chưa tạo" ? "neutral" : "working";
  return <span className={`${s.status} ${s[tone]}`}><span aria-hidden="true" />{status}</span>;
}

type SceneCardProps = {
  project: Project;
  scene: StoryboardScene;
  index: number;
  settings: GenerationSettings;
  onMove: (direction: -1 | 1) => void;
  onDelete: () => void;
  onSettings: () => void;
  onGenerate: () => void;
  onMuse: () => void;
  minScenes: boolean;
  automationBusy: boolean;
  onRewritePrompt?: () => void;
  promptProviderName: string;
  rewritingPrompt: boolean;
  rewriteStatus?: { text: string; error?: boolean };
  onTranslatePrompt?: (promptEn: string) => void;
  translatingPrompt: boolean;
  translationStatus?: { text: string; error?: boolean };
};

export default function SceneCard({ project, scene, index, settings, onMove, onDelete, onSettings, onGenerate, onMuse, minScenes,
  automationBusy, onRewritePrompt, promptProviderName, rewritingPrompt, rewriteStatus,
  onTranslatePrompt, translatingPrompt, translationStatus }: SceneCardProps) {
  const [museOpen, setMuseOpen] = useState(false);
  const [englishEdited, setEnglishEdited] = useState(false);
  const busy = automationBusy || Boolean(activeGeneration(scene));
  const usesMuse = isMuseVideoSettings(settings);
  const autoTranslateOnBlur = shouldAutoTranslateScene(scene, Boolean(onTranslatePrompt));
  const source = scene.source;
  const sourceAsset = source?.kind === "media" ? project.media.find((asset) => asset.id === source.id) : undefined;
  const sourceVersion = source?.kind === "generation" ? scene.generations.find((job) => job.id === source.id) : undefined;
  const versionNumber = sourceVersion ? scene.generations.indexOf(sourceVersion) + 1 : 0;
  const latest = scene.generations.at(-1);

  function update(change: (current: StoryboardScene) => StoryboardScene) {
    writeProject(project.id, (current) => updateScene(current, scene.id, change));
  }

  function setText(key: "name" | "promptVi" | "promptEn", value: string) {
    update((current) => current[key] === value ? current : reviseScene(current, { [key]: value }));
  }

  return (
    <article className={s.panel} aria-label={`Cảnh ${index + 1}: ${scene.name || "Chưa đặt tên"}`}>
      <div className={s.panelHeader}>
        <div className={s.titleWithIcon}><span className={s.sceneNumber}>{String(index + 1).padStart(2, "0")}</span>
          <div className={s.sceneHeading}><h2>{scene.name || "Cảnh chưa đặt tên"}</h2>{scene.creationMode !== "manual" && <p>{formatSeconds(scene.duration)}</p>}</div>
        </div>
        <div className={s.actions}>
          <SceneStatus scene={scene} />
          <IconButton icon="up" label="Di chuyển lên" disabled={automationBusy || index === 0} onClick={() => onMove(-1)} />
          <IconButton icon="down" label="Di chuyển xuống" disabled={automationBusy || index === project.scenes.length - 1} onClick={() => onMove(1)} />
          <IconButton icon="close" label="Xóa cảnh" disabled={minScenes || busy} onClick={onDelete} />
        </div>
      </div>
      <div className={s.sceneBody}>
        <div className={s.sceneFields}>
          <Field label="Prompt tiếng Anh cho Muse.ai">
            <textarea rows={12} disabled={busy} value={scene.promptEn} maxLength={10000}
              onChange={(event) => { if (autoTranslateOnBlur) setEnglishEdited(true); setText("promptEn", event.target.value); }}
              onBlur={(blurEvent) => { if (autoTranslateOnBlur && englishEdited && onTranslatePrompt) {
                setEnglishEdited(false); onTranslatePrompt(blurEvent.currentTarget.value);
              } }} />
          </Field>
          <div className={s.stack} aria-label="Cài đặt cảnh">
            {scene.creationMode !== "manual" && (
              <>
                {englishEdited && <p className={s.muted}>Bản tiếng Việt sẽ được dịch lại sau khi bạn rời ô prompt tiếng Anh.</p>}
                <Field label="Bản dịch tiếng Việt đầy đủ từ prompt tiếng Anh">
                  <textarea rows={12} disabled={busy || translatingPrompt} value={scene.promptVi} maxLength={10000}
                    onChange={(event) => setText("promptVi", event.target.value)} />
                </Field>
                <div className={s.actions}>
                  {onTranslatePrompt && <Button disabled={busy || translatingPrompt || !scene.promptEn.trim()}
                    onClick={() => { setEnglishEdited(false); onTranslatePrompt(scene.promptEn); }}>
                    {translatingPrompt ? "Đang dịch…" : "Đồng bộ bản dịch từ prompt tiếng Anh"}
                  </Button>}
                  {translationStatus && <span role={translationStatus.error ? "alert" : "status"}
                    className={translationStatus.error ? s.error : s.muted}>{translationStatus.text}</span>}
                </div>
              </>
            )}
            <div className={scene.creationMode === "manual" ? s.stack : s.formGrid}>
              <Field label="Tên cảnh"><input value={scene.name} disabled={busy} maxLength={120} onChange={(event) => setText("name", event.target.value)} /></Field>
              {scene.creationMode !== "manual" && (
                <Field label="Thời lượng cảnh">
                  <select disabled={busy} value={scene.duration} onChange={(event) => {
                    const duration = Number(event.target.value);
                    update((current) => changeDuration(current, duration));
                  }}>
                    {Array.from({ length: 60 }, (_, duration) => duration + 1).map((duration) => (
                      <option key={duration} value={duration}>{duration} giây</option>
                    ))}
                  </select>
                </Field>
              )}
            </div>
            {onRewritePrompt && (
              <div className={s.actions}>
                <Button disabled={busy} onClick={onRewritePrompt}>
                  {rewritingPrompt ? "Đang viết và dịch prompt…" : `Viết lại prompt với ${promptProviderName}`}
                </Button>
                {rewriteStatus && <span role={rewriteStatus.error ? "alert" : "status"}
                  className={rewriteStatus.error ? s.error : s.muted}>{rewriteStatus.text}</span>}
              </div>
            )}
            <References key={scene.id} media={project.media} references={scene.references} disabled={busy}
              onChange={(references) => update((current) => reviseScene(current, { references }))} />
            <div className={s.approvalBar}>
              <Button variant={scene.scriptApproved ? "secondary" : "primary"} disabled={busy || !generationReady(scene)}
                aria-pressed={scene.scriptApproved}
                onClick={() => update((current) => ({ ...current, scriptApproved: !current.scriptApproved }))}>
                <Mark name="check" />{scene.scriptApproved ? "Đã duyệt kịch bản" : "Duyệt kịch bản cảnh"}
              </Button>
              {!generationReady(scene) && <span className={s.muted}>Điền tên cảnh và prompt tiếng Anh để duyệt.</span>}
              {scene.creationMode === "manual" && <span className={s.muted}>Duyệt cảnh chỉ dùng cho DEMO; tạo Muse không cần duyệt.</span>}
            </div>
          </div>
        </div>
        <div className={s.sceneResult}>
          <div className={s.resultHeader}><strong>Kết quả cảnh</strong>{!sourceAsset && <DemoBadge />}</div>
          <div className={s.scenePreview}>
            {sourceAsset ? <MediaViewer key={sourceAsset.id} asset={sourceAsset} /> : sourceVersion ? (
              <Empty icon="film" title="Hoàn thành DEMO">Lần {versionNumber} · Chọn media thật để xem hình ảnh hoặc video.</Empty>
            ) : <Empty icon="film" title={activeGeneration(scene) ? "Đang mô phỏng tạo cảnh" : "Chưa có clip"}>Bạn có thể dùng video hoặc ảnh đã tải lên.</Empty>}
          </div>
          {latest?.status === "failed" && <p className={s.error} role="status">Lượt tạo gần nhất gặp lỗi mô phỏng. Hãy thử tạo lại cảnh.</p>}
          {sourceVersion && sourceVersion.revision !== scene.revision && <p className={s.notice}>Phiên bản DEMO dùng nội dung trước lần chỉnh sửa gần nhất.</p>}
          <Field label="Nguồn dùng cho cảnh">
            <select value={source ? `${source.kind}:${source.id}` : ""} disabled={busy}
              onChange={(event) => {
                const [kind, sourceId] = event.target.value.split(":");
                update((current) => ({
                  ...current,
                  source: sourceId && (kind === "media" || kind === "generation") ? { kind, id: sourceId } : null,
                  review: "pending",
                }));
              }}>
              <option value="">Chọn phiên bản hoặc media thật</option>
              {scene.generations.some((job) => job.status === "done") && (
                <optgroup label="Phiên bản DEMO">
                  {scene.generations.map((job, version) => job.status === "done" ? (
                    <option key={job.id} value={`generation:${job.id}`}>Lần {version + 1} · {job.settings.model} · DEMO</option>
                  ) : null)}
                </optgroup>
              )}
              {project.media.length > 0 && <optgroup label="Media thật">
                {project.media.map((asset) => <option key={asset.id} value={`media:${asset.id}`}>{asset.name}</option>)}
              </optgroup>}
            </select>
          </Field>
          {!source && project.media.some((asset) => asset.kind === "image") && (
            <p className={s.muted}>Khi để trống nguồn cảnh, Muse tự đính kèm tất cả {project.media.filter((asset) => asset.kind === "image").length} ảnh trong dự án cho mỗi cảnh tạo mới (không chỉ ảnh được AI chọn trong Media tham chiếu).</p>
          )}
          <div className={s.actions}>
            <Button disabled={!source || busy || scene.review === "approved"} onClick={() => update((current) => ({ ...current, review: "approved" }))}>
              <Mark name="check" /> Duyệt clip
            </Button>
            <Button variant="ghost" disabled={!source || busy || scene.review === "needsRevision"}
              onClick={() => update((current) => ({ ...current, review: "needsRevision" }))}>Cần sửa</Button>
          </div>
          <div className={s.sceneSettings}>
            <div className={s.resultHeader}><strong>AI tạo cảnh</strong>
              <IconButton icon="settings" label="Cài đặt AI riêng cho cảnh" disabled={busy} onClick={onSettings} />
            </div>
            <p>{describeSettings(settings)}</p>
            <small>{settings.aspectRatio} · {settings.website && settings.kind === "unverified" ? "Chưa xác minh" : scene.settingsOverride ? "Riêng cho cảnh" : "Theo dự án"}</small>
            {settings.supportedDurations.length > 0 && <small>Hỗ trợ {settings.supportedDurations.join(", ")} giây</small>}
            <small>Chi phí dự kiến · {formatCost(settings.estimatedCost)}</small>
          </div>
          {usesMuse && <>
            <Button variant="primary" disabled={!generationReady(scene) || busy} onClick={onMuse}>
              {source ? "Tạo lại cảnh với Muse.ai" : "Tạo cảnh với Muse.ai"} <Mark name="arrow" />
            </Button>
            <Button variant="ghost" disabled={!generationReady(scene) || busy} onClick={() => setMuseOpen(true)}>Tạo thủ công trên Muse.ai</Button>
          </>}
          <Button disabled={!scene.scriptApproved || busy} onClick={onGenerate}>
            {scene.generations.length ? "Tạo lại cảnh này" : "Tạo riêng cảnh này"}{usesMuse ? " (DEMO)" : ""}
          </Button>
          {scene.generations.length > 0 && (
            <details className={s.history}>
              <summary>Lịch sử tạo · {scene.generations.length} lượt</summary>
              <ol>
                {scene.generations.map((job, version) => (
                  <li key={job.id}>
                    <strong>Lần {version + 1}</strong> · {describeSettings(job.settings)}<br />
                    {job.status === "done" ? "Hoàn thành DEMO" : job.status === "failed" ? "Lỗi DEMO" : job.status === "queued" ? "Đang chờ" : "Đang tạo"}
                    <br /><span>Chi phí dự kiến · {formatCost(job.settings.estimatedCost)}</span>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      </div>
      {museOpen && usesMuse && <MuseHandoff project={project} scene={scene} settings={settings} onClose={() => setMuseOpen(false)} />}
    </article>
  );
}
