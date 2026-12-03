import { execFile } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { maxClipSize, saveBrowserDownload, saveDisplayedVideo } from "./browser-download";
import { openMuseChromeWindow, releaseMuseChromeConnection } from "./chrome-window";
import { confirmMusePrompt } from "./prompt";
import { classifyMuseReply } from "./reply";
import type { StagedFile } from "./plan";
import type { MuseJob } from "./types";

function configuredMuseUrl() {
  const value = process.env.STUDIO_MUSE_URL?.trim();
  if (!value) return "https://muse.ai";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    return url.origin;
  } catch {
    return "https://muse.ai";
  }
}

const museOrigin = configuredMuseUrl();
const runFile = promisify(execFile);
type Report = (phase: MuseJob["phase"], message: string) => Promise<void>;

const sendLabel = /^(send(?: message| prompt)?|submit(?: message| prompt)?|gửi(?: tin nhắn)?|enviar(?: mensaje)?)(?:\s*\([^)]*\))?$/i;
const attachLabel = /^(attach(?: files?| images?| photos?)?|add (?:files?| attachments?| images?| photos?)|upload(?: files?| images?| photos?)?|đính kèm(?: tệp)?|thêm (?:tệp|ảnh)|tải lên)(?:\s*\([^)]*\))?$/i;
const downloadLabel = /^(download(?: video| file)?|save video|tải xuống(?: video)?|lưu video)(?:\s*\([^)]*\))?$/i;
const loginLabel = /log in or create an account|sign in to continue|đăng nhập hoặc tạo tài khoản|enter (?:your |the )?(?:verification|security|confirmation) code|confirm (?:that )?you(?:'re| are) human|security check|captcha|xác minh danh tính/i;
const signInLabel = /^(?:(?:log|sign)\s*in|đăng nhập)(?:\s+to continue|\s*(?:or|\/)\s*(?:sign up|create an account|đăng ký))?$/i;
const errorLabel = /(?:out of|run out of|reached|exceeded|hit|used all (?:of )?|not enough|hết|đã đạt|vượt).{0,32}(?:credits?|tokens?|quota|allowance|(?:daily|usage|generation|video|rate) limit|hạn mức|lượt)|video generation (?:failed|unavailable)|upgrade (?:your plan )?to (?:generate|create)/i;
const composerRoot = "[data-hatch-composer-root]";
const assistantRow = ':is([data-message-item][data-message-role="assistant"], [data-message-id][data-message-role="assistant"], [data-testid*="assistant-message" i], [data-message-id][data-role="assistant"])';
const userRow = ':is([data-message-item][data-message-role="user"], [data-message-id][data-message-role="user"], [data-testid*="user-message" i], [data-message-id][data-role="user"])';

const responseRows = assistantRow + ":visible";
const userRows = userRow;
const messageIdAttributes = ["data-message-id", "id", "data-message-item"];
const stopButton = '[data-testid="hatch-composer-stop-button"]:visible';
const busyComposer = stopButton + ", " + composerRoot + '[aria-busy="true"]:visible';
const busyReply = '[aria-busy="true"], [data-state="streaming"], [data-status="streaming"], [role="progressbar"], video';
const providerErrors = '[data-testid="assistant-response-error-notice"]:visible';
const downloadElements = 'video, a[download], a[href*=".mp4" i], a[href*=".mov" i], a[href*="/files/"]';
const downloadMenuElements = ':is([role="menu"], [role="menuitem"]) :is(a, video), a[role="menuitem"]';

async function safeCount(locator: Locator) {
  try { return await locator.count(); } catch { return 0; }
}

function isMuse(page: Page, origin: string) {
  const url = page.url();
  return URL.canParse(url) && new URL(url).origin === origin;
}

async function editorText(editor: Locator) {
  return editor.evaluate((element) => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement
    ? element.value : (element as HTMLElement).innerText, undefined, { timeout: 6000 });
}

async function needsLogin(page: Page, origin: string) {
  return !isMuse(page, origin)
    || await safeCount(page.locator('input[type="password"]:visible, iframe[title*="captcha" i]:visible')) > 0
    || await safeCount(namedAction(page, signInLabel).filter({ visible: true })) > 0
    || await safeCount(page.getByText(loginLabel).filter({ visible: true })) > 0;
}

/** Wake the exact Muse tab used by Studio before the next scene or reply. */
async function activateMuseTab(page: Page, signal: AbortSignal) {
  signal.throwIfAborted();
  if (page.isClosed()) throw new Error("Tab Muse.ai của Studio đã bị đóng.");
  // Activating a tab alone may not restore a minimized Chrome window on Windows.
  // CDP identifies the owning window by THIS page's target ID, so we never
  // restore an unrelated Chrome profile/window. Unavailable CDP is optional.
  const browser = process.platform === "win32" ? page.context().browser() : null;
  if (browser) {
    const tab = await page.context().newCDPSession(page).catch(() => undefined);
    if (tab) {
      try {
        const { targetInfo } = await tab.send("Target.getTargetInfo");
        const session = await browser.newBrowserCDPSession();
        try {
          const { windowId, bounds } = await session.send("Browser.getWindowForTarget", {
            targetId: targetInfo.targetId,
          });
          if (bounds.windowState === "minimized") {
            await session.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
          }
        } finally { await session.detach().catch(() => {}); }
      } catch { /* Not every Chromium/Chrome mode exposes window bounds. */ }
      finally { await tab.detach().catch(() => {}); }
    }
  }
  signal.throwIfAborted();
  try {
    await page.bringToFront();
  } catch (error) {
    signal.throwIfAborted();
    throw new Error("Không thể kích hoạt tab Muse.ai để gửi prompt cho cảnh tiếp theo.", { cause: error });
  }
}

async function waitForComposer(page: Page, origin: string, report: Report, signal: AbortSignal) {
  const started = Date.now();
  let requestedLogin = false;
  while (Date.now() - started < 12 * 60_000) {
    signal.throwIfAborted();
    if (page.isClosed()) throw new Error("Cửa sổ Muse.ai đã đóng.");
    const login = await needsLogin(page, origin);
    if (login && !requestedLogin) {
      await report("login", "Đăng nhập hoặc xác minh tài khoản Muse.ai ngay trong cửa sổ vừa mở. Studio sẽ tự gửi prompt khi ô chat sẵn sàng.");
      requestedLogin = true;
    }
    if (!login) {
      const composer = await findMuseComposer(page);
      if (composer && !await safeCount(page.locator(busyComposer))) return composer;
      if (!composer && !requestedLogin && Date.now() - started > 45_000) {
        throw new Error("Không tìm thấy ô chat Muse.ai. Kiểm tra quyền truy cập hoặc mở mục Chat trong cửa sổ Muse.");
      }
    }
    await wait(500, undefined, { signal });
  }
  throw new Error("Hết thời gian chờ đăng nhập Muse.ai.");
}

/** Only send original video when the picker explicitly advertises video support. */
function fileIsAccepted(accept: string | null, filename: string) {
  if (!accept?.trim()) return true;
  const extension = path.extname(filename).toLowerCase();
  const mime = ({ ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
    ".mp4": "video/mp4", ".mov": "video/quicktime" } as Record<string, string>)[extension];
  return accept.toLowerCase().split(",").some((entry) => {
    const token = entry.trim();
    return token === extension || token === mime || (token.endsWith("/*") && mime?.startsWith(token.slice(0, -1)));
  });
}

function uploadPaths(files: StagedFile[], accept: string | null) {
  const videoSupported = /(?:video\/|\.mp4|\.mov)/i.test(accept ?? "");
  return files.map((file) => {
    const target = file.kind === "video" && videoSupported && fileIsAccepted(accept, file.path)
      ? file.path : file.attachment;
    if (!fileIsAccepted(accept, target)) {
      throw new Error(`Muse.ai không hỗ trợ định dạng tham chiếu ${path.extname(target)} ở ô đính kèm này.`);
    }
    return target;
  });
}

/**
 * Inspect attachment previews in the active composer, not the chat history.
 * A successful file-picker operation only selects local files; it does not
 * prove Muse finished accepting them. Fail closed when the UI cannot confirm.
 */
async function attachmentStatus(page: Page, paths: string[]) {
  const names = paths.map((file) => path.basename(file));
  return page.evaluate(({ rootSelector, names }) => {
    const root = document.querySelector(rootSelector)
      ?? [...document.querySelectorAll('form:has(textarea), form:has([contenteditable="true"]), [data-testid*="composer" i]')]
        .find((element) => element.querySelector('textarea, [contenteditable="true"]'));
    if (!(root instanceof HTMLElement)) return { count: 0, pending: false, failed: false, nameCheck: "unavailable" };
    const visible = (element: Element) => (element as HTMLElement).getClientRects().length > 0;
    const previewSelector = [
      '[data-testid*="attachment-preview" i]', '[data-testid*="attachment-item" i]',
      '[data-testid*="file-preview" i]', '[data-testid*="file-chip" i]',
      '[data-hatch-attachment]', '[data-file-name]', '[data-filename]',
    ].join(", ");
    const candidates = [...root.querySelectorAll(previewSelector)].filter(visible);
    // Nested preview wrappers should count once, not once per DOM ancestor.
    const cards = candidates.filter((item) => !candidates.some((other) => other !== item && item.contains(other)));
    const removeButtons = [...root.querySelectorAll('button[aria-label], button[title]')]
      .filter(visible).filter((button) => /remove (?:attachment|file|image|video)|xóa (?:ảnh|tệp)/i
        .test([button.getAttribute("aria-label"), button.getAttribute("title")].join(" ")));
    const thumbnails = [...root.querySelectorAll('img[src^="blob:"], img[src^="data:image"]')].filter(visible);
    // When Muse exposes filenames on individual attachment cards, verify the
    // EXACT per-card filenames, not only the number of thumbnails. Some Muse
    // variants show anonymous thumbnails; keep count-based fallback for those.
    const normalized = (value: string) => value.trim().toLocaleLowerCase();
    const expected = names.map(normalized).sort();
    const filePattern = /[^\s\r\n<>"']+?\.(?:png|jpe?g|webp|mp4|mov)(?=$|[\s\r\n,;):\]}>"'])/ig;
    const seenNames = cards.map((card) => {
      const nodes = [card, ...card.querySelectorAll('[data-filename], [data-file-name], [title], [aria-label], [alt]')];
      const values = nodes.flatMap((node) => ["data-filename", "data-file-name", "title", "aria-label", "alt"]
        .map((attribute) => node.getAttribute(attribute) ?? ""));
      values.push(card.textContent ?? "");
      // Prefer matching a complete expected basename, including filenames with spaces.
      const matching = names.filter((name) => values.some((value) => {
        const haystack = normalized(value);
        const needle = normalized(name);
        const index = haystack.indexOf(needle);
        if (index < 0) return false;
        const before = haystack[index - 1];
        const after = haystack[index + needle.length];
        return (!before || /[\s,;(:\[\{<"']/.test(before)) &&
          (!after || /[\s,;):\]}>"']/.test(after));
      }));
      if (matching.length === 1) return normalized(matching[0]);
      const candidates = [...new Set(values.flatMap((value) => value.match(filePattern) ?? []).map(normalized))];
      return candidates.length === 1 ? candidates[0] : "";
    });
    const observable = names.length > 0 && cards.length === names.length && seenNames.every(Boolean);
    const observedCounts = new Map<string, number>();
    const expectedCounts = new Map<string, number>();
    for (const name of expected) expectedCounts.set(name, (expectedCounts.get(name) ?? 0) + 1);
    for (const name of seenNames.filter(Boolean)) observedCounts.set(name, (observedCounts.get(name) ?? 0) + 1);
    // Even if other thumbnails are anonymous, an unexpected visible name is a mismatch.
    const mismatch = [...observedCounts].some(([name, count]) => count > (expectedCounts.get(name) ?? 0));
    const nameCheck = mismatch ? "mismatch" : !observable ? "unavailable"
      : JSON.stringify([...seenNames].sort()) === JSON.stringify(expected) ? "verified" : "mismatch";
    const text = root.innerText;
    const displayedNames = [...new Set(names)].every((name) => text.includes(name));
    const count = Math.max(cards.length, removeButtons.length, thumbnails.length,
      displayedNames && names.length === new Set(names).size ? names.length : 0);
    const pending = [...root.querySelectorAll(
      '[aria-busy="true"], [data-state="uploading"], [data-status="uploading"], [role="progressbar"], [data-testid*="upload-progress" i]',
    )].some(visible) || /(?:uploading|preparing files|đang tải (?:tệp|ảnh))/i.test(text);
    const failed = [...root.querySelectorAll(
      '[data-state="error"], [data-status="error"], [data-state="failed"], [data-status="failed"]',
    )].some(visible);
    return { count, pending, failed, nameCheck };
  }, { rootSelector: composerRoot, names }).catch(() => ({ count: 0, pending: false, failed: false, nameCheck: "unavailable" }));
}

async function waitForAttachments(page: Page, paths: string[], signal: AbortSignal) {
  const count = paths.length;
  let stableSince = 0;
  const started = Date.now();
  const timeout = paths.some((file) => /\.(?:mp4|mov)$/i.test(file)) ? 180_000 : 90_000;
  while (Date.now() - started < timeout) {
    signal.throwIfAborted();
    if (page.isClosed()) throw new Error("Cửa sổ Muse.ai đã đóng khi đang tải media tham chiếu.");
    const [status, alerts] = await Promise.all([
      attachmentStatus(page, paths),
      page.locator('[role="alert"]:visible, [data-sonner-toast]:visible').allTextContents().catch(() => []),
    ]);
    const error = alerts.find((message) => /(?:upload|file|attachment|video|image|tệp|ảnh).{0,70}(?:failed|error|unsupported|invalid|too large|không hỗ trợ|thất bại|quá lớn)|(?:failed|error).{0,50}(?:upload|file)/i.test(message));
    if (error) throw new Error("Muse.ai báo lỗi đính kèm media: " + error.trim().slice(0, 180));
    if (status.failed) throw new Error("Muse.ai báo lỗi tải media tham chiếu. Studio chưa gửi prompt; hãy kiểm tra các tệp trong cửa sổ Muse.");
    if (status.nameCheck === "mismatch" && !status.pending) {
      throw new Error("Tên tệp tham chiếu hiển thị trong Muse.ai không khớp với tệp đã chọn. Studio chưa gửi prompt để tránh tạo cảnh sai ảnh/video.");
    }
    if (status.count >= count && !status.pending) {
      if (!stableSince) stableSince = Date.now();
      if (Date.now() - stableSince >= 2000) return;
    } else stableSince = 0;
    await wait(350, undefined, { signal });
  }
  throw new Error(`Muse.ai chưa xác nhận đủ ${count} tệp tham chiếu sau khi tải lên. `
    + "Studio đã dừng trước khi gửi prompt để tránh tạo clip thiếu ảnh/video. Hãy kiểm tra phần tệp đính kèm trong cửa sổ Muse.");
}

async function putAttachments(page: Page, editor: Locator, files: StagedFile[], signal: AbortSignal) {
  if (!files.length) return;
  // A prior scene can leave attachments in a reused Muse tab: do not mix them.
  if ((await attachmentStatus(page, [])).count > 0) {
    throw new Error("Muse.ai vẫn còn tệp đính kèm từ lượt trước. Hãy xóa chúng trong cửa sổ Muse rồi tạo lại cảnh.");
  }
  const scoped = page.locator(composerRoot + ' input[type="file"]:not([webkitdirectory])');
  const inputs = await safeCount(scoped) ? scoped : page.locator('input[type="file"]:not([webkitdirectory])');
  const imageInputs = inputs.and(
    page.locator('input[accept*="image" i], input[accept*=".png" i], input[accept*=".jpg" i]'),
  );
  const multipleInputs = inputs.and(page.locator('input[type="file"][multiple]'));
  const multipleImageInputs = imageInputs.and(page.locator('input[type="file"][multiple]'));
  const multipleVideoInputs = multipleInputs.and(page.locator('input[accept*="video" i], input[accept*=".mp4" i], input[accept*=".mov" i]'));
  const videoInputs = inputs.and(page.locator('input[accept*="video" i], input[accept*=".mp4" i], input[accept*=".mov" i]'));
  const wantsVideo = files.some((file) => file.kind === "video");
  const imageCount = await safeCount(imageInputs);
  const videoOnly = files.every((file) => file.kind === "video");
  const mixedInputs = multipleVideoInputs.and(page.locator('input[accept*="image" i], input[accept*=".png" i], input[accept*=".jpg" i]'));
  const input = files.length > 1
    ? (wantsVideo && await safeCount(videoOnly ? multipleVideoInputs : mixedInputs) === 1
      ? videoOnly ? multipleVideoInputs : mixedInputs
      : await safeCount(multipleImageInputs) === 1 ? multipleImageInputs
      : await safeCount(multipleInputs) === 1 ? multipleInputs : null)
    : (wantsVideo && await safeCount(videoInputs) === 1 ? videoInputs
      : imageCount === 1 ? imageInputs : await safeCount(inputs) === 1 ? inputs : null);
  if (input) {
    const paths = uploadPaths(files, await input.getAttribute("accept"));
    // Selecting all at once avoids replacing earlier files on input[type=file].
    await input.setInputFiles(paths, { timeout: 15_000 });
    await waitForAttachments(page, paths, signal);
    return;
  }
  const attach = await findMuseComposerAction(page, editor, "attach", attachLabel);
  if (!attach) throw new Error("Muse.ai chưa hiển thị nút đính kèm phù hợp cho các tệp tham chiếu.");
  let picker;
  try {
    [picker] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 4000 }), attach.click({ timeout: 4000 }),
    ]);
  } catch {
    throw new Error("Không mở được hộp chọn tệp tham chiếu trên Muse.ai.");
  }
  if (files.length > 1 && !picker.isMultiple()) {
    throw new Error("Muse.ai hiện chỉ cho chọn một tệp mỗi lần; chưa thể xác nhận đủ tham chiếu, nên Studio không gửi prompt.");
  }
  const pickerElement = await picker.element();
  const paths = uploadPaths(files, await pickerElement.getAttribute("accept"));
  try {
    await picker.setFiles(paths);
  } catch {
    throw new Error("Không thể chọn đủ tệp tham chiếu trên Muse.ai. Kiểm tra nút tải tệp trong cửa sổ Muse.");
  }
  await waitForAttachments(page, paths, signal);
}

interface ClipSource {
  url: string;
  kind: "video" | "link";
  selector?: string;
  replySelector?: string;
}

async function mediaSources(scope: Page | Locator, visible = true) {
  const elements = scope.locator(downloadElements);
  const media = visible ? elements.filter({ visible: true }) : elements;
  return media.evaluateAll((elements, { menu, reply, idAttributes }) => elements.flatMap((element): ClipSource[] => {
    if (element.matches(menu)) return [];
    const video = element instanceof HTMLVideoElement;
    if (!(video || element instanceof HTMLAnchorElement)) return [];
    const source = video
      ? element.currentSrc || element.getAttribute("src") || element.querySelector<HTMLSourceElement>("source[src]")?.src
      : element.href;
    if (!source || !URL.canParse(source, document.baseURI)) return [];
    const url = new URL(source, document.baseURI);
    if (!["https:", "http:", "blob:"].includes(url.protocol)) return [];
    if (!video && !/\.(?:mp4|mov)(?:[?#]|$)/i.test(url.href)
      && !/\.(?:mp4|mov)$/i.test(element.download) && !/video/i.test(element.textContent ?? "")) return [];
    let selector: string | undefined;
    if (video) {
      const src = element.getAttribute("src");
      const nestedSource = [...element.querySelectorAll<HTMLSourceElement>("source[src]")].find((item) => item.src === url.href);
      const nestedSrc = nestedSource?.getAttribute("src");
      if (src && element.src === url.href) selector = 'video[src="' + CSS.escape(src) + '"]';
      else if (nestedSrc) selector = 'video:has(source[src="' + CSS.escape(nestedSrc) + '"])';
    } else {
      const href = element.getAttribute("href");
      if (href) selector = 'a[href="' + CSS.escape(href) + '"]';
    }
    const row = element.closest(reply);
    const idAttribute = idAttributes.find((name) => row?.getAttribute(name)?.trim());
    const id = idAttribute && row?.getAttribute(idAttribute);
    const selectorForRow = id ? reply + "[" + idAttribute + '="' + CSS.escape(id) + '"]' : undefined;
    const replySelector = selectorForRow && document.querySelectorAll(selectorForRow).length === 1 ? selectorForRow : undefined;
    return [{ url: url.href, kind: video ? "video" : "link", selector, replySelector }];
  }), { menu: downloadMenuElements, reply: assistantRow, idAttributes: messageIdAttributes }).catch((): ClipSource[] => []);
}

async function messageSelectors(rows: Locator, rowSelector: string) {
  return rows.evaluateAll((elements, { rowSelector, attributes }) => elements.map((row) => {
    const attribute = attributes.find((name) => row.getAttribute(name)?.trim());
    const value = attribute && row.getAttribute(attribute);
    if (!value) return "";
    const selector = rowSelector + "[" + attribute + '="' + CSS.escape(value) + '"]';
    return document.querySelectorAll(selector).length === 1 ? selector : "";
  }), { rowSelector, attributes: messageIdAttributes }).catch((): string[] => []);
}

async function reportedErrors(page: Page) {
  return page.getByText(errorLabel).or(page.locator(providerErrors)).filter({ visible: true })
    .evaluateAll((elements, userRowSelector) => elements.filter((element) =>
      !element.closest(userRowSelector),
    ).map((element) => (element as HTMLElement).innerText.trim()), userRow).catch(() => []);
}

async function sendPrompt(page: Page, composer: Locator, prompt: string, origin: string, signal: AbortSignal) {
  signal.throwIfAborted();
  // Muse can suspend its composer when the user returns to the Studio tab.
  // Activate the Muse tab before EVERY submission, including automatic replies.
  // Playwright's page.bringToFront also activates an already-open Chrome tab;
  // no new browser window or profile is created for subsequent scenes.
  await activateMuseTab(page, signal);
  if (await needsLogin(page, origin)) throw new Error("Muse.ai yêu cầu xác minh trước khi gửi. Đăng nhập và thử lại.");
  const lexical = await composer.getAttribute("data-lexical-editor", { timeout: 6000 }) === "true";
  await composer.focus({ timeout: 6000 });
  if ((await editorText(composer)).trim()) throw new Error("Ô chat Muse.ai đang có bản nháp. Lưu hoặc xóa bản nháp trước khi gửi.");
  signal.throwIfAborted();
  if (lexical) await page.keyboard.insertText(prompt);
  else await composer.fill(prompt, { timeout: 10_000 });
  const drafted = await editorText(composer);
  if (!drafted.trim()) throw new Error("Không nhập được prompt vào ô chat Muse.ai.");
  // Record the current conversation before clicking: a remounted editor alone
  // must not be mistaken for a successfully submitted (paid) prompt.
  const beforeUsers = await safeCount(page.locator(userRows));
  const send = await findMuseComposerAction(page, composer, "send", sendLabel);
  signal.throwIfAborted();
  try {
    if (send) await send.click({ timeout: 18_000 });
    else if (lexical) await composer.press("Enter", { timeout: 6000 });
    else throw new Error("Missing send control");
  } catch {
    throw new Error("Muse.ai chưa cho gửi prompt. Kiểm tra tệp đính kèm và quyền sử dụng trong cửa sổ Muse.");
  }
  const submitted = await composer.evaluate((element, { initialPrompt, previousUsers, userSelector }) => {
    return new Promise<boolean>((resolve) => {
      const started = Date.now();
      const poll = setInterval(() => {
        const content = element instanceof HTMLTextAreaElement ? element.value : (element as HTMLElement).innerText;
        const userMessageAppeared = document.querySelectorAll(userSelector).length > previousUsers;
        const busy = Boolean(document.querySelector('[data-testid="hatch-composer-stop-button"]'));
        const draftChanged = !element.isConnected || content.trim() !== initialPrompt.trim();
        // When the known message DOM exists, a vanished draft alone is not
        // proof that Muse accepted the prompt; avoid duplicate paid requests.
        const sent = userMessageAppeared || busy || (previousUsers === 0 && draftChanged);
        if (!sent && Date.now() - started < 8000) return;
        clearInterval(poll);
        resolve(sent);
      }, 120);
    });
  }, { initialPrompt: drafted, previousUsers: beforeUsers, userSelector: userRows }, { timeout: 10_000 }).catch(() => false);
  if (!submitted) throw new Error("Studio chưa xác nhận được Muse.ai đã nhận prompt. Hãy kiểm tra cuộc trò chuyện trước khi thử lại để tránh tạo clip trùng.");
}

async function settledReplyText(reply: Locator) {
  return reply.evaluate((element, busy) => {
    if (element.matches(busy) || [...element.querySelectorAll(busy)].some((item) => item.getClientRects().length)) return "";
    return (element as HTMLElement).innerText.trim();
  }, busyReply, { timeout: 1500 }).catch(() => "");
}

interface ClipRequest {
  prompt: string;
  baseline: Set<string>;
  oldErrors: Set<string>;
  oldReplies: Set<string>;
  oldUsers: Set<string>;
  matchingUsers: number;
  assistantCount: number;
  userCount: number;
}

async function repliesForPrompt(page: Page, users: Locator, userCount: number, request: ClipRequest) {
  if (!userCount && !request.userCount) return { rows: page.locator(responseRows), first: request.assistantCount };
  const matching = users.filter({ hasText: request.prompt });
  const matches = await messageSelectors(matching, userRows);
  const selector = matches.at(-1);
  const newMatchingMessage = matches.length > request.matchingUsers
    || Boolean(selector && !request.oldUsers.has(selector));
  // Muse can collapse or truncate a long prompt in the user bubble, and some
  // versions have no stable data-message-id. Use the newly appended user row
  // only when the total row count increased after our submission.
  if (!newMatchingMessage && userCount <= request.userCount) return;
  const submitted = newMatchingMessage
    ? selector ? page.locator(selector) : matching.last()
    : users.last();
  return {
    rows: submitted.locator('xpath=following::*[@data-message-role="assistant" or @data-role="assistant" or contains(translate(@data-testid, "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"), "assistant-message")]').and(page.locator(assistantRow)).filter({ visible: true }),
    first: 0,
  };
}

function isNewSource(source: ClipSource, request: ClipRequest) {
  return !request.baseline.has(source.url) && (!source.replySelector || !request.oldReplies.has(source.replySelector));
}

async function findNewClip(replies: Locator, replyCount: number, first: number, request: ClipRequest) {
  for (let index = replyCount - 1; index >= first; index -= 1) {
    const found = (await mediaSources(replies.nth(index))).findLast((source) => isNewSource(source, request));
    if (found) return found;
  }
}

async function watchForClip(
  page: Page, origin: string, request: ClipRequest,
  report: Report, signal: AbortSignal,
): Promise<ClipSource> {
  const started = Date.now();
  const users = page.locator(userRows);
  let waitingForLogin = false;
  let automaticallyReplied = false;
  let handedOver = false;
  let awaitingUserAt: number | undefined;
  let question: { text: string; replyCount: number; url: string; since: number; handled: boolean } | undefined;
  while (Date.now() - started < 20 * 60_000) {
    signal.throwIfAborted();
    if (page.isClosed()) throw new Error("Cửa sổ Muse.ai đã đóng khi đang tạo clip.");
    if (await needsLogin(page, origin)) {
      if (!waitingForLogin) await report("login", "Muse.ai yêu cầu xác minh lại. Hoàn tất trong cửa sổ Muse để tiếp tục chờ clip.");
      waitingForLogin = true;
      question = undefined;
      await wait(1100, undefined, { signal });
      continue;
    }
    if (waitingForLogin) {
      await report(awaitingUserAt === undefined ? "generating" : "waiting_input",
        awaitingUserAt === undefined ? "Phiên Muse.ai đã mở lại. Đang chờ clip đã yêu cầu."
          : "Phiên Muse.ai đã mở lại. Trả lời trong cửa sổ Muse.ai để Studio tiếp tục chờ clip.");
      waitingForLogin = false;
    }
    const userCount = await safeCount(users);
    const turn = await repliesForPrompt(page, users, userCount, request);
    const replyCount = turn ? await safeCount(turn.rows) : 0;
    const clip = turn && await findNewClip(turn.rows, replyCount, turn.first, request);
    if (clip) return clip;
    const errors = await reportedErrors(page);
    if (errors.some((error) => !request.oldErrors.has(error))) {
      throw new Error("Muse.ai báo không thể tạo video hoặc tài khoản đã hết hạn mức. Xem thông báo trong cửa sổ Muse.");
    }

    if (awaitingUserAt !== undefined && userCount > awaitingUserAt) {
      awaitingUserAt = undefined;
      await report("generating", "Đã thấy phản hồi trong cửa sổ Muse.ai. Đang chờ clip.");
    }
    const idle = !await safeCount(page.locator(busyComposer));
    const reply = idle && turn && replyCount > turn.first ? await settledReplyText(turn.rows.last()) : "";
    const kind = classifyMuseReply(reply);
    const url = page.url();
    if (!kind) {
      question = undefined;
    } else if (question?.text !== reply || question.replyCount !== replyCount || question.url !== url) {
      question = { text: reply, replyCount, url, since: Date.now(), handled: false };
    } else if (turn && !question.handled && Date.now() - question.since >= 2200) {
      question.handled = true;
      if (kind === "error") {
        throw new Error("Muse.ai báo không thể tạo clip này. Xem phản hồi trong cửa sổ Muse.ai.");
      }
      const mayAnswer = kind === "creative" && !automaticallyReplied && !handedOver && userCount <= request.userCount + 1;
      const composer = mayAnswer ? await findMuseComposer(page) : undefined;
      if (composer && (await editorText(composer).catch(() => "Unavailable")).trim() === "") {
        // Confirm only a completed creative reply from this turn. Keep authorization and attachments with the user.
        if (page.url() !== url || await safeCount(page.locator(busyComposer)) || await safeCount(users) !== userCount ||
          await safeCount(turn.rows) !== replyCount || await settledReplyText(turn.rows.last()) !== reply) {
          question = undefined;
          continue;
        }
        automaticallyReplied = true;
        await report("sending", "Muse.ai hỏi thêm về cảnh. Studio đang gửi xác nhận để tiếp tục tạo.");
        const sent = await sendPrompt(page, composer, confirmMusePrompt(request.prompt), origin, signal)
          .then(() => true, () => false);
        signal.throwIfAborted();
        if (sent) {
          await report("generating", "Studio đã gửi xác nhận. Đang chờ clip từ Muse.ai.");
          continue;
        }
      }
      handedOver = true;
      awaitingUserAt = userCount;
      await report("waiting_input", "Muse.ai cần phản hồi trong cửa sổ đang mở. Sau khi bạn trả lời và Muse trả clip, Studio sẽ tiếp tục.");
    }
    await wait(1100, undefined, { signal });
  }
  if (awaitingUserAt !== undefined) throw new Error("Đã hết thời gian chờ phản hồi trong Muse.ai. Các clip đã tải vẫn được giữ trong Studio.");
  throw new Error("Studio chưa thấy clip mới trong phản hồi của prompt vừa gửi. Kiểm tra cuộc trò chuyện trên Muse.ai.");
}

async function saveMuseLink(href: string, origin: string, target: string, signal: AbortSignal) {
  if (!URL.canParse(href)) return false;
  const url = new URL(href);
  if (url.origin !== origin || !url.pathname.startsWith("/files/") || !/\.(?:mp4|mov)$/i.test(url.pathname)) return false;
  const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
  const response = await fetch(url, { signal: downloadSignal, redirect: "manual" }).catch(() => null);
  if (!response?.ok || !response.body || !/^(?:video\/|application\/octet-stream)/i.test(response.headers.get("content-type") ?? "")) {
    await response?.body?.cancel().catch(() => {});
    return false;
  }
  let bytes = 0;
  if (Number(response.headers.get("content-length")) > maxClipSize) throw new Error("Clip tải về vượt giới hạn 100 MB.");
  const checkSize = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > maxClipSize) callback(new Error("Clip tải về vượt giới hạn 100 MB."));
      else callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body as NodeReadableStream), checkSize, createWriteStream(target, { mode: 0o600 }),
    { signal: downloadSignal });
  return true;
}

async function downloadClip(page: Page, clip: ClipSource, origin: string, target: string, signal: AbortSignal, browser?: Browser) {
  signal.throwIfAborted();
  if (!isMuse(page, origin)) return false;
  const { url, kind } = clip;
  if (await saveMuseLink(url, origin, target, signal)) return true;
  if (kind === "link" && /^(?:blob:)|\.(?:mp4|mov)(?:[?#]|$)/i.test(url)
    && await saveDisplayedVideo(page, url, origin, target, signal, browser)) return true;

  // Resolve the observed URL again when the chat replaces or moves its elements.
  const current = (await mediaSources(page)).findLast((item) => item.url === url && item.kind === kind);
  const scope = current?.replySelector ? page.locator(current.replySelector) : page;
  const candidate = current?.selector ? scope.locator(current.selector).filter({ visible: true }) : undefined;
  // Never click an arbitrary matching video from an older chat response.
  const item = candidate && await safeCount(candidate) === 1 ? candidate : undefined;
  let control = kind === "link" ? item : undefined;
  if (kind === "video" && item && await safeCount(item)) {
    const menu = page.getByRole("menu").filter({ visible: true });
    const menuButton = namedAction(menu, downloadLabel).or(menu.locator('[data-testid*="download" i]:visible'));
    const menuWasOpen = await safeCount(menuButton) > 0;
    const clicked = await item.click({ button: "right", timeout: 2500 }).then(() => true, () => false);
    if (clicked && !menuWasOpen && await menuButton.first().waitFor({ state: "visible", timeout: 2200 }).then(() => true, () => false)
      && await safeCount(menuButton) === 1) control = menuButton;
    if (!control) {
      const reply = item.locator('xpath=ancestor-or-self::*[@data-message-role="assistant" or @data-role="assistant"][1]');
      if (await safeCount(reply) === 1) {
        const download = namedAction(reply, downloadLabel).filter({ visible: true });
        if (await safeCount(download) === 1) control = download;
      }
    }
  }

  if (control && await safeCount(control)) {
    let clicked = false;
    try {
      await saveBrowserDownload(page, target, signal, async () => {
        await control.click({ timeout: 3500 });
        clicked = true;
      }, browser, kind === "link" ? url : undefined);
      return true;
    } catch (error) {
      signal.throwIfAborted();
      if (clicked || await safeCount(control)) throw error;
      return false;
    }
  }
  return kind === "video" && (Boolean(current) || !url.startsWith("blob:"))
    && await saveDisplayedVideo(page, url, origin, target, signal, browser);
}

export class MuseBrowser {
  private context?: BrowserContext;
  private attached?: Browser;
  private reviewTimer?: ReturnType<typeof setTimeout>;
  private page?: Page;
  private origin = museOrigin;
  private downloadedSources = new Set<string>();

  constructor(
    private profile: string,
    private signal: AbortSignal,
    private chromeWindow?: { profileId: string; launchUrl: string },
  ) {}

  private abortBrowser = () => {
    if (this.attached) {
      // Release only this Studio tab. The approved CDP connection can be
      // reused by the next video job; it never terminates the user's Chrome.
      const attached = this.attached;
      const page = this.page;
      this.attached = undefined;
      this.page = undefined;
      void (async () => {
        await page?.close().catch(() => {});
        await releaseMuseChromeConnection(attached);
      })();
    } else void this.context?.close().catch(() => {});
  };

  reuseStudioWindow(previous: MuseBrowser) {
    if (this.chromeWindow || previous.profile !== this.profile || !previous.context?.pages().length) return;
    this.context = previous.context;
    previous.context = undefined;
  }

  keepStudioWindowOpen() {
    if (!this.context?.pages().length || this.signal.aborted) return false;
    this.signal.removeEventListener("abort", this.abortBrowser);
    return true;
  }

  private async open(report: Report) {
    if (this.page && !this.page.isClosed()) {
      // Each scene reuses the same Muse tab. Activating it here is essential:
      // Chrome/Muse may throttle a background tab after the previous download.
      this.signal.throwIfAborted();
      await activateMuseTab(this.page, this.signal);
      await report("opening", "Đã kích hoạt lại tab Muse.ai, đang chuẩn bị cảnh tiếp theo.");
      return this.page;
    }
    if (this.page) throw new Error("Cửa sổ Muse.ai đã đóng. Bấm tạo lại để tiếp tục các cảnh còn thiếu.");
    this.signal.throwIfAborted();
    const test = process.env.STUDIO_MUSE_TEST_MODE === "1";
    const fixture = test ? new URL(process.env.STUDIO_MUSE_TEST_ORIGIN ?? "") : undefined;
    if (fixture && (fixture.hostname !== "127.0.0.1" || fixture.protocol !== "http:")) {
      throw new Error("Địa chỉ kiểm thử cần chạy cục bộ.");
    }
    this.origin = fixture?.origin ?? museOrigin;
    if (this.chromeWindow) {
      await report("opening", "Đang dùng lại kết nối Chrome đã được cấp quyền nếu còn hoạt động. Chrome có thể hỏi Cho phép khi cần kết nối mới.");
      const { profileId, launchUrl } = this.chromeWindow;
      const { browser, page } = await openMuseChromeWindow(profileId, launchUrl, this.signal);
      this.attached = browser;
      this.page = page;
      this.signal.addEventListener("abort", this.abortBrowser, { once: true });
      await report("opening", "Đã xác nhận hồ sơ Chrome. Đang mở Muse.ai.");
    } else {
      await this.openStudioBrowser(report, fixture);
    }
    this.signal.throwIfAborted();
    const page = this.page!;
    await page.goto(this.origin + "/", { waitUntil: "domcontentloaded", timeout: 40_000 }).catch(() => {
      this.signal.throwIfAborted();
      throw new Error("Không mở được trang Muse.ai. Kiểm tra kết nối mạng trong cửa sổ Muse.");
    });
    await page.bringToFront();
    await report("opening", "Đang chờ ô nhập prompt trong cửa sổ Muse.ai.");
    return page;
  }

  private async prepareStudioChromium(report: Report) {
    const executablePath = chromium.executablePath();
    try {
      await access(executablePath);
      return executablePath;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new Error("Studio không truy cập được tệp Chromium.", { cause: error });
      }
    }
    await report("opening", "Đang tự tải Chromium riêng cho lần mở Muse.ai đầu tiên.");
    this.signal.throwIfAborted();
    try {
      // The child process needs the installed script on disk, outside the Next.js bundle.
      const fromStudio = createRequire(path.join(process.cwd(), "package.json"));
      const cli = path.join(path.dirname(fromStudio.resolve("playwright/package.json")), "cli.js");
      await runFile(process.execPath, [cli, "install", "chromium", "--no-shell", "--no-progress"], {
        signal: this.signal, timeout: 8 * 60_000, windowsHide: true,
      });
    } catch (error) {
      this.signal.throwIfAborted();
      throw new Error("Studio chưa tải được Chromium. Kiểm tra kết nối rồi bấm Tạo video để thử lại.", { cause: error });
    }
    return executablePath;
  }

  private async openStudioBrowser(report: Report, fixture?: URL) {
    const reuseWindow = Boolean(this.context);
    if (reuseWindow) await report("opening", "Đang mở tab Muse.ai mới trong cửa sổ Chromium của Studio.");
    else {
      const fixtureExecutable = fixture && process.env.STUDIO_MUSE_TEST_BROWSER;
      const executablePath = fixtureExecutable || await this.prepareStudioChromium(report);
      await mkdir(this.profile, { recursive: true, mode: 0o700 });
      await report("opening", "Đang mở Chromium riêng của Studio để vào Muse.ai.");
      this.signal.throwIfAborted();
      try {
        this.context = await chromium.launchPersistentContext(this.profile, {
          executablePath, headless: Boolean(fixture), acceptDownloads: true, timeout: 30_000,
          args: fixtureExecutable ? ["--single-process", "--disable-dev-shm-usage", "--no-zygote"] : undefined,
        });
      } catch (error) {
        this.signal.throwIfAborted();
        throw new Error("Studio chưa mở được Chromium riêng. Nếu cửa sổ Muse.ai đang chạy từ lượt trước, hãy đóng cửa sổ đó và thử lại.", { cause: error });
      }
    }
    this.signal.addEventListener("abort", this.abortBrowser, { once: true });
    this.signal.throwIfAborted();
    const context = this.context!;
    this.page = (reuseWindow ? undefined : context.pages()[0]) ?? await context.newPage();
  }

  async makeClip(prompt: string, files: StagedFile[], target: string, report: Report) {
    const page = await this.open(report);
    try {
      const composer = await waitForComposer(page, this.origin, report, this.signal);
      const content = await editorText(composer);
      if (content?.trim()) throw new Error("Ô chat Muse.ai đang có bản nháp. Lưu hoặc xóa bản nháp trước khi tạo clip.");
      await report("sending", files.length
        ? `Đang tải và kiểm tra ${files.length} tệp tham chiếu trên Muse.ai.`
        : "Đang gửi prompt không có tệp tham chiếu.");
      await putAttachments(page, composer, files, this.signal);
      if (files.length) await report("sending", `Muse.ai đã hiển thị đủ ${files.length} tệp tham chiếu. Đang gửi prompt.`);
      // Uploads can re-render the chat editor. Resolve it again rather than
      // sending to a stale element after all reference files were selected.
      let readyComposer: Locator | undefined;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        this.signal.throwIfAborted();
        readyComposer = await findMuseComposer(page);
        if (readyComposer) break;
        await wait(250, undefined, { signal: this.signal });
      }
      if (!readyComposer) throw new Error("Muse.ai đã thay đổi ô chat sau khi đính kèm tệp. Chưa gửi prompt để tránh mất ảnh tham chiếu.");
      const users = page.locator(userRows);
      const [media, errors, assistantCount, oldReplies, oldUsers, matchingUsers] = await Promise.all([
        mediaSources(page, false), reportedErrors(page), safeCount(page.locator(responseRows)),
        messageSelectors(page.locator(assistantRow), assistantRow), messageSelectors(users, userRows),
        safeCount(users.filter({ hasText: prompt })),
      ]);
      const request: ClipRequest = {
        prompt, baseline: new Set([...this.downloadedSources, ...media.map(({ url }) => url)]), oldErrors: new Set(errors),
        assistantCount, userCount: await safeCount(users), oldReplies: new Set(oldReplies), oldUsers: new Set(oldUsers), matchingUsers,
      };
      await sendPrompt(page, readyComposer, prompt, this.origin, this.signal);
      await report("generating", "Đã gửi prompt. Đang chờ clip mới từ Muse.ai.");
      const detected = await watchForClip(page, this.origin, request, report, this.signal);
      await report("downloading", "Đang tải clip Muse.ai về Studio.");
      if (await downloadClip(page, detected, this.origin, target, this.signal, this.attached)) {
        this.downloadedSources.add(detected.url);
        return;
      }

      await report("downloading", "Muse.ai đang cập nhật clip. Studio đang tìm lại nguồn tải.");
      const deadline = Date.now() + 12_000;
      const reply = detected.replySelector ? page.locator(detected.replySelector).filter({ visible: true }) : undefined;
      while (Date.now() < deadline && !page.isClosed()) {
        await wait(700, undefined, { signal: this.signal });
        const turn = await repliesForPrompt(page, users, await safeCount(users), request);
        const source = reply && await safeCount(reply) === 1
          ? (await mediaSources(reply)).findLast((item) => isNewSource(item, request))
          : turn && await findNewClip(turn.rows, await safeCount(turn.rows), turn.first, request);
        if (source && await downloadClip(page, source, this.origin, target, this.signal, this.attached)) {
          this.downloadedSources.add(source.url);
          return;
        }
      }
      throw new Error("Muse.ai đã hiển thị clip nhưng Studio chưa tải được. Mở clip đã tạo trong Muse.ai để tải xuống và nhập vào cảnh.");
    } catch (error) {
      this.signal.throwIfAborted();
      if (page.isClosed()) {
        throw new Error("Cửa sổ Muse.ai đã đóng. Bấm tạo lại để tiếp tục các cảnh còn thiếu.");
      }
      throw error;
    }
  }

  async close(keepForReview = false) {
    this.signal.removeEventListener("abort", this.abortBrowser);
    clearTimeout(this.reviewTimer);
    if (keepForReview && this.page && !this.page.isClosed()) {
      await this.page.bringToFront().catch(() => {});
      this.reviewTimer = setTimeout(() => { void this.close(); }, 5 * 60_000).unref();
      return;
    }
    const { context, attached, page } = this;
    this.context = undefined;
    this.attached = undefined;
    this.page = undefined;
    if (attached) {
      await page?.close().catch(() => {});
      await releaseMuseChromeConnection(attached);
    } else await context?.close().catch(() => {});
  }
}

// Muse DOM compatibility helpers (kept in this file to limit changed files).
// Keep Muse DOM assumptions in one place. A website update may change these
// selectors; prefer accessible roles and scoped controls before generic CSS.

const composerSelectors = [
  composerRoot + ' [data-lexical-editor="true"]:visible',
  composerRoot + " textarea:visible",
  composerRoot + ' [contenteditable="true"]:visible',
  '[data-testid*="composer" i] textarea:visible',
  '[data-testid*="composer" i] [contenteditable="true"]:visible',
  'main [contenteditable="true"][role="textbox"]:visible',
  '[contenteditable="true"][role="textbox"]:visible',
  '[contenteditable="true"][data-lexical-editor="true"]:visible',
  'textarea:visible',
  '[contenteditable="true"][aria-placeholder]:visible',
  '[contenteditable="true"][data-placeholder]:visible',
  '[contenteditable="true"]:visible',
];

const actionTestIds = {
  send: '[data-testid*="composer-send" i], [data-testid*="send-button" i], [data-testid*="submit-button" i]',
  attach: '[data-testid*="composer-attach" i], [data-testid*="attach-button" i], [data-testid*="upload-button" i]',
} as const;

const actionAttributes = {
  send: 'button[aria-label*="send" i], button[title*="send" i], button[aria-label*="gửi" i]',
  attach: 'button[aria-label*="attach" i], button[title*="attach" i], button[aria-label*="upload" i], button[title*="upload" i], button[aria-label*="đính kèm" i]',
} as const;

/** Returns only unambiguous elements. Never pick .first() for an action. */
async function uniqueLocator<T extends { count(): Promise<number> }>(candidates: T[]): Promise<T | undefined> {
  for (const candidate of candidates) {
    try {
      if (await candidate.count() === 1) return candidate;
    } catch {
      // A detached/replaced Muse element should not block other strategies.
    }
  }
  return undefined;
}

function namedAction(scope: Page | Locator, name: RegExp) {
  return scope.getByRole("button", { name }).or(scope.getByRole("link", { name })).or(scope.getByRole("menuitem", { name }))
    .filter({ visible: true });
}

async function findMuseComposer(page: Page): Promise<Locator | undefined> {
  // Prefer actual editable elements to a role=textbox wrapper around an editor.
  const scoped = await uniqueLocator(composerSelectors.slice(0, 3).map((selector) =>
    page.locator(selector).filter({ visible: true })));
  if (scoped) return scoped;
  const root = page.locator(composerRoot);
  if (await uniqueLocator([root])) {
    const textbox = root.getByRole("textbox").filter({ visible: true });
    const found = await uniqueLocator([textbox]);
    if (found) return found;
  }
  return uniqueLocator(composerSelectors.slice(3).map((selector) => page.locator(selector).filter({ visible: true })));
}

/** Limit data-testid / type=submit fallback to the editor's composer or form. */
async function findMuseComposerAction(
  page: Page, editor: Locator, action: "send" | "attach", label: RegExp,
): Promise<Locator | undefined> {
  const root = page.locator(composerRoot);
  const form = editor.locator("xpath=ancestor::form[1]");
  const scopes: Locator[] = [];
  if (await uniqueLocator([root])) scopes.push(root);
  if (await uniqueLocator([form])) scopes.push(form);

  for (const scope of scopes) {
    const found = await uniqueLocator([
      namedAction(scope, label),
      scope.locator(actionTestIds[action]).filter({ visible: true }),
      scope.locator(actionAttributes[action]).filter({ visible: true }),
      ...(action === "send" ? [scope.locator('button[type="submit"]:visible')] : []),
    ]);
    if (found) return found;
  }
  // A globally named button is safe only when there is exactly one match.
  return uniqueLocator([namedAction(page, label)]);
}
