import { useEffect, useRef, useState } from "react";
import type { Ref } from "react";
import { isPromptProvider, promptProviders } from "../../lib/ai/catalog";
import type { PromptProvider } from "../../lib/ai/catalog";
import type { AiStage, Project, StudioData, StoryboardScene } from "./types";
import { activeGeneration, describeSettings, formatCost, formatSeconds, isMuseVideoSettings, MIN_SCENES, moveScene, addManualScene, resolveSettings, reviseScene, updateScene } from "./model";
import { requestScenePrompt, requestVietnameseTranslation } from "./prompt-client";
import { createBoxRetryPlan, createMusePlan, getMuseChromeProfiles } from "./muse-client";
import { scenePromptRequest } from "./muse-prompt";
import MuseJobStatus from "./MuseJobStatus";
import type { MuseJobControl } from "./useMuseJob";
import { getStudioData, writeProject, writeStudio } from "./store";
import SceneCard from "./SceneCard";
import GenerationDialog, { generationReady } from "./GenerationDialog";
import { Button, Dialog, Empty, Field, Mark } from "./ui";
import s from "./studio.module.css";

type MuseBrowserOptions = Awaited<ReturnType<typeof getMuseChromeProfiles>>;

function MuseChromeProfileField({ selected, disabled, controlRef, options, error }:
  { selected?: string | null; disabled: boolean; controlRef: Ref<HTMLSelectElement>; options?: MuseBrowserOptions; error: string }) {
  if (error) return <p className={s.museBoardNote} role="status">{error}</p>;
  if (options?.chromiumOnly !== false) return (
    <p className={s.museBoardNote}>Muse.ai dùng cửa sổ Chromium riêng của Studio. Khi Muse yêu cầu, hãy đăng nhập ngay trong cửa sổ đó.</p>
  );
  const profiles = options?.profiles;
  const missing = selected && !profiles?.some(({ id }) => id === selected);
  return (
    <div className={s.museBoardNote}>
      <Field label="Hồ sơ Chrome dùng cho Muse">
        <select ref={controlRef} value={selected ?? ""} disabled={disabled} onChange={(event) => {
          const museChromeProfile = event.target.value || null;
          writeStudio((state) => ({ ...state, museChromeProfile }));
        }}>
          <option value="">Cửa sổ riêng của Studio</option>
          {missing && <option value={selected} disabled>{selected}</option>}
          {profiles?.map(({ id, name }) => <option key={id} value={id}>{name === id ? name : name + " (" + id + ")"}</option>)}
        </select>
      </Field>
      {profiles?.length === 0 && <p>Studio chưa tìm thấy hồ sơ Google Chrome trên Windows.</p>}
      {missing && profiles && <p role="status">Hồ sơ đã lưu không còn trong danh sách. Chọn lại hồ sơ trước khi tạo video.</p>}
      {selected && !missing && <p>Trong Chrome đang mở, bật <strong>Remote debugging</strong> tại <code>chrome://inspect/#remote-debugging</code> và bấm <strong>Allow</strong> khi Chrome hỏi.</p>}
    </div>
  );
}

export default function StoryboardEditor({ project, data, onSettings, onStudio, onExport, openGeneration, onGenerationClose, muse, promptProvider, promptConfigured }:
  { project: Project; data: StudioData; onSettings: (sceneId?: string, stage?: AiStage) => void;
    onStudio: () => void; onExport: () => void; openGeneration: boolean; onGenerationClose: () => void;
    muse: MuseJobControl; promptProvider: PromptProvider; promptConfigured: boolean }) {
  const [generate, setGenerate] = useState<{ sceneId?: string }>();
  const [deleting, setDeleting] = useState<StoryboardScene>();
  const [confirmMuse, setConfirmMuse] = useState<{ sceneId?: string }>();
  const [confirmBoxRetry, setConfirmBoxRetry] = useState<number>();
  const [rewritingSceneId, setRewritingSceneId] = useState<string>();
  const [rewriteStatus, setRewriteStatus] = useState<{ sceneId: string; text: string; error?: boolean }>();
  const [translationStatus, setTranslationStatus] = useState<Record<string, { text: string; error?: boolean }>>({});
  const [translatingSceneIds, setTranslatingSceneIds] = useState<string[]>([]);
  const translationRequests = useRef(new Map<string, AbortController>());
  const [browserOptions, setBrowserOptions] = useState<MuseBrowserOptions>();
  const [browserOptionsError, setBrowserOptionsError] = useState("");
  const rewriteRequest = useRef<AbortController>(null);
  const profilePicker = useRef<HTMLSelectElement>(null);
  const providerName = promptProviders[promptProvider].label;
  const total = project.scenes.reduce((seconds, scene) => seconds + scene.duration, 0);
  const approved = project.scenes.filter((scene) => scene.scriptApproved).length;
  const ready = project.scenes.some((scene) => scene.scriptApproved && !scene.source && !activeGeneration(scene));
  const video = resolveSettings(data, project, "video");
  const busy = muse.busy || Boolean(rewritingSceneId) || translatingSceneIds.length > 0 || project.scenes.some(activeGeneration);
  const canUseMuse = isMuseVideoSettings(video) || project.scenes.some((scene) => isMuseVideoSettings(resolveSettings(data, project, "video", scene)));
  const showBrowserOptions = canUseMuse && project.scenes.length > 0;
  const museDialog = canUseMuse && (confirmMuse || openGeneration);
  const chromiumOnly = browserOptions?.chromiumOnly !== false;
  const automatic = museDialog
    ? createMusePlan(project, chromiumOnly ? { ...data, museChromeProfile: null } : data, { sceneId: confirmMuse?.sceneId })
    : undefined;
  const scenesToGenerate = automatic?.plan?.scenes.filter((scene) => !scene.sourceFile) ?? [];
  const single = Boolean(confirmMuse?.sceneId);
  const boxRetry = confirmBoxRetry !== undefined && muse.job
    ? createBoxRetryPlan(project, chromiumOnly ? { ...data, museChromeProfile: null } : data, muse.job, confirmBoxRetry)
    : undefined;
  const boxRetryScene = confirmBoxRetry === undefined ? undefined
    : project.scenes.find((scene) => scene.id === muse.job?.clips.find((clip) => clip.index === confirmBoxRetry)?.sceneId);

  useEffect(() => () => {
    rewriteRequest.current?.abort();
    for (const controller of translationRequests.current.values()) controller.abort();
  }, []);

  useEffect(() => {
    if (!showBrowserOptions) return;
    const request = new AbortController();
    void getMuseChromeProfiles(request.signal).then((options) => {
      if (!request.signal.aborted) {
        setBrowserOptions(options);
        setBrowserOptionsError("");
      }
    }, () => {
      if (!request.signal.aborted) setBrowserOptionsError("Chưa tải được danh sách. Tải lại trang Studio để thử lại.");
    });
    return () => request.abort();
  }, [showBrowserOptions]);

  async function rewritePrompt(scene: StoryboardScene) {
    if (busy || rewriteRequest.current) return;
    const controller = new AbortController();
    rewriteRequest.current = controller;
    setRewritingSceneId(scene.id);
    setRewriteStatus(undefined);
    const input = scenePromptRequest(project, scene, resolveSettings(data, project, "video", scene));
    try {
      const { promptEn, promptVi } = await requestScenePrompt(promptProvider, input, controller.signal);
      if (controller.signal.aborted) return;
      const data = getStudioData();
      const result = writeProject(project.id, (current) => {
        const target = current.scenes.find(({ id }) => id === scene.id);
        if (!data || !target || target.revision !== scene.revision || activeGeneration(target) ||
          current.museJobId !== project.museJobId) return current;
        const settings = resolveSettings(data, current, "video", target);
        if (JSON.stringify(scenePromptRequest(current, target, settings)) !== JSON.stringify(input)) return current;
        return updateScene(current, target.id, (item) => reviseScene(item, { promptEn, promptVi }));
      });
      setRewriteStatus(result === "unchanged"
        ? { sceneId: scene.id, text: "Cảnh đã thay đổi trong lúc viết prompt. Hãy thử lại.", error: true }
        : { sceneId: scene.id, text: "Đã cập nhật cả prompt tiếng Anh và bản dịch tiếng Việt." });
    } catch (error) {
      if (!controller.signal.aborted) setRewriteStatus({
        sceneId: scene.id,
        text: error instanceof Error ? error.message : `${providerName} chưa viết được prompt. Hãy thử lại.`,
        error: true,
      });
    } finally {
      rewriteRequest.current = null;
      if (!controller.signal.aborted) setRewritingSceneId(undefined);
    }
  }

  async function syncVietnamese(sceneId: string, promptEn: string) {
    if (!promptEn.trim() || rewriteRequest.current || muse.busy) return;
    translationRequests.current.get(sceneId)?.abort();
    const controller = new AbortController();
    translationRequests.current.set(sceneId, controller);
    setTranslatingSceneIds((ids) => [...new Set([...ids, sceneId])]);
    setTranslationStatus((current) => ({ ...current, [sceneId]: { text: "Đang dịch sát prompt tiếng Anh…" } }));
    try {
      const promptVi = await requestVietnameseTranslation(promptProvider, promptEn, controller.signal);
      if (controller.signal.aborted) return;
      const result = writeProject(project.id, (current) => {
        const scene = current.scenes.find((item) => item.id === sceneId);
        if (!scene || scene.promptEn !== promptEn || scene.promptVi === promptVi || activeGeneration(scene)) return current;
        return updateScene(current, sceneId, (item) => reviseScene(item, { promptVi }));
      });
      const latest = getStudioData()?.projects.find((item) => item.id === project.id)?.scenes.find((item) => item.id === sceneId);
      const synchronized = latest?.promptEn === promptEn && latest.promptVi === promptVi;
      setTranslationStatus((current) => ({ ...current, [sceneId]: synchronized
        ? { text: result === "unchanged" ? "Bản dịch đã khớp prompt tiếng Anh." : "Đã đồng bộ bản dịch tiếng Việt từ prompt tiếng Anh." }
        : { text: "Prompt đã thay đổi khi đang dịch; hãy dịch lại.", error: true } }));
    } catch (error) {
      if (!controller.signal.aborted) setTranslationStatus((current) => ({ ...current, [sceneId]: {
        text: error instanceof Error ? error.message : "Không thể dịch prompt. Hãy thử lại.", error: true,
      } }));
    } finally {
      if (translationRequests.current.get(sceneId) === controller) {
        translationRequests.current.delete(sceneId);
        setTranslatingSceneIds((ids) => ids.filter((id) => id !== sceneId));
      }
    }
  }

  function getSceneCost(sceneId: string) {
    const scene = project.scenes.find((item) => item.id === sceneId);
    return resolveSettings(data, project, "video", scene).estimatedCost;
  }

  function planForStart(sceneId?: string) {
    const current = getStudioData() ?? data;
    const picker = profilePicker.current;
    const museChromeProfile = chromiumOnly ? null : picker ? picker.value || null : current.museChromeProfile;
    return createMusePlan(project, { ...current, museChromeProfile }, { sceneId });
  }

  function startMuse(sceneId?: string) {
    if (busy || rewriteRequest.current) return;
    const { plan } = planForStart(sceneId);
    const needsCostConfirmation = plan?.chromeProfile && plan.scenes.some((scene) => !scene.sourceFile && (getSceneCost(scene.id)?.amount ?? 0) > 0);
    if (!plan || needsCostConfirmation) setConfirmMuse({ sceneId });
    else void muse.start(plan);
  }

  function closeMuseDialog() {
    setConfirmMuse(undefined);
    onGenerationClose();
  }
  const run = project.storyboardRun;
  const originalProvider = run?.promptSettings?.kind;

  function changeOrder(sceneId: string, direction: -1 | 1) {
    writeProject(project.id, (current) => ({ ...current, scenes: moveScene(current.scenes, sceneId, direction), exportRun: null }));
  }

  function insertManualScene() {
    if (busy) return;
    writeProject(project.id, (current) => addManualScene(current));
  }

  function removeScene() {
    const sceneId = deleting?.id;
    writeProject(project.id, (current) => {
      if ((current.scenes.length <= MIN_SCENES && !deleting?.creationMode) ||
        current.scenes.some((scene) => scene.id === sceneId && activeGeneration(scene))) return current;
      return { ...current, scenes: current.scenes.filter(({ id }) => id !== sceneId), exportRun: null };
    });
    setDeleting(undefined);
  }

  return (
    <div className={s.workStack}>
      {!project.scenes.length ? (
        <section className={s.panel}>
          <Empty icon="scenes" title="Bắt đầu tạo cảnh thủ công">Thêm cảnh, nhập prompt tiếng Anh và tạo clip bằng Muse.ai ngay tại đây. Không cần tạo kịch bản hay kết nối Gemini/OpenAI.</Empty>
          <div className={s.centerActions}>
            <div className={s.actions}>
              <Button variant="primary" disabled={busy} onClick={insertManualScene}><Mark name="plus" /> Tạo cảnh thủ công</Button>
              <Button variant="ghost" onClick={onStudio}>Hoặc tạo kịch bản với AI</Button>
            </div>
          </div>
        </section>
      ) : (
        <>
          <section className={s.panel} aria-label="Tổng quan storyboard">
            <div className={s.boardOverview}>
              <div>
                <strong>{isPromptProvider(originalProvider)
                  ? `Kịch bản tạo bằng ${promptProviders[originalProvider].label}${project.scenes.some((scene) => scene.creationMode === "manual") ? " + cảnh thủ công" : ""}`
                  : "Storyboard tự tạo"}</strong>
                <p className={s.muted}>{project.scenes.length} cảnh · {formatSeconds(total)}{!canUseMuse && ` · Đã duyệt kịch bản ${approved}/${project.scenes.length}`}</p>
              </div>
              <div className={s.actions}>
                {project.scenes.some((scene) => !scene.scriptApproved && generationReady(scene)) && (
                  <Button disabled={busy} onClick={() => writeProject(project.id, (current) => ({
                    ...current, scenes: current.scenes.map((scene) => generationReady(scene) ? { ...scene, scriptApproved: true } : scene),
                  }))}><Mark name="check" /> {canUseMuse ? "Duyệt cho mô phỏng" : "Duyệt các kịch bản đủ nội dung"}</Button>
                )}
                {canUseMuse && <Button variant="primary" disabled={busy} onClick={() => startMuse()}>
                  Tạo video <Mark name="arrow" />
                </Button>}
                <Button variant={canUseMuse ? "ghost" : "primary"} disabled={!ready || busy} onClick={() => setGenerate({})}>
                  {canUseMuse ? "Mô phỏng tạo video" : "Bắt đầu tạo video"} {!canUseMuse && <Mark name="arrow" />}
                </Button>
              </div>
            </div>
            {showBrowserOptions && <MuseChromeProfileField selected={data.museChromeProfile} disabled={busy} controlRef={profilePicker}
              options={browserOptions} error={browserOptionsError} />}
            <div className={s.boardMeta}>
              {run && <>
                <Button variant="ghost" onClick={() => onSettings(undefined, "script")}>Kịch bản · {describeSettings(run.scriptSettings)}</Button>
                <Button variant="ghost" onClick={() => onSettings(undefined, "prompt")}>Prompt · {describeSettings(run.promptSettings)}</Button>
              </>}
              <Button variant="ghost" onClick={() => onSettings(undefined, "video")}><Mark name="settings" /> AI tạo clip · {describeSettings(video)}{video.website && video.kind === "unverified" ? " · Chưa xác minh" : ""}</Button>
            </div>
            {run?.idea && (
              <details className={s.brief}>
                <summary>Ý tưởng gốc</summary>
                <p>{run.idea}</p>
              </details>
            )}
          </section>
          <MuseJobStatus control={muse} preview onRetryScene={(index) => {
            if (!busy) setConfirmBoxRetry(index);
          }} />
          {project.scenes.map((scene, index) => {
            const settings = resolveSettings(data, project, "video", scene);
            return <SceneCard key={scene.id} project={project} scene={scene} index={index}
              settings={settings} minScenes={project.scenes.length <= MIN_SCENES && !scene.creationMode}
              automationBusy={muse.busy || Boolean(rewritingSceneId) || translatingSceneIds.length > 0}
              onRewritePrompt={promptConfigured && isMuseVideoSettings(settings) ? () => void rewritePrompt(scene) : undefined}
              promptProviderName={providerName}
              rewritingPrompt={rewritingSceneId === scene.id}
              translatingPrompt={translatingSceneIds.includes(scene.id)}
              translationStatus={translationStatus[scene.id]}
              onTranslatePrompt={promptConfigured ? (promptEn) => void syncVietnamese(scene.id, promptEn) : undefined}
              rewriteStatus={rewriteStatus?.sceneId === scene.id ? rewriteStatus : undefined}
              onMove={(direction) => changeOrder(scene.id, direction)} onDelete={() => setDeleting(scene)}
              onSettings={() => onSettings(scene.id, "video")} onGenerate={() => setGenerate({ sceneId: scene.id })}
              onMuse={() => startMuse(scene.id)} />;
          })}
          <div className={s.splitActions}>
            <Button disabled={busy} onClick={insertManualScene}>
              <Mark name="plus" /> Thêm cảnh thủ công
            </Button>
            <span className={s.muted}>{project.scenes.length} cảnh · Có thể nhập prompt và tạo video không qua Gemini</span>
            <Button variant="primary" onClick={onExport}>Chỉnh sửa & Xuất <Mark name="arrow" /></Button>
          </div>
        </>
      )}
      {(generate || (openGeneration && !canUseMuse)) && <GenerationDialog project={project} data={data} sceneId={generate?.sceneId}
        onClose={() => { setGenerate(undefined); onGenerationClose(); }} />}
      {museDialog && automatic && (
        <Dialog title={single ? "Tạo cảnh với Muse.ai" : "Tạo video với Muse.ai"} onClose={closeMuseDialog}>
          <div className={s.stack}>
            {automatic.plan ? (
              <>
                <p>{single ? automatic.plan.mode === "video"
                  ? "Sau khi tải clip của cảnh này, Studio sẽ tự ghép MP4 theo thứ tự storyboard."
                  : "Studio gửi prompt tiếng Anh sang Muse.ai và tải clip về đúng cảnh."
                  : scenesToGenerate.length + " cảnh sẽ gửi prompt tiếng Anh và tệp tham chiếu sang Muse.ai. Studio tự tải clip về và ghép MP4 theo storyboard."}</p>
                <p className={s.muted}>{automatic.plan.chromeProfile
                  ? "Studio sẽ kết nối hồ sơ Chrome đã chọn. Chọn Cho phép nếu Chrome hỏi."
                  : "Studio sẽ mở Chromium riêng để vào Muse.ai."} Đăng nhập nếu Muse yêu cầu. Muse có thể tính lượt dùng theo tài khoản.</p>
                {scenesToGenerate.some((scene) => getSceneCost(scene.id)) && (
                  <ul className={s.confirmList}>
                    {scenesToGenerate.map((scene) => (
                      <li key={scene.id}>{scene.name} · Chi phí dự kiến {formatCost(getSceneCost(scene.id))}</li>
                    ))}
                  </ul>
                )}
                {automatic.plan.mode === "video" && <p className={s.muted}>{project.scenes.length} cảnh · {project.exportSettings.resolution === "1080" ? "1080 × 1920" : "720 × 1280"}</p>}
              </>
            ) : <p className={s.error} role="alert">{automatic.error}</p>}
            <div className={s.dialogActions}>
              <Button onClick={closeMuseDialog}>Hủy</Button>
              <Button variant="primary" disabled={!automatic.plan || busy} onClick={() => {
                const { plan } = planForStart(confirmMuse?.sceneId);
                if (!plan) return;
                void muse.start(plan);
                closeMuseDialog();
              }}>Bắt đầu tự động</Button>
            </div>
          </div>
        </Dialog>
      )}
      {confirmBoxRetry !== undefined && (
        <Dialog title={`Tạo lại riêng cảnh ${confirmBoxRetry + 1}`} onClose={() => setConfirmBoxRetry(undefined)}>
          <div className={s.stack}>
            <p>Studio sẽ gửi <strong>duy nhất cảnh {confirmBoxRetry + 1}</strong> sang Muse, dùng prompt gốc
              và thêm chỉ dẫn sửa tỷ lệ. Không tạo lại những cảnh khác hoặc thay đổi lời thoại, âm thanh.</p>
            <p className={s.muted}>Clip cũ vẫn được giữ trong thư viện dự án để bạn so sánh. Muse có thể trừ lượt sử dụng.
              Sau khi tạo lại, cần ghép/xuất lại video hoàn chỉnh để dùng clip mới.</p>
            {!muse.job?.boxScenePrompts?.some((item) => item.index === confirmBoxRetry) && (
              <p className={s.muted}>Lượt tạo cũ chưa lưu bản sao prompt Muse; Studio sẽ dùng prompt hiện tại
                trong storyboard và thêm chỉ dẫn sửa tỷ lệ.</p>
            )}
            {boxRetryScene && <p>Chi phí ước tính: {formatCost(getSceneCost(boxRetryScene.id))}.</p>}
            {boxRetry?.error && <p className={s.error} role="alert">{boxRetry.error}</p>}
            <div className={s.dialogActions}>
              <Button onClick={() => setConfirmBoxRetry(undefined)}>Hủy</Button>
              <Button variant="primary" disabled={!boxRetry?.plan || busy} onClick={() => {
                const current = muse.job;
                const latest = getStudioData() ?? data;
                if (!current) return;
                const refreshed = createBoxRetryPlan(project,
                  chromiumOnly ? { ...latest, museChromeProfile: null } : latest, current, confirmBoxRetry);
                if (!refreshed.plan) return;
                void muse.start(refreshed.plan);
                setConfirmBoxRetry(undefined);
              }}>Xác nhận tạo lại 1 cảnh</Button>
            </div>
          </div>
        </Dialog>
      )}
      {deleting && (
        <Dialog title="Xóa cảnh" onClose={() => setDeleting(undefined)}>
          <p>Xóa “{deleting.name || "Cảnh chưa đặt tên"}” cùng lịch sử tạo của cảnh này?</p>
          <div className={s.dialogActions}>
            <Button onClick={() => setDeleting(undefined)}>Hủy</Button>
            <Button variant="danger" onClick={removeScene}>Xóa cảnh</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
