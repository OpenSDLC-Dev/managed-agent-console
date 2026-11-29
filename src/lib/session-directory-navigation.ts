import { surfacePaths } from "./routes";

// A detail link carries only directory query parameters. The return path
// always belongs to the workspace rendering the breadcrumb.
const listKeys = new Set([
  "status",
  "order",
  "page",
  "created",
  "creator",
  "agent",
  "deployment",
  "id",
]);

export function sessionListQuery(params: URLSearchParams) {
  return new URLSearchParams(
    [...params].filter(([key]) => listKeys.has(key)),
  ).toString();
}

export function sessionDetailHref(id: string, listQuery = "") {
  const path = surfacePaths.sessions + "/" + encodeURIComponent(id);
  return listQuery
    ? path + "?" + new URLSearchParams({ from_sessions: listQuery })
    : path;
}

export function sessionListHref(from: string | null) {
  const search = sessionListQuery(new URLSearchParams(from ?? ""));
  return surfacePaths.sessions + (search ? "?" + search : "");
}
