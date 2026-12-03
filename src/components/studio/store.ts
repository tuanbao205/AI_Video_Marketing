import { useEffect, useSyncExternalStore } from "react";
import { isPromptProvider } from "../../lib/ai/catalog";
import { advanceGenerations, hasActiveGeneration, initialData } from "./model";
import type { ExportSettings, Project, StudioData } from "./types";

const storageKey = "ai-video-marketing-studio:v1";
type Snapshot = { data: StudioData | null; error: string };
const pending: Snapshot = { data: null, error: "" };
let snapshot: Snapshot | undefined;
const subscribers = new Set<() => void>();

// Match saved text from the retired storyboard generator so edited prompts are preserved.
const legacyVietnamesePrompts = [
  "Mở bằng một chi tiết nổi bật của chủ thể. Tiến máy chậm, bố cục gọn, vào thẳng điểm nhấn.",
  "Thể hiện rõ chủ thể trong bối cảnh sử dụng hoặc trải nghiệm. Giữ màu sắc và bố cục nhất quán.",
  "Tập trung vào một chi tiết có thể quan sát. Giữ ánh sáng đồng nhất và chừa khoảng trống cho chữ.",
  "Giữ chủ thể rõ ràng ở khung kết. Chừa vùng an toàn cho CTA, không sinh chữ trong cảnh.",
];
const legacyEnglishPrompts = [
  "Open on a distinctive detail of the subject. Use a slow push-in with a clean composition.",
  "Show the subject clearly in context. Keep its colors and visual identity consistent.",
  "Focus on one observable feature. Maintain consistent lighting and leave space for on-screen text.",
  "End on a clear frame of the subject. Leave safe space for the CTA and avoid generated lettering.",
];

function clearSavedDemoPrompts(project: Project): Project {
  const run = project.storyboardRun;
  if (!run || isPromptProvider(run.promptSettings?.kind)) return project;
  const viSuffix = "\nÝ tưởng gốc: " + run.idea;
  const enSuffix = "\nFollow the project brief for subject details and the intended audience.";
  const scenes = project.scenes.map((scene) => {
    const viIsSample = legacyVietnamesePrompts.some((sample) => scene.promptVi === sample || scene.promptVi === sample + viSuffix);
    const enIsSample = legacyEnglishPrompts.some((sample) => scene.promptEn === sample || scene.promptEn === sample + enSuffix);
    if (!viIsSample && !enIsSample) return scene;
    return {
      ...scene,
      promptVi: viIsSample ? "" : scene.promptVi,
      promptEn: enIsSample ? "" : scene.promptEn,
      scriptApproved: enIsSample ? false : scene.scriptApproved,
    };
  });
  return scenes.some((scene, index) => scene !== project.scenes[index]) ? { ...project, scenes } : project;
}

function decode(raw: string): StudioData {
  const parsed: StudioData = JSON.parse(raw);
  if (parsed?.version !== 1 || !Array.isArray(parsed.projects) || !parsed.defaults) {
    throw new Error("Unsupported project data");
  }
  return { ...parsed, projects: parsed.projects.map(clearSavedDemoPrompts) };
}

function getSnapshot() {
  if (!snapshot) {
    try {
      const raw = localStorage.getItem(storageKey);
      snapshot = { data: raw ? decode(raw) : initialData(), error: "" };
    } catch {
      snapshot = { data: initialData(), error: "Không đọc được dự án đã lưu trong trình duyệt." };
    }
  }
  return snapshot;
}

export function getStudioData() {
  return getSnapshot().data;
}

function emit() {
  subscribers.forEach((callback) => callback());
}

function onStorage(event: StorageEvent) {
  if (event.key !== storageKey || !event.newValue) return;
  try {
    snapshot = { data: decode(event.newValue), error: "" };
    emit();
  } catch {
    snapshot = { ...getSnapshot(), error: "Dữ liệu từ tab khác không đọc được." };
    emit();
  }
}

function subscribe(callback: () => void) {
  if (!subscribers.size) window.addEventListener("storage", onStorage);
  subscribers.add(callback);
  return () => {
    subscribers.delete(callback);
    if (!subscribers.size) window.removeEventListener("storage", onStorage);
  };
}

export function writeStudio(change: (data: StudioData) => StudioData) {
  const current = getSnapshot().data;
  if (!current) return "unchanged";
  const updated = change(current);
  if (updated === current) return "unchanged";
  let result: "saved" | "memory" = "saved";
  try {
    localStorage.setItem(storageKey, JSON.stringify(updated));
    snapshot = { data: updated, error: "" };
  } catch {
    result = "memory";
    snapshot = { data: updated, error: "Không lưu được thay đổi. Các thay đổi mới có thể mất khi tải lại trang." };
  }
  emit();
  return result;
}

export function writeProject(projectId: string, change: (project: Project) => Project) {
  return writeStudio((data) => {
    const project = data.projects.find(({ id }) => id === projectId);
    if (!project) return data;
    const updated = change(project);
    if (updated === project) return data;
    return { ...data, projects: data.projects.map((item) => item.id === projectId ? updated : item) };
  });
}

export function writeExportSettings(projectId: string, settings: Partial<ExportSettings>) {
  return writeProject(projectId, (project) => ({
    ...project, exportRun: null, exportSettings: { ...project.exportSettings, ...settings },
  }));
}

export function useStudioData() {
  const state = useSyncExternalStore(subscribe, getSnapshot, () => pending);
  const processing = hasActiveGeneration(state.data);
  useEffect(() => {
    if (!processing) return;
    function advance() {
      writeStudio((data) => advanceGenerations(data, Date.now()));
    }
    advance();
    const timer = window.setInterval(advance, 220);
    return () => window.clearInterval(timer);
  }, [processing]);
  return state;
}
