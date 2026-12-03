import { execFile } from "node:child_process";
import { copyFile, mkdtemp, open, rm, stat } from "node:fs/promises";
import { promisify } from "node:util";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { Browser, Page } from "playwright";

export const maxClipSize = 100 * 1024 ** 2;
const maxDownloadTime = 120_000;
const maxDownloadStartTime = 30_000;
type DownloadStart = { frameId: string; guid: string; url: string; suggestedFilename: string };
type DownloadProgress = { guid: string; state: string; receivedBytes: number; totalBytes: number; filePath?: string };
const execFileAsync = promisify(execFile);
function ffTool(name: "ffmpeg" | "ffprobe") {
  const directory = process.env.STUDIO_FFMPEG_DIR;
  if (!directory) return name;
  return path.join(directory, process.platform === "win32" ? name + ".exe" : name);
}

type MediaDetails = { streams?: { codec_type: string; codec_name?: string }[] };

async function saveValidatedClip(input: string, target: string, signal: AbortSignal) {
  const file = await stat(input).catch(() => null);
  if (!file?.isFile() || !file.size || file.size > maxClipSize) {
    throw new Error("Clip tải về rỗng, không đọc được hoặc vượt giới hạn 100 MB.");
  }
  signal.throwIfAborted();
  let media: MediaDetails;
  try {
    const { stdout } = await execFileAsync(ffTool("ffprobe"), ["-v", "error", "-show_entries", "stream=codec_type,codec_name",
      "-of", "json", input], { signal, timeout: 35_000, windowsHide: true, maxBuffer: 256 * 1024 });
    media = JSON.parse(stdout) as MediaDetails;
  } catch (error) {
    signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Studio cần FFprobe để kiểm tra clip đã tải. Hãy cài FFmpeg/FFprobe.");
    }
    throw new Error("Tệp Muse tải về không phải video hợp lệ hoặc đã tải chưa hoàn tất. Studio không lưu tệp sai định dạng thành MP4.");
  }
  const streams = media.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video) throw new Error("Tệp Muse tải về không chứa hình ảnh video.");

  // Browser downloads can have no extension. Check the actual bytes and codecs,
  // rather than trusting the filename, before writing a .mp4 to the project.
  const handle = await open(input, "r");
  const header = Buffer.alloc(12);
  try { await handle.read(header, 0, header.length, 0); }
  finally { await handle.close(); }
  const isMp4 = header.toString("ascii", 4, 8) === "ftyp";
  const compatibleAudio = streams.filter((stream) => stream.codec_type === "audio")
    .every((stream) => stream.codec_name === "aac" || stream.codec_name === "mp3");
  if (isMp4 && video.codec_name === "h264" && compatibleAudio) {
    signal.throwIfAborted();
    await copyFile(input, target);
    return;
  }

  // Convert WebM / MOV and MP4 with unsupported codecs to a real, playable MP4.
  const converted = path.join(path.dirname(input), "studio-converted.mp4");
  try {
    await execFileAsync(ffTool("ffmpeg"), ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i", input,
      "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", converted],
    { signal, timeout: 120_000, windowsHide: true, maxBuffer: 256 * 1024 });
    const output = await stat(converted);
    if (!output.size || output.size > maxClipSize) throw new Error("MP4 sau chuyển đổi rỗng hoặc vượt giới hạn 100 MB.");
    signal.throwIfAborted();
    await copyFile(converted, target);
  } catch (error) {
    signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("Studio cần FFmpeg để chuyển video Muse sang MP4.");
    }
    throw new Error("Không chuyển được video Muse sang MP4. Kiểm tra định dạng tệp tải về.");
  }
}

async function saveChromeDownload(
  browser: Browser, page: Page, target: string, signal: AbortSignal, start: () => Promise<void>, expectedUrl?: string,
) {
  const tab = await page.context().newCDPSession(page);
  const frameIds = new Set<string>();
  let browserContextId: string | undefined;
  try {
    const { frameTree } = await tab.send("Page.getFrameTree");
    const collectFrames = (tree: typeof frameTree) => {
      frameIds.add(tree.frame.id);
      tree.childFrames?.forEach(collectFrames);
    };
    collectFrames(frameTree);
    const { targetInfo } = await tab.send("Target.getTargetInfo");
    browserContextId = targetInfo.browserContextId;
  } finally {
    await tab.detach().catch(() => {});
  }
  signal.throwIfAborted();
  // Chrome's normal download behavior can open a Save As dialog and never emit a
  // completed download. Give this Studio operation an isolated, known path.
  const downloadDirectory = await mkdtemp(path.join(path.dirname(target), ".muse-download-"));
  const session = await browser.newBrowserCDPSession().catch(async (error: unknown) => {
    await rm(downloadDirectory, { recursive: true, force: true });
    throw error;
  });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(maxDownloadTime)]);
  const contextOption = browserContextId ? { browserContextId } : {};
  let guid: string | undefined;
  let started = false;
  let completed = false;
  let behaviorChanged = false;
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveDownload!: (guid: string) => void;
  let rejectDownload!: (error: Error) => void;
  const download = new Promise<string>((resolve, reject) => { resolveDownload = resolve; rejectDownload = reject; });
  const abort = () => rejectDownload(new Error(
    "Hết thời gian tải clip từ Muse.ai. Chrome chưa báo hoàn tất tệp video.",
  ));
  const closed = () => rejectDownload(new Error("Cửa sổ Muse.ai đã đóng trong lúc tải clip."));
  const onStart = (event: DownloadStart) => {
    // Trust the download's originating Muse tab, not its suggested name: Muse
    // sometimes omits the extension or supplies a signed, extensionless URL.
    if (!started || guid || (!frameIds.has(event.frameId) && !(expectedUrl && event.url === expectedUrl))) return;
    if (!/^[0-9a-f-]{36}$/i.test(event.guid)) return;
    guid = event.guid;
    if (startTimer) clearTimeout(startTimer);
  };
  const onProgress = (event: DownloadProgress) => {
    if (event.guid !== guid) return;
    if (Math.max(event.receivedBytes, event.totalBytes) > maxClipSize) {
      rejectDownload(new Error("Clip tải về vượt giới hạn 100 MB."));
    } else if (event.state === "canceled") {
      rejectDownload(new Error("Chrome đã hủy tải clip Muse.ai."));
    } else if (event.state === "completed") {
      completed = true;
      resolveDownload(event.guid);
    }
  };
  void download.catch(() => {});
  session.on("Browser.downloadWillBegin", onStart);
  session.on("Browser.downloadProgress", onProgress);
  deadline.addEventListener("abort", abort, { once: true });
  page.on("close", closed);
  try {
    deadline.throwIfAborted();
    await session.send("Browser.setDownloadBehavior", {
      ...contextOption, behavior: "allowAndName", downloadPath: downloadDirectory, eventsEnabled: true,
    });
    behaviorChanged = true;
    deadline.throwIfAborted();
    const [downloadGuid] = await Promise.all([download, Promise.resolve().then(() => {
      started = true;
      return start();
    }).then(() => {
      if (!guid) startTimer = setTimeout(() => rejectDownload(new Error(
        "Muse.ai chưa bắt đầu tải clip. Kiểm tra nút Download hoặc quyền tải tệp trong Chrome.",
      )), maxDownloadStartTime);
    })]);
    const downloaded = path.join(downloadDirectory, downloadGuid);
    let file = await stat(downloaded).catch(() => null);
    // The CDP completed event can race with the last filesystem flush.
    for (let attempt = 0; attempt < 20 && !file?.isFile(); attempt += 1) {
      await wait(250, undefined, { signal });
      file = await stat(downloaded).catch(() => null);
    }
    if (!file?.isFile() || !file.size || file.size > maxClipSize) {
      throw new Error("Clip đã tải không đọc được, rỗng hoặc vượt giới hạn 100 MB.");
    }
    await saveValidatedClip(downloaded, target, signal);
  } finally {
    if (startTimer) clearTimeout(startTimer);
    deadline.removeEventListener("abort", abort);
    page.off("close", closed);
    session.off("Browser.downloadWillBegin", onStart);
    session.off("Browser.downloadProgress", onProgress);
    if (guid && !completed) await session.send("Browser.cancelDownload", { ...contextOption, guid }).catch(() => {});
    // Return the user's normal Chrome download settings immediately afterward.
    if (behaviorChanged) await session.send("Browser.setDownloadBehavior", {
      ...contextOption, behavior: "default", eventsEnabled: false,
    }).catch(() => {});
    await session.detach().catch(() => {});
    await rm(downloadDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

export async function saveBrowserDownload(
  page: Page, target: string, signal: AbortSignal, start: () => Promise<void>, browser?: Browser, expectedUrl?: string,
) {
  signal.throwIfAborted();
  if (browser) return saveChromeDownload(browser, page, target, signal, start, expectedUrl);
  let download;
  try {
    [download] = await Promise.all([page.waitForEvent("download", { timeout: 20_000 }), start()]);
  } catch {
    signal.throwIfAborted();
    throw new Error("Muse.ai chưa bắt đầu tải clip. Kiểm tra nguồn video trong cửa sổ Muse.");
  }
  const cancel = () => { void download.cancel().catch(() => {}); };
  const timeout = setTimeout(cancel, maxDownloadTime);
  signal.addEventListener("abort", cancel, { once: true });
  const downloadDirectory = await mkdtemp(path.join(path.dirname(target), ".muse-download-"));
  try {
    signal.throwIfAborted();
    const downloaded = path.join(downloadDirectory, "downloaded");
    try { await download.saveAs(downloaded); }
    catch {
      signal.throwIfAborted();
      throw new Error("Không lưu được clip vào Studio. Kiểm tra tệp tải xuống trong cửa sổ Muse.");
    }
    await saveValidatedClip(downloaded, target, signal);
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    await rm(downloadDirectory, { recursive: true, force: true }).catch(() => {});
  }
}

export async function saveDisplayedVideo(page: Page, src: string, origin: string, target: string, signal: AbortSignal, browser?: Browser) {
  if (!URL.canParse(src)) return false;
  const url = new URL(src);
  if (url.origin !== origin || !["https:", "http:", "blob:"].includes(url.protocol)) return false;
  await saveBrowserDownload(page, target, signal, () => page.evaluate(({ href, origin }) => {
    if (location.origin !== origin) throw new Error("Muse.ai changed pages");
    const link = document.createElement("a");
    link.href = href;
    link.download = "muse-clip.mp4";
    document.body.append(link);
    link.click();
    link.remove();
  }, { href: url.href, origin }), browser, url.href);
  return true;
}
