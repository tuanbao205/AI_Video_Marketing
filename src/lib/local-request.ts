export function isLocal(request: Request, write = false) {
  const host = request.headers.get("host") ?? "";
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host)) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (origin && origin !== "http://" + host && origin !== "https://" + host) return false;
  return !write || request.headers.get("x-studio-local") === "1";
}
