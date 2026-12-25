"use client";

import { createContext, useContext } from "react";
import type { ModelsOverview } from "@/app/api/models/route";

/** Providers, models and quota, shared by the shell and every page. */
export interface Workspace {
  /** False for visitors to a hosted server, who can look but not change. */
  owner: boolean;
  overview: ModelsOverview | null;
  error: string | null;
  reload: () => Promise<void>;
  setOverview: (overview: ModelsOverview) => void;
}

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace must be used inside the dashboard");
  return value;
}
