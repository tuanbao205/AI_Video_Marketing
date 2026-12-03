export interface MuseScenePlan {
  id: string;
  name: string;
  revision: number;
  previousSource: string | null;
  prompt: string;
  referenceFiles: string[];
  sourceFile: string | null;
  start: number;
  end: number;
  subtitle: string;
  overlay: string;
}

export interface MuseChromeProfile {
  id: string;
  name: string;
}

export interface BoxPackagingPlan {
  lengthCm: number;
  widthCm: number;
  thicknessCm: number;
}

export type BoxGeometryIssue = "too_square" | "too_narrow" | "too_thick" | "wrong_structure" | "other" | "none";

export interface BoxGeometryReview {
  index: number;
  status: "ok" | "warning" | "unverified";
  message: string;
  issue?: BoxGeometryIssue;
  /** Zero-based positions in the four sampled frames (15%, 38%, 62%, 85%). */
  evidenceFrameIndices?: number[];
}

export interface BoxScenePromptSnapshot {
  index: number;
  sceneId: string;
  revision: number;
  /** The exact Muse prompt sent before optional continuity instructions. */
  prompt: string;
}

export interface MusePlan {
  projectId: string;
  scenes: MuseScenePlan[];
  boxPackaging?: BoxPackagingPlan;
  chromeProfile?: string | null;
  resolution: "1080" | "720";
  logoFile: string | null;
  music: "none" | "original";
  cta: string;
  mode: "video" | "scene";
  operation?: "generate" | "assemble";
}

export interface MuseClip {
  index: number;
  sceneId: string;
  revision: number;
  previousSource: string | null;
  size: number;
}

export interface MuseJob {
  id: string;
  phase: "preparing" | "opening" | "login" | "sending" | "generating" | "waiting_input" | "downloading"
    | "assembling" | "done" | "error" | "cancelled";
  scene: number;
  count: number;
  video: boolean;
  message: string;
  clips: MuseClip[];
  boxReviews?: BoxGeometryReview[];
  boxScenePrompts?: BoxScenePromptSnapshot[];
  /** Whether the job can be resumed without re-uploading the original sources. */
  resumable?: boolean;
}

export const terminalPhase = (phase: MuseJob["phase"]) => phase === "done" || phase === "error" || phase === "cancelled";

