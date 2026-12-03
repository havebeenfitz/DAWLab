import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { onSyncStatus } from "@/components/Sharing/hub";

/**
 * A sync renamed the project on screen, or its folder: stay on it. A new name
 * reopens the page under that name; a renamed folder reloads the project so
 * its path is fresh.
 */
export function useFollowRename(projectName: string | undefined, projectId: string | undefined, onFolderRenamed: () => void) {
  const location = useLocation();
  const navigate = useNavigate();
  const folderRenamed = useRef(onFolderRenamed);
  folderRenamed.current = onFolderRenamed;
  useEffect(() => onSyncStatus((s) => {
    if (!projectName) return;
    const renamed = s.result?.renamedProjects?.find((r) => r.from === projectName);
    if (renamed && projectId) {
      navigate(`/history/${projectId}`, { replace: true, state: { ...location.state, projectName: renamed.to } });
      return;
    }
    if (s.result?.renamedFolders?.some((f) => f.project === projectName)) folderRenamed.current();
  }), [projectName, projectId, location.state, navigate]);
}
