"use client";

import { hashKey, useQuery } from "@tanstack/react-query";
import type { Page } from "./http";
import { nativeGet, ORGANIZATION } from "./native";
import type { SessionListParams } from "./queries";
import { tabWorkspace } from "./tenancy";
import type { Session } from "./types";

export type SessionCreator = { id: string; name: string; type: string };
export type DirectorySession = Session & { created_by: SessionCreator | null };

export function useSessionDirectory(
  params: SessionListParams & { creator?: string; id?: string },
  enabled: boolean,
) {
  const space = tabWorkspace();
  const { page, ...filters } = params;
  const scope = ["sessions", "directory", space, filters];
  return useQuery<Page<DirectorySession>>({
    queryKey: [...scope, page],
    enabled,
    placeholderData: (previous, query) =>
      query && hashKey(query.queryKey.slice(0, -1)) === hashKey(scope)
        ? previous
        : undefined,
    queryFn: ({ signal }) =>
      nativeGet<Page<DirectorySession>>(
        ORGANIZATION + "/workspaces/" + space + "/sessions",
        { limit: 20, ...params },
        signal,
      ),
  });
}

export function useSessionCreators() {
  const space = tabWorkspace();
  return useQuery({
    queryKey: ["sessions", "creators", space],
    queryFn: ({ signal }) =>
      nativeGet<{ data: SessionCreator[] }>(
        ORGANIZATION + "/workspaces/" + space + "/session_creators",
        undefined,
        signal,
      ),
  });
}
