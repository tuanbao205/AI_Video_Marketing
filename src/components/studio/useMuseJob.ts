import { useEffect, useRef, useState } from "react";
import { terminalPhase } from "../../lib/muse/types";
import type { MuseJob, MusePlan } from "../../lib/muse/types";
import { cancelMuseJob, clipAssetId, fetchMuseJob, importMuseClip, resumeMuseJob, submitMuseJob } from "./muse-client";
import { id } from "./model";
import { writeProject } from "./store";
import type { Project } from "./types";

type LocalJob = { id: string; job?: MuseJob; error?: string };

export function useMuseJob(project: Project | undefined) {
  const [state, setState] = useState<LocalJob>();
  const [starting, setStarting] = useState<string>();
  const [failedStart, setFailedStart] = useState<string>();
  const [launchError, setLaunchError] = useState<{ projectId: string; message: string }>();
  const submitting = useRef(false);
  const projectId = project?.id;
  const jobId = project?.museJobId;
  const current = state?.id === jobId ? state : undefined;
  const busy = Boolean(jobId && (starting === jobId
    || (failedStart !== jobId && !current?.error && (!current?.job || !terminalPhase(current.job.phase)))));

  useEffect(() => {
    if (!projectId || !jobId || starting === jobId || failedStart === jobId) return;
    const request = new AbortController();
    const imported = new Set<string>();
    let timer: number | undefined;
    let failures = 0;
    let importFailures = 0;
    const pendingId = jobId;
    const owner = projectId;

    async function poll() {
      try {
        const job = await fetchMuseJob(pendingId, request.signal);
        if (request.signal.aborted) return;
        failures = 0;
        let importError: string | undefined;
        for (const clip of job.clips) {
          if (request.signal.aborted) return;
          const fileId = clipAssetId(job.id, clip);
          if (imported.has(fileId)) continue;
          try {
            await importMuseClip(owner, job.id, clip, request.signal);
            imported.add(fileId);
          } catch {
            if (request.signal.aborted) return;
            importError = "Không lưu được clip cảnh " + (clip.index + 1) + " vào trình duyệt.";
          }
        }
        if (request.signal.aborted) return;
        if (job.phase === "done" && job.video) {
          writeProject(owner, (project) => project.museJobId === job.id && project.museVideoId !== job.id
            ? { ...project, museVideoId: job.id } : project);
        }
        importFailures = importError ? importFailures + 1 : 0;
        setState({ id: pendingId, job, error: terminalPhase(job.phase) && importFailures >= 3 ? importError : undefined });
        if (!terminalPhase(job.phase) || (importError && importFailures < 3)) timer = window.setTimeout(poll, 850);
      } catch (error) {
        if (request.signal.aborted) return;
        const message = error instanceof Error ? error.message : "Không lấy được tiến trình tạo video.";
        if (++failures < 3) {
          timer = window.setTimeout(poll, 1200);
          return;
        }
        setState((previous) => ({ ...(previous?.id === pendingId ? previous : { id: pendingId }), error: message }));
      }
    }
    void poll();
    return () => { request.abort(); window.clearTimeout(timer); };
  }, [projectId, jobId, starting, failedStart]);

  async function start(plan: MusePlan) {
    if (!project || submitting.current || busy) return;
    submitting.current = true;
    const jobId = id();
    const previousId = project.museJobId;
    setStarting(jobId);
    setFailedStart(undefined);
    setLaunchError(undefined);
    const startingJob: MuseJob = { id: jobId, phase: "preparing", scene: 0, count: plan.scenes.length,
      message: "Đang chuẩn bị tệp và storyboard.", clips: [], video: plan.mode === "video" };
    setState({ id: jobId, job: startingJob });
    writeProject(project.id, (latest) => ({ ...latest, museJobId: jobId }));
    try {
      const job = await submitMuseJob(jobId, plan, project);
      setState({ id: jobId, job });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không thể bắt đầu tạo video.";
      const found = await fetchMuseJob(jobId).catch(() => null);
      if (found) setState({ id: jobId, job: found });
      else {
        if (previousId) {
          writeProject(project.id, (latest) => latest.museJobId === jobId ? { ...latest, museJobId: previousId } : latest);
          setLaunchError({ projectId: project.id, message });
        } else {
          setFailedStart(jobId);
          setState({ id: jobId, job: { ...startingJob, phase: "error", message } });
        }
      }
    } finally {
      setStarting(undefined);
      submitting.current = false;
    }
  }

  async function resume() {
    if (!projectId || !jobId || submitting.current || busy || current?.job?.phase !== "error"
      || !current.job.resumable) return;
    submitting.current = true;
    setStarting(jobId);
    setLaunchError(undefined);
    try {
      const job = await resumeMuseJob(jobId);
      setState({ id: jobId, job });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không thể tiếp tục lượt tạo.";
      setState((previous) => ({ ...(previous?.id === jobId ? previous : { id: jobId }), error: message }));
    } finally {
      setStarting(undefined); // Reruns the polling effect, even though the job ID remains unchanged.
      submitting.current = false;
    }
  }

  async function cancel() {
    if (!jobId) return;
    try {
      await cancelMuseJob(jobId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Không thể hủy lượt tạo.";
      setState((previous) => ({ ...previous, id: jobId, error: message }));
    }
  }

  return {
    job: current?.job, videoId: project?.museVideoId,
    error: launchError?.projectId === projectId ? launchError?.message : current?.error,
    starting: starting === jobId && Boolean(jobId), busy, start, resume, cancel,
  };
}

export type MuseJobControl = ReturnType<typeof useMuseJob>;
