/**
 * Chrome writes the CDP port on the first line and the full browser WebSocket
 * path (including its session identifier) on the second line.
 * Never guess the browser path: /devtools/browser on its own is not an endpoint.
 */
export function parseChromeDebugEndpoint(contents: string): string {
  const [portText, browserPath] = contents.split(/\r?\n/).map((line) => line.trim());
  const port = Number(portText);
  if (!/^[0-9]{1,5}$/.test(portText ?? "") || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Cổng DevTools của Chrome không hợp lệ.");
  }
  if (!browserPath || !/^\/devtools\/browser\/[a-zA-Z0-9._-]+$/.test(browserPath)) {
    throw new Error("Đường dẫn DevTools của Chrome không hợp lệ.");
  }
  return `ws://127.0.0.1:${port}${browserPath}`;
}
