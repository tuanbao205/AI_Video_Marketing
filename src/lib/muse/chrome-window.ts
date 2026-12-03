import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import type { MuseChromeProfile } from "./types";
import { parseChromeDebugEndpoint } from "./chrome-debug-endpoint";

export function studioUsesOnlyChromium() {
  return process.platform !== "win32" || process.env.STUDIO_MUSE_CHROMIUM_ONLY === "1";
}

function chromeDataDirectory() {
  const root = process.env.LOCALAPPDATA;
  return process.platform === "win32" && root ? path.join(root, "Google", "Chrome", "User Data") : undefined;
}

export function isChromeProfileId(value: unknown): value is string {
  return typeof value === "string" && /^(?:Default|Profile [1-9][0-9]{0,7})$/.test(value);
}

export async function listMuseChromeProfiles(): Promise<MuseChromeProfile[]> {
  if (studioUsesOnlyChromium()) return [];
  const directory = chromeDataDirectory();
  if (!directory) return [];
  try {
    const state = JSON.parse(await readFile(path.join(directory, "Local State"), "utf8"));
    const profiles = state?.profile?.info_cache as Record<string, { name?: unknown }> | undefined;
    return Object.entries(profiles ?? {}).filter(([id]) => isChromeProfileId(id)).map(([id, profile]) => ({
      id,
      name: (typeof profile?.name === "string" ? profile.name.trim().slice(0, 120) : "") || id,
    })).sort((a, b) => a.name.localeCompare(b.name, "vi") || a.id.localeCompare(b.id, "en", { numeric: true }));
  } catch {
    return [];
  }
}

async function chromeExecutable() {
  const roots = [process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA];
  for (const root of new Set(roots)) {
    if (!root) continue;
    const file = path.join(root, "Google", "Chrome", "Application", "chrome.exe");
    if (await access(file).then(() => true, () => false)) return file;
  }
  throw new Error("Studio chưa tìm thấy Google Chrome trên máy. Kiểm tra cài đặt Chrome rồi thử lại.");
}

const chromeConnectionOptions = { noDefaults: true, isLocal: true, timeout: 30_000 };

class ChromeDebuggingDisabled extends Error {}

// Chrome asks for permission for each NEW external DevTools connection.
// Keep one user-approved Playwright connection while Studio is running, rather
// than reconnecting on every video job. The connection is only reused for the
// SAME selected Chrome profile and expires after an idle period.
interface ChromeSession {
  browser: Browser;
  directory: string;
  profileId: string;
  users: number;
  idleTimer?: ReturnType<typeof setTimeout>;
}
const chromeState = globalThis as typeof globalThis & { studioMuseChromeSession?: ChromeSession };
const chromeIdleTimeoutMs = 30 * 60_000;

async function acquireChromeSession(directory: string, executable: string, profileId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const current = chromeState.studioMuseChromeSession;
  if (current) {
    if (current.browser.isConnected() && current.directory === directory && current.profileId === profileId) {
      clearTimeout(current.idleTimer);
      current.users += 1;
      return current.browser;
    }
    // Never share an authorized connection across different selected profiles.
    if (current.users > 0) {
      throw new Error("Studio đang dùng kết nối Chrome của một hồ sơ khác. Kết thúc lượt hiện tại trước khi đổi hồ sơ.");
    }
    clearTimeout(current.idleTimer);
    delete chromeState.studioMuseChromeSession;
    await current.browser.close().catch(() => {});
  }
  const browser = await connectChrome(directory, executable, profileId, signal);
  chromeState.studioMuseChromeSession = { browser, directory, profileId, users: 1 };
  return browser;
}

/** Release this job's use without disconnecting Chrome for the next video. */
export async function releaseMuseChromeConnection(browser: Browser, invalidate = false) {
  const current = chromeState.studioMuseChromeSession;
  if (!current || current.browser !== browser) {
    if (invalidate) await browser.close().catch(() => {});
    return;
  }
  current.users = Math.max(0, current.users - 1);
  if (invalidate || !browser.isConnected()) {
    clearTimeout(current.idleTimer);
    delete chromeState.studioMuseChromeSession;
    await browser.close().catch(() => {});
    return;
  }
  if (current.users !== 0) return;
  clearTimeout(current.idleTimer);
  current.idleTimer = setTimeout(() => {
    if (current.users !== 0 || chromeState.studioMuseChromeSession !== current) return;
    delete chromeState.studioMuseChromeSession;
    void browser.close().catch(() => {});
  }, chromeIdleTimeoutMs).unref();
}

async function readChromeEndpoint(directory: string, signal: AbortSignal, timeoutMs = 10_000) {
  const endpointFile = path.join(directory, "DevToolsActivePort");
  // Chrome may write this file in two steps or replace it after a restart.
  // A partial/stale value is never a reason to guess a CDP port or browser id.
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    signal.throwIfAborted();
    try {
      const contents = await readFile(endpointFile, { encoding: "utf8", signal });
      try { return parseChromeDebugEndpoint(contents); }
      catch { /* Chrome may still be writing its port and browser id. */ }
    } catch (error) {
      signal.throwIfAborted();
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await wait(250, undefined, { signal });
  }
  throw new ChromeDebuggingDisabled("Chrome chưa bật quyền kết nối gỡ lỗi từ xa.");
}

async function launchChromePage(executable: string, directory: string, profileId: string, url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    // Chrome routes this launch to the existing user-data directory/profile;
    // Studio does not copy cookies, create a profile, or bypass Chrome consent.
    const child = spawn(executable, ["--user-data-dir=" + directory, "--profile-directory=" + profileId, "--new-window", url], {
      detached: true, stdio: "ignore", windowsHide: true,
    });
    child.once("spawn", () => { child.unref(); resolve(); });
    child.once("error", () => reject(new Error("Không mở được Chrome của hồ sơ đã chọn.")));
  });
  signal.throwIfAborted();
}

async function connectChrome(directory: string, executable: string, profileId: string, signal: AbortSignal) {
  signal.throwIfAborted();
  let endpoint: string;
  try {
    endpoint = await readChromeEndpoint(directory, signal, 1_500);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof ChromeDebuggingDisabled)) throw error;
    // This is an explicit Chrome user-permission step, not a way to force
    // debugging on. The user's choice remains under Chrome's control.
    await launchChromePage(executable, directory, profileId, "chrome://inspect/#remote-debugging", signal);
    try {
      endpoint = await readChromeEndpoint(directory, signal, 90_000);
    } catch (retryError) {
      signal.throwIfAborted();
      if (retryError instanceof ChromeDebuggingDisabled) {
        throw new Error("Chrome đã mở trang Remote Debugging nhưng chưa được cấp quyền. Bật 'Allow remote debugging for this browser instance' trong cửa sổ Chrome vừa mở, rồi bấm Tạo video lại.");
      }
      throw retryError;
    }
  }
  try {
    const browser = await chromium.connectOverCDP(endpoint, chromeConnectionOptions);
    if (signal.aborted) await browser.close().catch(() => {});
    signal.throwIfAborted();
    return browser;
  } catch (error) {
    signal.throwIfAborted();
    // A Chrome restart can replace DevToolsActivePort during the handshake.
    // Retry only if its endpoint actually changed; never reconnect repeatedly
    // to a stale port or trigger multiple browser permission prompts.
    const latest = await readChromeEndpoint(directory, signal).catch(() => endpoint);
    signal.throwIfAborted();
    if (latest !== endpoint) {
      try {
        const browser = await chromium.connectOverCDP(latest, chromeConnectionOptions);
        if (signal.aborted) await browser.close().catch(() => {});
        signal.throwIfAborted();
        return browser;
      } catch (retryError) {
        signal.throwIfAborted();
        throw new Error("Chrome đã thay đổi cổng kết nối nhưng Studio chưa truy cập được. Kiểm tra thông báo cho phép gỡ lỗi trong Chrome và thử lại.", { cause: retryError });
      }
    }
    throw new Error("Không kết nối được Chrome. Mở chrome://inspect/#remote-debugging trong chính cửa sổ Chrome đang dùng, bật Allow remote debugging và chấp thuận kết nối nếu được hỏi. Không cần tạo hồ sơ mới.", { cause: error });
  }
}

export async function openMuseChromeWindow(profileId: string, launchUrl: string, signal: AbortSignal) {
  const directory = chromeDataDirectory();
  if (!directory) throw new Error("Chọn hồ sơ Chrome hiện có dùng cho Studio chạy trên Windows.");
  if (!isChromeProfileId(profileId) || !(await listMuseChromeProfiles()).some(({ id }) => id === profileId)) {
    throw new Error("Hồ sơ Chrome đã chọn không còn trong danh sách. Chọn lại hồ sơ ở Storyboard.");
  }
  const expectedProfile = path.join(directory, profileId);
  if (!(await stat(expectedProfile).catch(() => undefined))?.isDirectory()) {
    throw new Error("Thư mục của hồ sơ Chrome đã chọn đã thay đổi. Mở hồ sơ đó trong Chrome rồi thử lại.");
  }
  const executable = await chromeExecutable();
  const windowUrl = new URL(launchUrl);
  windowUrl.searchParams.set("window", randomUUID());
  const marker = windowUrl.href;
  const markerId = windowUrl.searchParams.get("window");
  const browser = await acquireChromeSession(directory, executable, profileId, signal);
  let page: Page | undefined;
  try {
    signal.throwIfAborted();
    const previousPages = new Set(browser.contexts().flatMap((context) => context.pages()));
    // Chrome accepts the local HTTP page as a startup URL.
    await launchChromePage(executable, directory, profileId, marker, signal);
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      page = browser.contexts().flatMap((context) => context.pages()).find((tab) => {
        if (previousPages.has(tab) || tab.isClosed()) return false;
        // Next.js/Chrome may normalize the URL. The unpredictable marker must
        // still match, as must the local origin and path of this job.
        try {
          const actual = new URL(tab.url());
          return actual.origin === windowUrl.origin && actual.pathname === windowUrl.pathname
            && actual.searchParams.get("window") === markerId;
        } catch { return false; }
      });
      if (page) break;
      await wait(200, undefined, { signal });
    }
    signal.throwIfAborted();
    if (!page) throw new Error("Studio chưa nhìn thấy cửa sổ Chrome vừa mở qua kết nối gỡ lỗi. Đảm bảo Chrome đã cho phép Remote Debugging và thử lại trong chính hồ sơ đã chọn.");
    const versionUrl = "chrome://version/";
    await page.goto(versionUrl, { waitUntil: "domcontentloaded", timeout: 12_000 }).catch(() => null);
    const profilePath = page.url().startsWith(versionUrl)
      ? await page.locator("#profile_path").innerText({ timeout: 8_000 }).catch(() => "")
      : "";
    signal.throwIfAborted();
    if (!profilePath.trim()) {
      throw new Error("Chrome chưa cho Studio đọc đường dẫn hồ sơ trong chrome://version. Studio dừng để tránh gửi prompt bằng nhầm tài khoản.");
    }
    if (path.resolve(profilePath.trim()).toLowerCase() !== path.resolve(expectedProfile).toLowerCase()) {
      throw new Error("Cửa sổ vừa mở không thuộc hồ sơ Chrome đã chọn. Studio dừng, không đăng nhập hay gửi prompt bằng hồ sơ khác.");
    }
    return { browser, page };
  } catch (error) {
    await page?.close().catch(() => {});
    await releaseMuseChromeConnection(browser, true);
    throw error;
  }
}
