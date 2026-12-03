"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { getPromptProvider, promptProviders } from "../../lib/ai/catalog";
import { VISION_IMAGES_PER_REQUEST } from "../../lib/ai/batching";
import type { PromptProviderStatuses } from "../../lib/ai/catalog";
import AISettings from "./AISettings";
import ExportPanel from "./ExportPanel";
import MediaLibrary from "./MediaLibrary";
import ProjectSidebar from "./ProjectSidebar";
import StoryboardEditor from "./StoryboardEditor";
import StudioChat from "./StudioChat";
import { requestStoryboardDraft, requestVietnameseTranslation, requestVietnameseLines, requestVision } from "./prompt-client";
import { requestedSceneCount, storyboardSegments } from "./storyboard-duration";
import { translationCheckpointKey, createStoryboardRecovery } from "./storyboard-recovery";
import { translateWithLineCheckpoints } from "./translation-recovery";
import type { StoryboardRecovery } from "./storyboard-recovery";
import { useMuseJob } from "./useMuseJob";
import { deleteFile } from "./media";
import { visionImageForAsset } from "./vision-image";
import { activeGeneration, createProject, id, promptSettings, resolveBackgroundMusic, storyboardRequest, storyboardScenes } from "./model";
import { getStudioData, useStudioData, writeExportSettings, writeProject, writeStudio } from "./store";
import type { AiStage, Project, Workspace } from "./types";
import { Button, Dialog, Empty, Field, Mark } from "./ui";
import s from "./studio.module.css";

const areas = [
  { id: "studio", label: "Studio", icon: "chat", title: "Lên ý tưởng video", detail: "Trao đổi với trợ lý và đính kèm tư liệu cho video." },
  { id: "storyboard", label: "Storyboard & Tạo cảnh", icon: "scenes", title: "Storyboard & Tạo cảnh", detail: "Thêm cảnh thủ công và tạo video với Muse.ai, không cần tạo kịch bản bằng Gemini." },
  { id: "export", label: "Chỉnh sửa & Xuất", icon: "export", title: "Chỉnh sửa & Xuất", detail: "Xem trước các cảnh và xuất video MP4." },
] as const;

type CompletedStoryboardPart = Awaited<ReturnType<typeof requestStoryboardDraft>>;

type Modal =
  | { kind: "project"; project?: Project }
  | { kind: "delete"; project: Project }
  | { kind: "storyboard" }
  | { kind: "settings"; sceneId?: string; stage?: AiStage };

export default function Studio({ promptStatuses }: { promptStatuses: PromptProviderStatuses }) {
  const { data, error } = useStudioData();
  const upload = useRef<HTMLInputElement>(null);
  const storyboardRequestInProgress = useRef<AbortController>(null);
  const storyboardRecovery = useRef<StoryboardRecovery | null>(null);
  const [modal, setModal] = useState<Modal>();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState<string>();
  const [creatingProgress, setCreatingProgress] = useState("");
  const [scriptError, setScriptError] = useState<{ projectId: string; message: string }>();
  const [openGenerationFor, setOpenGenerationFor] = useState<string>();
  const [message, setMessage] = useState("");
  const promptProvider = getPromptProvider(data?.promptProvider);
  const providerName = promptProviders[promptProvider].label;
  const status = promptStatuses[promptProvider];
  const promptConfigured = status.configured && Boolean(status.model);
  const project = data?.projects.find(({ id }) => id === data.activeProjectId);
  const muse = useMuseJob(project);
  const projectId = project?.id;
  const workspace = data?.workspace ?? "studio";
  const current = areas.find((area) => area.id === workspace) ?? areas[0];

  useEffect(() => () => storyboardRequestInProgress.current?.abort(), []);

  function changeArea(area: Workspace) {
    writeStudio((state) => state.workspace === area ? state : { ...state, workspace: area });
    window.scrollTo({ top: 0 });
  }

  function selectProject(id: string) {
    setMessage("");
    setModal(undefined);
    setOpenGenerationFor(undefined);
    writeStudio((state) => ({ ...state, activeProjectId: id }));
    window.scrollTo({ top: 0 });
  }

  function openProjectDialog(target?: Project) {
    setName(target?.name ?? "");
    setModal({ kind: "project", project: target });
  }

  function submitProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName || modal?.kind !== "project") return;
    const target = modal.project;
    if (target) writeProject(target.id, (current) => ({ ...current, name: cleanName }));
    else {
      const created = createProject(cleanName);
      writeStudio((state) => ({ ...state, projects: [...state.projects, created], activeProjectId: created.id }));
      window.scrollTo({ top: 0 });
    }
    setModal(undefined);
    setMessage("");
  }

  async function removeProject(target: Project) {
    const files: string[] = [];
    const result = writeStudio((state) => {
      const latest = state.projects.find(({ id }) => id === target.id);
      if (!latest) return state;
      files.push(...latest.media.map(({ id }) => id));
      if (latest.exportSettings.logo) files.push(latest.exportSettings.logo.id);
      const projects = state.projects.filter(({ id }) => id !== target.id);
      const active = state.activeProjectId === target.id;
      return { ...state, projects, activeProjectId: active ? projects[0]?.id ?? null : state.activeProjectId, workspace: active ? "studio" : state.workspace };
    });
    setModal(undefined);
    if (result !== "saved") return;
    if (storyboardRecovery.current?.projectId === target.id) storyboardRecovery.current = null;
    const cleanup = await Promise.allSettled(files.map(deleteFile));
    if (cleanup.some(({ status }) => status === "rejected")) setMessage("Đã xóa dự án. Một số tệp chưa dọn được trong bộ nhớ trình duyệt.");
  }

  async function makeScript(targetId: string, replace = false) {
    if (storyboardRequestInProgress.current) return;
    const start = getStudioData();
    const target = start?.projects.find(({ id }) => id === targetId);
    if (!start || !target) return;
    const provider = getPromptProvider(start.promptProvider);
    if (!promptStatuses[provider].configured || !promptStatuses[provider].model) {
      openPromptSettings();
      return;
    }
    if (muse.busy || target.scenes.some(activeGeneration) || (!replace && target.scenes.length)) {
      setScriptError({ projectId: targetId, message: "Storyboard đã thay đổi hoặc có cảnh đang tạo. Kiểm tra dự án rồi thử lại." });
      return;
    }
    let input: ReturnType<typeof storyboardRequest>["input"];
    let assets: ReturnType<typeof storyboardRequest>["assets"];
    let batches: ReturnType<typeof storyboardSegments>;
    try {
      ({ input, assets } = storyboardRequest(start, target));
      batches = storyboardSegments(input.seconds, requestedSceneCount(input.brief));
    }
    catch (error) {
      setScriptError({ projectId: targetId, message: error instanceof Error ? error.message : "Thời lượng video không hợp lệ." });
      return;
    }
    if (assets.length > 100) {
      setScriptError({ projectId: targetId, message: "Một storyboard hỗ trợ tối đa 100 tệp tham chiếu. Hãy chọn một nhóm bằng @tên_tệp." });
      return;
    }
    if (!input.brief && !assets.length) {
      setScriptError({ projectId: targetId, message: "Nhập ý tưởng hoặc thêm media trước khi tạo kịch bản." });
      return;
    }

    const request = new AbortController();
    storyboardRequestInProgress.current = request;
    setCreating(targetId);
    setCreatingProgress("");
    setModal(undefined);
    setMessage("");
    setScriptError(undefined);
    try {
      // Cache completed work in this tab so a retry after a timeout resumes
      // from the failed image batch/segment instead of charging for all prior calls.
      const baseInput = input;
      const recoveryKey = JSON.stringify({
        projectId: targetId, provider, model: promptStatuses[provider].model,
        input: baseInput, assets: assets.map(({ id, size, mimeType }) => ({ id, size, mimeType })),
        batches,
      });
      const recovery = createStoryboardRecovery(storyboardRecovery.current, recoveryKey, targetId);
      storyboardRecovery.current = recovery;
      const images = assets.filter((asset) => asset.kind === "image");
      const missing = images.filter(({ alias }) => !recovery.vision.has(alias));
      const batchesOfImages = Math.ceil(missing.length / VISION_IMAGES_PER_REQUEST);
      for (let offset = 0; offset < missing.length; offset += VISION_IMAGES_PER_REQUEST) {
        request.signal.throwIfAborted();
        setCreatingProgress(`Đang phân tích ảnh ${Math.min(offset + VISION_IMAGES_PER_REQUEST, missing.length)}/${missing.length} còn thiếu (lượt ${Math.floor(offset / VISION_IMAGES_PER_REQUEST) + 1}/${batchesOfImages})…`);
        const batch = await Promise.all(missing.slice(offset, offset + VISION_IMAGES_PER_REQUEST)
          .map((asset) => visionImageForAsset(asset, request.signal)));
        const analyzed = await requestVision(provider, batch, request.signal);
        request.signal.throwIfAborted();
        for (const item of analyzed.images) recovery.vision.set(item.alias, item);
      }
      input = { ...input, references: input.references.map((reference) => ({
        ...reference, ...(recovery.vision.get(reference.alias) ?? {}),
      })) };
      // PHASE 1: Save all English storyboard segments before translation starts.
      // A slow translation must never discard already generated English prompts.
      const englishParts: { segmentIndex: number; scenes: CompletedStoryboardPart["scenes"] }[] = [];
      let usedModel = "";
      for (const segment of batches) {
        request.signal.throwIfAborted();
        let generated = recovery.parts.get(segment.index);
        if (!generated) {
          setCreatingProgress(`Đang viết kịch bản tiếng Anh phần ${segment.index}/${segment.count}…`);
          generated = await requestStoryboardDraft(provider, { ...input, segment }, request.signal);
          request.signal.throwIfAborted();
          recovery.parts.set(segment.index, generated);
        } else {
          setCreatingProgress(`Đã khôi phục bản tiếng Anh phần ${segment.index}/${segment.count}…`);
        }
        usedModel = generated.model;
        englishParts.push({ segmentIndex: segment.index, scenes: generated.scenes });
      }
      // PHASE 2: Translate one shot at a time and checkpoint immediately.
      // Retrying after a timeout only translates missing scenes, never regenerates English shots.
      const drafts: CompletedStoryboardPart["scenes"] = [];
      const totalScenes = englishParts.reduce((sum, part) => sum + part.scenes.length, 0);
      let position = 0;
      for (const { segmentIndex, scenes } of englishParts) {
        for (let sceneIndex = 0; sceneIndex < scenes.length; sceneIndex++) {
          request.signal.throwIfAborted();
          position += 1;
          const scene = scenes[sceneIndex];
          const cacheKey = translationCheckpointKey(segmentIndex, sceneIndex);
          let promptVi = recovery.translations.get(cacheKey);
          if (!promptVi) {
            if (!recovery.translationTimeouts.has(cacheKey)) {
              setCreatingProgress(`Đang dịch prompt cảnh ${position}/${totalScenes}…`);
              try {
                promptVi = await requestVietnameseTranslation(provider, scene.promptEn, request.signal);
              } catch (error) {
                // Do not automatically retry a request that may still be billing upstream.
                // Only the next user-initiated attempt switches to small line batches.
                if (error instanceof Error && /mất quá nhiều thời gian khi dịch prompt/u.test(error.message)) {
                  recovery.translationTimeouts.add(cacheKey);
                }
                throw error;
              }
            } else {
              // A full-scene translation previously timed out. Retry smaller batches,
              // retaining each successful line even if a later API call times out.
              promptVi = await translateWithLineCheckpoints(
                scene.promptEn, cacheKey, recovery.translatedLines,
                async (lines) => {
                  request.signal.throwIfAborted();
                  const answer = await requestVietnameseLines(provider, lines, request.signal);
                  request.signal.throwIfAborted();
                  return answer;
                },
                (first, last, total) => setCreatingProgress(
                  `Đang dịch cảnh ${position}/${totalScenes}, dòng ${first}–${last}/${total}…`),
              );
            }
            request.signal.throwIfAborted();
            recovery.translations.set(cacheKey, promptVi);
          } else {
            setCreatingProgress(`Đã khôi phục bản dịch cảnh ${position}/${totalScenes}…`);
          }
          drafts.push({ ...scene, promptVi });
        }
      }
      const settings = promptSettings(provider, usedModel);
      const scenes = storyboardScenes(drafts, input.seconds, assets);
      const result = writeStudio((state) => {
        const latest = state.projects.find(({ id }) => id === targetId);
        if (!latest || latest.museJobId !== target.museJobId ||
          (latest.scenes !== target.scenes && JSON.stringify(latest.scenes) !== JSON.stringify(target.scenes))) return state;
        const current = storyboardRequest(state, latest);
        if (JSON.stringify(current.input) !== JSON.stringify(baseInput) ||
          current.assets.some(({ id }, index) => id !== assets[index]?.id)) return state;
        const draft = latest.chatDraft === target.chatDraft ? latest.chatDraft.trim() : "";
        const updated: Project = {
          ...latest, scenes, exportRun: null, chatDraft: draft ? "" : latest.chatDraft,
          messages: draft ? [...latest.messages, { id: id(), role: "user", text: draft, createdAt: Date.now() }] : latest.messages,
          storyboardRun: {
            createdAt: Date.now(), idea: input.brief, scriptSettings: settings, promptSettings: settings,
          },
        };
        return {
          ...state, projects: state.projects.map((item) => item.id === targetId ? updated : item),
          workspace: state.activeProjectId === targetId && state.workspace === "studio" ? "storyboard" : state.workspace,
        };
      });
      if (result === "saved") storyboardRecovery.current = null;
      if (result === "unchanged") {
        setScriptError({ projectId: targetId, message: "Dự án đã thay đổi trong lúc tạo. Bấm “Tạo kịch bản” để thử lại." });
      }
    } catch (cause) {
      if (!request.signal.aborted) setScriptError({
        projectId: targetId,
        message: (cause instanceof Error ? cause.message : "Không thể tạo kịch bản. Hãy thử lại.") +
          (storyboardRecovery.current?.vision.size || storyboardRecovery.current?.parts.size || storyboardRecovery.current?.translations.size || storyboardRecovery.current?.translatedLines.size
            ? " Các phần đã hoàn thành được giữ trong tab này; bấm ‘Tạo kịch bản’ để tiếp tục, không cần tải ảnh lại."
            : ""),
      });
    } finally {
      storyboardRequestInProgress.current = null;
      if (!request.signal.aborted) { setCreating(undefined); setCreatingProgress(""); }
    }
  }

  function openPromptSettings() {
    setModal({ kind: "settings", stage: "prompt" });
  }

  function requestScript() {
    if (!project || storyboardRequestInProgress.current) return;
    if (!promptConfigured) {
      openPromptSettings();
      return;
    }
    if (muse.busy || project.scenes.some(activeGeneration)) {
      setMessage("Chờ lượt tạo cảnh đang chạy trước khi thay storyboard.");
    } else if (project.scenes.length) setModal({ kind: "storyboard" });
    else void makeScript(project.id);
  }

  function send() {
    if (!project || storyboardRequestInProgress.current) return;
    const command = project.chatDraft.match(/(?:^|\s)\/(kịch_bản|chia_cảnh|tạo_video|sửa_cảnh)(?=\s|$)/u)?.[1];
    if (!command || command === "kịch_bản" || (command === "chia_cảnh" && !project.scenes.length)) {
      requestScript();
      return;
    }
    if (!project.scenes.length) {
      setMessage("Tạo kịch bản trước khi chỉnh cảnh hoặc tạo video.");
      return;
    }
    writeProject(project.id, (target) => ({
      ...target, chatDraft: "", messages: [...target.messages, { id: id(), role: "user", text: target.chatDraft, createdAt: Date.now() }],
    }));
    if (command === "tạo_video") setOpenGenerationFor(project.id);
    changeArea("storyboard");
  }

  if (!data) return <main className={s.loading}>Đang mở Studio…</main>;

  const settingsScene = modal?.kind === "settings" ? project?.scenes.find(({ id }) => id === modal.sceneId) : undefined;

  return (
    <div className={s.studioRoot}>
      <ProjectSidebar projects={data.projects} selectedId={projectId ?? null} onChoose={selectProject}
        onCreate={() => openProjectDialog()} onRename={openProjectDialog}
        onDelete={(target) => setModal({ kind: "delete", project: target })} onSettings={() => setModal({ kind: "settings" })} />
      <main className={s.main}>
        <div className={s.topbar}>
          <div className={s.breadcrumb}><Mark name="project" /><span>Dự án</span><span aria-hidden="true">/</span><strong>{project?.name ?? "Chưa có dự án"}</strong></div>
          <div className={s.mode}>
            <span className={s.pill}>{providerName}</span>
            <span>{workspace === "storyboard" ? "Tạo cảnh thủ công không cần AI prompt" : promptConfigured ? "Viết kịch bản" : "Chưa cấu hình"}</span>
          </div>
        </div>
        {project && (
          <nav className={s.nav} aria-label="Khu vực làm việc">
            {areas.map((area) => (
              <button type="button" className={workspace === area.id ? s.navActive : ""} aria-current={workspace === area.id ? "page" : undefined}
                key={area.id} onClick={() => changeArea(area.id)}>
                <Mark name={area.icon} /> <span>{area.label}</span>
              </button>
            ))}
          </nav>
        )}
        <div className={s.content}>
          {error && <p className={s.error} role="alert">{error}</p>}
          {message && <p className={s.notice} role="status">{message}</p>}
          {scriptError && scriptError.projectId === projectId && <p className={s.error} role="alert">{scriptError.message}</p>}
          {creating && creating === projectId && workspace !== "studio" && (
            <p className={s.notice} role="status">{creatingProgress || "Đang tạo kịch bản mới…"}</p>
          )}
          {!project ? (
            <section className={s.panel}>
              <Empty icon="project" title="Chưa có dự án">Tạo dự án để bắt đầu từ ý tưởng hoặc tư liệu có sẵn.</Empty>
              <div className={s.centerActions}><Button variant="primary" onClick={() => openProjectDialog()}>Dự án mới</Button></div>
            </section>
          ) : (
            <>
              <header className={s.pageHeader}>
                <div>
                  <h1>{current.title}</h1>
                  <p>{current.detail}</p>
                </div>
                <div className={s.projectVideoOptions} role="group" aria-label="Tùy chọn dựng video của dự án">
                  <label className={s.checkLabel}>
                    <input type="checkbox" checked={project.exportSettings.subtitlesEnabled !== false} disabled={muse.busy}
                      onChange={(event) => writeExportSettings(project.id, { subtitlesEnabled: event.target.checked })} />
                    Tạo phụ đề
                  </label>
                  <label className={s.checkLabel}>
                    <input type="checkbox" checked={resolveBackgroundMusic(project.exportSettings) !== "none"} disabled={muse.busy}
                      onChange={(event) => writeExportSettings(project.id, { musicEnabled: event.target.checked })} />
                    Giữ âm thanh gốc
                  </label>
                </div>
              </header>
              {workspace === "studio" && (
                <div className={s.studioGrid} key={project.id}>
                  <StudioChat project={project} upload={upload} promptConfigured={promptConfigured} creating={creating} creatingProgress={creatingProgress}
                    onSend={send} onPromptSettings={openPromptSettings}
                    onDraft={(chatDraft) => writeProject(project.id, (target) => ({ ...target, chatDraft }))}
                    onBoxChange={(boxPackaging) => writeProject(project.id, (target) => ({ ...target, boxPackaging }))} />
                  <MediaLibrary project={project} input={upload} />
                </div>
              )}
              {workspace === "storyboard" && (
                <div className={s.workStack}>
                  <StoryboardEditor key={project.id} data={data} project={project}
                    onSettings={(sceneId, stage) => setModal({ kind: "settings", sceneId, stage })}
                    muse={muse} promptProvider={promptProvider} promptConfigured={promptConfigured}
                    openGeneration={openGenerationFor === project.id}
                    onGenerationClose={() => setOpenGenerationFor(undefined)}
                    onStudio={() => changeArea("studio")} onExport={() => changeArea("export")} />
                  <MediaLibrary key={`media-${project.id}`} project={project} input={upload} />
                </div>
              )}
              {workspace === "export" && <ExportPanel key={project.id} project={project} data={data} muse={muse}
                onStoryboard={() => changeArea("storyboard")} />}
            </>
          )}
        </div>
      </main>
      {modal?.kind === "settings" && project && (
        <AISettings key={`${project.id}:${modal.sceneId ?? ""}:${modal.stage ?? ""}`} data={data} project={project} scene={settingsScene}
          promptStatuses={promptStatuses} initialStage={modal.stage} onClose={() => setModal(undefined)} />
      )}
      {modal?.kind === "project" && (
        <Dialog title={modal.project ? "Đổi tên dự án" : "Tạo dự án mới"} onClose={() => setModal(undefined)}>
          <form className={s.stack} onSubmit={submitProject}>
            <Field label="Tên dự án">
              <input required maxLength={100} value={name} placeholder="Ví dụ: Video giới thiệu sản phẩm" onChange={(event) => setName(event.target.value)} />
            </Field>
            <div className={s.dialogActions}><Button onClick={() => setModal(undefined)}>Hủy</Button>
              <Button type="submit" variant="primary" disabled={!name.trim()}>{modal.project ? "Lưu tên" : "Tạo dự án"}</Button>
            </div>
          </form>
        </Dialog>
      )}
      {modal?.kind === "delete" && (
        <Dialog title="Xóa dự án" onClose={() => setModal(undefined)}>
          <p>Xóa “{modal.project.name}” cùng các tệp, cảnh và lịch sử của dự án này?</p>
          <div className={s.dialogActions}><Button onClick={() => setModal(undefined)}>Hủy</Button>
            <Button variant="danger" onClick={() => void removeProject(modal.project)}>Xóa dự án</Button>
          </div>
        </Dialog>
      )}
      {modal?.kind === "storyboard" && project && (
        <Dialog title="Tạo storyboard mới" onClose={() => setModal(undefined)}>
          <p>Tạo từ ý tưởng hiện tại sẽ thay storyboard, các chỉnh sửa và lịch sử tạo cảnh của dự án.</p>
          <div className={s.dialogActions}><Button onClick={() => setModal(undefined)}>Hủy</Button>
            <Button variant="primary" onClick={() => void makeScript(project.id, true)}>Tạo storyboard mới</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
