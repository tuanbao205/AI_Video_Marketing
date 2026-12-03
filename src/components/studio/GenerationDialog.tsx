import { useState } from "react";
import {
  activeGeneration, buildScenePrompt, describeSettings, formatCost, formatSeconds, id, mediaForScene,
  resolveSettings, startGenerations,
} from "./model";
import { writeStudio } from "./store";
import type { Project, StoryboardScene, StudioData, VideoGeneration } from "./types";
import { Button, DemoBadge, Dialog } from "./ui";
import s from "./studio.module.css";

function prepare(data: StudioData, project: Project, sceneId?: string) {
  const candidates = sceneId
    ? project.scenes.filter((scene) => scene.id === sceneId && !activeGeneration(scene))
    : project.scenes.filter((scene) => scene.scriptApproved && !scene.source && !activeGeneration(scene));
  return candidates.map((scene) => {
    const settings = resolveSettings(data, project, "video", scene);
    const references = mediaForScene(project, scene);
    let issue = "";
    if (!scene.scriptApproved) issue = "Duyệt storyboard của cảnh trước.";
    else if (!settings.enabled || !settings.website.trim() || !settings.model.trim()) issue = "Chọn website và model.";
    else if (settings.supportedDurations.length && !settings.supportedDurations.includes(scene.duration)) {
      issue = `Thời lượng hỗ trợ: ${settings.supportedDurations.join(", ")} giây.`;
    }
    return { scene, settings, references, issue };
  });
}

function matchesConfirmation(before: ReturnType<typeof prepare>, after: ReturnType<typeof prepare>) {
  if (before.length !== after.length) return false;
  return before.every((item, index) => {
    const current = after[index];
    return item.scene.id === current.scene.id && item.scene.revision === current.scene.revision
      && JSON.stringify(item.settings) === JSON.stringify(current.settings)
      && item.references.map(({ id }) => id).join() === current.references.map(({ id }) => id).join();
  });
}

export function generationReady(scene: StoryboardScene) {
  return scene.name.trim() && scene.promptEn.trim();
}

export default function GenerationDialog({ project, data, sceneId, onClose }:
  { project: Project; data: StudioData; sceneId?: string; onClose: () => void }) {
  const [simulateError, setSimulateError] = useState(false);
  const [error, setError] = useState("");
  const [confirmation] = useState(() => ({ entries: prepare(data, project, sceneId), rules: project.rules }));
  const entries = confirmation.entries;
  const latestEntries = prepare(data, project, sceneId);
  const stale = !matchesConfirmation(entries, latestEntries) || JSON.stringify(confirmation.rules) !== JSON.stringify(project.rules);
  const canStart = !stale && entries.length > 0 && entries.every((entry) => !entry.issue);

  function confirm(now: number) {
    if (!canStart) return;
    const result = writeStudio((current) => {
      const latest = current.projects.find(({ id }) => id === project.id);
      if (!latest) return current;
      const currentEntries = prepare(current, latest, sceneId);
      if (currentEntries.some((entry) => entry.issue) || !matchesConfirmation(entries, currentEntries)
        || JSON.stringify(latest.rules) !== JSON.stringify(confirmation.rules)) return current;
      const jobs = new Map<string, VideoGeneration>(currentEntries.map(({ scene, settings, references }, index) => {
        const startsAt = now + 420 + index * 340;
        return [scene.id, {
          id: id(), settings, references: references.map(({ id, name }) => ({ id, name })),
          rules: latest.rules, promptVi: buildScenePrompt(scene.promptVi, latest, references, "vi"),
          promptEn: buildScenePrompt(scene.promptEn, latest, references, "en"), duration: scene.duration,
          revision: scene.revision, requestedAt: now, startsAt, endsAt: startsAt + 1550,
          status: "queued", demoFailure: simulateError && index === 0,
        }];
      }));
      return { ...current, projects: current.projects.map((item) => item.id === latest.id ? startGenerations(latest, jobs) : item) };
    });
    if (result === "unchanged") setError("Storyboard hoặc cấu hình đã thay đổi. Kiểm tra lại các cảnh trước khi xác nhận.");
    else onClose();
  }

  return (
    <Dialog title={sceneId ? "Xác nhận tạo riêng một cảnh" : "Xác nhận tạo video"} onClose={onClose} wide>
      <div className={s.stack}>
        <div className={s.inlineMeta}><DemoBadge /><span>{entries.length} cảnh · Mô phỏng tiến trình, không phát sinh chi phí.</span></div>
        {!entries.length && <p className={s.notice}>Duyệt storyboard của cảnh cần tạo trước. Với cảnh đã có kết quả, dùng nút tạo lại riêng cảnh đó.</p>}
        {entries.length > 0 && (
          <ol className={s.confirmList}>
            {entries.map(({ scene, settings, references, issue }) => (
              <li key={scene.id}>
                <strong>Cảnh {project.scenes.indexOf(scene) + 1} · {scene.name}</strong>
                <div>{describeSettings(settings)}{settings.website && settings.kind === "unverified" ? " · Chưa xác minh" : ""}</div>
                <div>{settings.aspectRatio} · {formatSeconds(scene.duration)} · Chi phí dự kiến: {formatCost(settings.estimatedCost)}</div>
                <div>Tham chiếu: {references.map((asset) => asset.name).join(", ") || "Chưa gắn media"}</div>
                {issue && <p className={s.error}>{issue}</p>}
              </li>
            ))}
          </ol>
        )}
        {canStart && (
          <details className={s.testDetails}>
            <summary>Tùy chọn kiểm thử</summary>
            <label className={s.checkLabel}><input type="checkbox" checked={simulateError}
              onChange={(event) => setSimulateError(event.target.checked)} /> Mô phỏng lỗi ở cảnh đầu tiên</label>
          </details>
        )}
        {(error || stale) && <p className={s.error} role="alert">{error || "Storyboard hoặc cấu hình đã thay đổi. Mở lại xác nhận để xem thông tin mới."}</p>}
        <div className={s.dialogActions}>
          <Button onClick={onClose}>Hủy</Button>
          <Button variant="primary" disabled={!canStart} onClick={() => confirm(Date.now())}>Xác nhận tạo DEMO</Button>
        </div>
      </div>
    </Dialog>
  );
}
