import { promptProviders } from "../../lib/ai/catalog";
import { boxPackagingFor, defaultBoxPackaging } from "./box-packaging";
import type { PromptProvider } from "../../lib/ai/catalog";
import { selectStoryboardReferences } from "./reference-selection";
import { sceneAssetsForDraft } from "./scene-reference-choices";
import { appendManualScene, nextManualSceneName } from "./manual-workflow";
import { requestedVideoSeconds } from "./storyboard-duration";
import type {
  AiStage, ConsistencyRules, ExportSettings, GenerationSettings, MediaAsset, Project,
  StoryboardDraft, StoryboardRequest, StoryboardScene, StudioData, VideoGeneration,
} from "./types";

export const MIN_SCENES = 1;
export const MAX_SCENES = 8;
export const RULE_FIELDS: readonly [keyof ConsistencyRules, string][] = [
  ["shape", "Hình dáng sản phẩm"], ["colors", "Màu sắc"], ["label", "Nhãn / bao bì"],
  ["character", "Nhân vật"], ["setting", "Bối cảnh"], ["light", "Ánh sáng"],
  ["style", "Phong cách hình ảnh"],
];

export const AI_STAGES: readonly { id: AiStage; label: string; optional: boolean }[] = [
  { id: "script", label: "Viết kịch bản", optional: false },
  { id: "prompt", label: "Chia cảnh và viết prompt", optional: false },
  { id: "video", label: "Tạo clip từng cảnh", optional: false },
  { id: "vision", label: "Phân tích media (Vision)", optional: true },
  { id: "image", label: "Tạo ảnh tham chiếu", optional: true },
  { id: "voice", label: "Tạo giọng đọc", optional: true },
  { id: "consistency", label: "Kiểm tra nhất quán (Vision)", optional: true },
];

export const emptySettings: GenerationSettings = {
  website: "", model: "", enabled: true, kind: "unverified", aspectRatio: "9:16",
  supportedDurations: [], estimatedCost: null,
};

export const demoSettings: GenerationSettings = {
  ...emptySettings, website: "Mô phỏng nội bộ", model: "Model DEMO", kind: "demo",
};

export const museVideoSettings: GenerationSettings = {
  ...emptySettings, website: "https://muse.ai/", model: "Muse Video",
};

export function promptSettings(provider: PromptProvider, model: string): GenerationSettings {
  return { ...emptySettings, website: promptProviders[provider].label, model, kind: provider };
}

export function isMuseVideoSettings(settings: GenerationSettings) {
  return settings.enabled && /^(?:https?:\/\/)?(?:www\.)?muse\.ai(?:[/?#]|$)/i.test(settings.website.trim());
}

export function defaultSettingsForStage(stage: AiStage): GenerationSettings {
  if (stage === "video") return museVideoSettings;
  return { ...emptySettings, enabled: false };
}

export function id(): string {
  return globalThis.crypto?.randomUUID?.()
    ?? Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("-");
}

export function createProject(name: string, projectId = id()): Project {
  return {
    id: projectId, name, messages: [], chatDraft: "", media: [], mainMediaId: null,
    rules: { shape: "", colors: "", label: "", character: "", setting: "", light: "", style: "" },
    boxPackaging: { ...defaultBoxPackaging },
    storyboardRun: null, scenes: [], ai: {},
    exportSettings: {
      aspectRatio: "9:16", format: "MP4", resolution: "1080", subtitlesEnabled: false, musicEnabled: false,
      music: "calm", logo: null, cta: "",
    },
    exportRun: null,
  };
}

export function initialData(): StudioData {
  const project = createProject("Dự án đầu tiên", "first-project");
  return { version: 1, projects: [project], activeProjectId: project.id, workspace: "studio", defaults: {} };
}

export function resolveSettings(data: StudioData, project: Project, stage: AiStage, scene?: StoryboardScene) {
  if (stage === "video" && scene?.settingsOverride) return scene.settingsOverride;
  return project.ai[stage] ?? data.defaults[stage] ?? defaultSettingsForStage(stage);
}

export function describeSettings(settings: GenerationSettings) {
  if (!settings.enabled) return "Đang tắt";
  if (!settings.website.trim() || !settings.model.trim()) return "Chưa cấu hình";
  return `${settings.website} · ${settings.model}`;
}

export function formatCost(cost: GenerationSettings["estimatedCost"]) {
  return cost ? `${cost.amount.toLocaleString("vi-VN")} ${cost.unit}` : "Chưa xác định";
}

export function formatSeconds(seconds: number) {
  return `${Number(seconds.toFixed(1)).toLocaleString("vi-VN")} giây`;
}

export function formatTime(seconds: number) {
  const wholeSeconds = Math.floor(seconds);
  return `${Math.floor(wholeSeconds / 60)}:${String(wholeSeconds % 60).padStart(2, "0")}`;
}

export function resolveBackgroundMusic(settings: ExportSettings): "original" | "none" {
  // Old projects may only have the legacy music preset. Never synthesize a melody:
  // an enabled checkbox means keeping the clip's own AI-generated soundtrack.
  if (settings.musicEnabled !== undefined) return settings.musicEnabled ? "original" : "none";
  return settings.music === "none" ? "none" : "original";
}

export function sceneVideoText(scene: StoryboardScene, settings: ExportSettings) {
  // Projects saved before the checkbox keep their existing text placement until a choice is made.
  if (settings.subtitlesEnabled === undefined) {
    return { subtitle: scene.edit.subtitle, overlay: scene.edit.overlay ?? scene.dialogue };
  }
  return {
    subtitle: settings.subtitlesEnabled ? scene.edit.subtitle.trim() || scene.dialogue : "",
    overlay: scene.edit.overlay ?? "",
  };
}

export function mentionsIn(text: string) {
  return [...text.matchAll(/(?:^|\s)@([\p{L}\p{N}_-]+)/gu)].map((match) => match[1].toLowerCase());
}

export function mediaAlias(name: string, existing: ReadonlySet<string>) {
  const base = name.replace(/\.[^.]+$/, "").toLowerCase().normalize("NFD")
    .replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "").slice(0, 42) || "tep";
  let alias = base;
  for (let suffix = 2; existing.has(alias); suffix += 1) alias = `${base}_${suffix}`;
  return alias;
}

export function projectIdea(project: Project) {
  const draft = project.chatDraft.trim();
  const userTexts = project.messages.filter((message) => message.role === "user").map((message) => message.text);
  const clean = (text: string) => text.replace(/(?:^|\s)\/(?:kịch_bản|chia_cảnh|tạo_video|sửa_cảnh)(?=\s|$)/gu, " ")
    .replace(/(?:^|\s)@[\p{L}\p{N}_-]+/gu, " ").trim();
  const lastBrief = userTexts.findLast((text) => clean(text));
  const lastMessage = userTexts.at(-1);
  const references = new Set(mentionsIn([lastBrief, lastMessage, draft].filter(Boolean).join("\n")));
  return { text: clean(draft) || clean(lastBrief ?? ""), references };
}

export function newScene(name: string, duration = 6): StoryboardScene {
  return {
    id: id(), name, duration, description: "", camera: "", promptVi: "", promptEn: "",
    dialogue: "", references: [], revision: 0, scriptApproved: false, settingsOverride: null,
    generations: [], source: null, review: "pending",
    edit: { start: 0, end: duration, subtitle: "", overlay: null },
  };
}

/** Append one editable scene without running any AI provider. */
export function addManualScene(project: Project): Project {
  const scene = { ...newScene(nextManualSceneName(project.scenes.length)), creationMode: "manual" as const };
  return appendManualScene(project, scene);
}

export function storyboardRequest(data: StudioData, project: Project) {
  const idea = projectIdea(project);
  // Include all uploaded media unless the user intentionally @mentions a subset.
  // The primary asset is listed first, not used as an exclusive filter.
  const assets = selectStoryboardReferences(project.media, idea.references, project.mainMediaId);
  const seconds = requestedVideoSeconds(idea.text);
  const input: StoryboardRequest = {
    projectName: project.name, brief: idea.text, seconds, rules: project.rules,
    ...(boxPackagingFor(project) ? { boxPackaging: boxPackagingFor(project)! } : {}), cta: project.exportSettings.cta,
    aspectRatio: resolveSettings(data, project, "video").aspectRatio,
    references: assets.map(({ name, alias, kind }) => ({ name: name.slice(0, 255), alias, kind })),
  };
  return { input, assets };
}

export function storyboardScenes(drafts: StoryboardDraft[], seconds: number, assets: MediaAsset[]) {
  return drafts.map(({ referenceAliases, ...draft }, index) => {
    const duration = Math.floor(seconds / drafts.length) + (index < seconds % drafts.length ? 1 : 0);
    const references = sceneAssetsForDraft(assets, referenceAliases).map((asset) => ({ mediaId: asset.id }));
    return { ...newScene(draft.name, duration), ...draft, references };
  });
}

export function updateScene(project: Project, sceneId: string, change: (scene: StoryboardScene) => StoryboardScene) {
  const index = project.scenes.findIndex((scene) => scene.id === sceneId);
  if (index < 0) return project;
  const scene = change(project.scenes[index]);
  if (scene === project.scenes[index]) return project;
  const scenes = [...project.scenes];
  scenes[index] = scene;
  return { ...project, scenes, exportRun: null };
}

export function reviseScene(scene: StoryboardScene, patch: Partial<StoryboardScene>): StoryboardScene {
  return { ...scene, ...patch, scriptApproved: false, revision: scene.revision + 1, review: "pending" };
}

export function changeDuration(scene: StoryboardScene, duration: number) {
  const start = Math.min(scene.edit.start, duration - 0.5);
  const end = scene.edit.end === scene.duration ? duration : Math.max(start + 0.5, Math.min(scene.edit.end, duration));
  return reviseScene(scene, { duration, edit: { ...scene.edit, start, end } });
}

export function moveScene(scenes: StoryboardScene[], sceneId: string, direction: -1 | 1) {
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= scenes.length) return scenes;
  const next = [...scenes];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function mediaForScene(project: Project, scene: StoryboardScene) {
  return scene.references.flatMap(({ mediaId }) => {
    const asset = project.media.find((item) => item.id === mediaId);
    return asset ? [asset] : [];
  });
}

export function buildScenePrompt(base: string, project: Project, references: MediaAsset[], language: "vi" | "en") {
  const englishLabels = ["Product shape", "Colors", "Label / packaging", "Character", "Setting", "Lighting", "Visual style"];
  const vietnamese = language === "vi";
  const rules = RULE_FIELDS.flatMap(([key, label], index) => {
    const value = project.rules[key].trim();
    return value ? [`${vietnamese ? label : englishLabels[index]}: ${value}`] : [];
  });
  const referenceLine = references.map((asset) => `${asset.name} (@${asset.alias})`).join(", ");
  return [
    base.trim(),
    rules.length ? `${vietnamese ? "Quy tắc nhất quán" : "Consistency rules"}:\n${rules.join("\n")}` : "",
    referenceLine ? `${vietnamese ? "Media tham chiếu" : "Reference media"}: ${referenceLine}` : "",
  ].filter(Boolean).join("\n\n");
}

export function deleteMedia(project: Project, asset: MediaAsset): Project {
  return {
    ...project,
    media: project.media.filter(({ id }) => id !== asset.id),
    exportRun: null,
    mainMediaId: project.mainMediaId === asset.id ? null : project.mainMediaId,
    scenes: project.scenes.map((scene) => {
      const referenced = scene.references.some(({ mediaId }) => mediaId === asset.id);
      const isSource = scene.source?.kind === "media" && scene.source.id === asset.id;
      if (!referenced && !isSource) return scene;
      const source = isSource ? null : scene.source;
      const changes = { references: scene.references.filter(({ mediaId }) => mediaId !== asset.id), source };
      return referenced ? reviseScene(scene, changes) : { ...scene, ...changes, review: "pending" };
    }),
  };
}

export function activeGeneration(scene: StoryboardScene) {
  return scene.generations.findLast((job) => job.status === "queued" || job.status === "generating");
}

export function hasActiveGeneration(data: StudioData | null) {
  return Boolean(data?.projects.some((project) => project.scenes.some(activeGeneration)));
}

export function startGenerations(project: Project, jobs: ReadonlyMap<string, VideoGeneration>) {
  return {
    ...project,
    scenes: project.scenes.map((scene) => {
      const job = jobs.get(scene.id);
      return job ? { ...scene, generations: [...scene.generations, job] } : scene;
    }),
  };
}

export function advanceGenerations(data: StudioData, now: number): StudioData {
  let changed = false;
  const projects = data.projects.map((project) => {
    let projectChanged = false;
    const scenes = project.scenes.map((scene): StoryboardScene => {
      const job = activeGeneration(scene);
      if (!job || now < job.startsAt) return scene;
      const status: VideoGeneration["status"] = now >= job.endsAt ? (job.demoFailure ? "failed" : "done") : "generating";
      if (job.status === status) return scene;
      changed = true;
      projectChanged = true;
      const generations = scene.generations.map((version) => version.id === job.id ? { ...version, status } : version);
      if (status !== "done" || job.revision !== scene.revision) return { ...scene, generations };
      return { ...scene, generations, source: { kind: "generation", id: job.id }, review: "pending" };
    });
    if (!projectChanged) return project;
    const timelineChanged = scenes.some((scene, index) => scene.source !== project.scenes[index].source);
    return { ...project, scenes, exportRun: timelineChanged ? null : project.exportRun };
  });
  return changed ? { ...data, projects } : data;
}

export function sceneStatus(scene: StoryboardScene) {
  const active = activeGeneration(scene);
  if (active) return active.status === "queued" ? "Đang chờ" : "Đang tạo";
  if (scene.review === "approved") return "Đã duyệt";
  if (scene.review === "needsRevision") return "Cần sửa";
  const latest = scene.generations.at(-1);
  if (latest?.status === "failed") return "Lỗi DEMO";
  if (scene.source) return "Chờ duyệt";
  return "Chưa tạo";
}

export function approvedScenes(project: Project) {
  return project.scenes.filter((scene) => scene.review === "approved" && scene.source);
}
