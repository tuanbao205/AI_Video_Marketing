import { terminalPhase } from "../../lib/muse/types";
import { museJobUrl } from "./muse-client";
import type { MuseJobControl } from "./useMuseJob";
import { Button, Mark } from "./ui";
import s from "./studio.module.css";

const reviewTimes = [15, 38, 62, 85];

export default function MuseJobStatus({ control, preview = false, onRetryScene }:
  { control: MuseJobControl; preview?: boolean; onRetryScene?: (index: number) => void }) {
  const { job, error, videoId } = control;
  if (!job && !error && !videoId) return null;
  const finished = job?.phase === "done" && job.video;
  const active = job && !terminalPhase(job.phase);
  const needsInput = job?.phase === "login" || job?.phase === "waiting_input";
  const video = finished ? job.id : control.busy ? undefined : videoId;
  return (
    <section className={s.panel} aria-label="Tiến trình tạo video">
      <div className={s.panelContent}>
        <div className={s.splitActions}>
          <div className={s.stack}>
            <strong>{finished ? "Video MP4 đã sẵn sàng" : "Tiến trình tạo video"}</strong>
            {job && !finished && (
              <p className={job.phase === "error" ? s.error : needsInput ? s.notice : s.muted} role="status">
                {job.scene > 0 && active && job.phase !== "assembling" ? "Cảnh " + job.scene + "/" + job.count + " · " : ""}
                {job.message}
              </p>
            )}
            {job && job.count > 0 && (
              <p className={s.muted}>Đã lưu {job.clips.length} clip Muse trong {job.count} cảnh
                {job.phase === "error" ? " · sẽ dùng lại khi tiếp tục" : ""}.</p>
            )}
            {job?.boxReviews?.some(({ status }) => status !== "ok") && (
              <div className={s.notice} role="status">
                <strong>Kiểm tra tỷ lệ hộp</strong>
                {job.boxReviews.filter(({ status }) => status !== "ok").map(({ index, status, message, evidenceFrameIndices }) =>
                  <div className={s.stack} key={index}>
                    <p>Cảnh {index + 1} · {status === "warning" ? "Có dấu hiệu sai tỷ lệ" : "Chưa xác minh"}: {message}
                      {evidenceFrameIndices?.length ? ` (mốc video: ${evidenceFrameIndices.map((i) => reviewTimes[i] + "%").join(", ")})` : ""}</p>
                    {status === "warning" && onRetryScene && job.clips.some((clip) => clip.index === index)
                      && terminalPhase(job.phase) && (
                        <div><Button disabled={control.busy || control.starting}
                          onClick={() => onRetryScene(index)}>Tạo lại riêng cảnh {index + 1}</Button></div>
                      )}
                  </div>)}
                <p>Đối chiếu với clip gốc trước khi quyết định. Studio không tự tốn thêm lượt Muse hoặc tự chỉnh sửa vật thể.</p>
              </div>
            )}
            {error && <p className={s.error} role="alert">{error}</p>}
          </div>
          {active && <Button disabled={control.starting} onClick={() => void control.cancel()}>Hủy lượt tạo</Button>}
          {job?.phase === "error" && job.resumable && (
            <Button disabled={control.starting || control.busy} onClick={() => void control.resume()}>
              {control.starting ? "Đang khôi phục…" : "Tiếp tục lượt tạo"}
            </Button>
          )}
          {video && (
            <a className={s.button + " " + s.primary + " " + s.externalButton} href={museJobUrl(video) + "/video?download=1"}>
              {finished ? "Tải MP4" : "Tải MP4 lần trước"} <Mark name="export" />
            </a>
          )}
        </div>
        {active && <progress className={s.progress} aria-label="Đang xử lý video" />}
        {video && preview && (
          <video className={s.finishedVideo} src={museJobUrl(video) + "/video"} controls playsInline preload="metadata"
            aria-label="Video MP4 đã ghép" />
        )}
      </div>
    </section>
  );
}
