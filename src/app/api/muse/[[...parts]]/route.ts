import { UnrecoverableJob } from "../../../../lib/muse/checkpoint";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { ReadableStream as NodeReadableStream } from "node:stream/web";
import { isLocal } from "../../../../lib/local-request";
import { listMuseChromeProfiles, studioUsesOnlyChromium } from "../../../../lib/muse/chrome-window";
import { cancelJob, getJob, jobDirectory, JobBusy, resumeJob, startJob } from "../../../../lib/muse/jobs";
import { InvalidPlan } from "../../../../lib/muse/plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ parts?: string[] }> };
const responseHeaders = { "Cache-Control": "no-store" };

function response(message: string, status: number) {
  return Response.json({ message }, { status, headers: responseHeaders });
}

function validId(value?: string): value is string {
  return Boolean(value && /^[a-zA-Z0-9-]{12,80}$/.test(value));
}

function apiError(error: unknown) {
  if (error instanceof InvalidPlan) return response(error.message, 400);
  if (error instanceof UnrecoverableJob) return response(error.message, 409);
  if (error instanceof JobBusy) return response(error.message, 409);
  console.error("Muse Studio", error);
  return response("Studio không xử lý được yêu cầu video. Kiểm tra terminal chạy phần mềm.", 500);
}

async function mediaResponse(request: Request, file: string, downloadName?: string) {
  const size = (await stat(file)).size;
  const headers = new Headers({
    ...responseHeaders, "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
  });
  if (downloadName) headers.set("Content-Disposition", 'attachment; filename="' + downloadName + '"');
  const range = request.headers.get("range");
  let start = 0;
  let end = size - 1;
  if (range) {
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
    else start = size;
    if (start >= size || start > end) {
      headers.set("Content-Range", "bytes */" + size);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
  }
  headers.set("Content-Length", String(end - start + 1));
  const fileStream = createReadStream(file, { start, end });
  // The browser can cancel an MP4 range request while seeking or switching clips.
  // Node's Readable.toWeb() may then enqueue after cancellation and crash the
  // Next.js process with ERR_INVALID_STATE. Consume the file asynchronously instead.
  return new Response(NodeReadableStream.from(fileStream) as ReadableStream<Uint8Array>,
    { status: range ? 206 : 200, headers });
}

export async function POST(request: Request, context: Context) {
  if (!isLocal(request, true)) return response("Lượt tạo video chạy trên Studio cục bộ.", 403);
  const [id, ...rest] = (await context.params).parts ?? [];
  if (!validId(id) || rest.length > 1 || (rest.length === 1 && rest[0] !== "resume")) {
    return response("Mã lượt tạo không hợp lệ.", 400);
  }
  try {
    const protocol = new URL(request.url).protocol === "https:" ? "https:" : "http:";
    const studioOrigin = protocol + "//" + request.headers.get("host");
    const job = rest[0] === "resume" ? await resumeJob(id, studioOrigin) : await startJob(id, request, studioOrigin);
    return Response.json(job, { status: 202, headers: responseHeaders });
  } catch (error) {
    return apiError(error);
  }
}

export async function GET(request: Request, context: Context) {
  if (!isLocal(request)) return response("Yêu cầu chỉ hỗ trợ trên Studio cục bộ.", 403);
  const [id, mode, clip, ...rest] = (await context.params).parts ?? [];
  if (id === "chrome-profiles" && !mode) {
    return Response.json({
      profiles: await listMuseChromeProfiles(), chromiumOnly: studioUsesOnlyChromium(),
    }, { headers: responseHeaders });
  }
  if (!validId(id) || rest.length) return response("Không tìm thấy lượt tạo.", 404);
  try {
    const job = await getJob(id);
    if (!job) return response("Không tìm thấy lượt tạo.", 404);
    if (!mode) return Response.json(job, { headers: responseHeaders });
    if (mode === "chrome-window" && !clip) {
      return new Response(
        '<!doctype html><html lang="vi"><meta charset="utf-8"><title>Kết nối Muse.ai</title>' +
        '<h1>Đang kết nối Muse.ai</h1><p>Xem trạng thái ở mục Tiến trình tạo video trong Studio.</p></html>',
        { headers: { ...responseHeaders, "Content-Type": "text/html; charset=utf-8" } },
      );
    }
    const directory = jobDirectory(id);
    if (mode === "video" && !clip && job.phase === "done" && job.video) {
      const name = new URL(request.url).searchParams.has("download") ? "studio-" + id.slice(0, 8) + ".mp4" : undefined;
      return await mediaResponse(request, path.join(directory, "video.mp4"), name);
    }
    if (mode === "clips" && /^(?:0|[1-9]\d*)$/.test(clip ?? "") && job.clips.some(({ index }) => index === Number(clip))) {
      return await mediaResponse(request, path.join(directory, "clip-" + clip + ".mp4"));
    }
    return response("Tệp video chưa sẵn sàng.", 404);
  } catch (error) {
    return apiError(error);
  }
}

export async function DELETE(request: Request, context: Context) {
  if (!isLocal(request, true)) return response("Lượt tạo video chạy trên Studio cục bộ.", 403);
  const [id, ...rest] = (await context.params).parts ?? [];
  if (!validId(id) || rest.length) return response("Không tìm thấy lượt tạo.", 404);
  try {
    const job = await cancelJob(id);
    return job ? Response.json(job, { headers: responseHeaders }) : response("Không tìm thấy lượt tạo.", 404);
  } catch (error) {
    return apiError(error);
  }
}
