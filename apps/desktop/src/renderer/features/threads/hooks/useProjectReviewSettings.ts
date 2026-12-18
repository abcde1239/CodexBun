import { useLayoutEffect, useState } from "react";
import type { ProjectReviewSettings } from "@shared/workspace/projectReview";
import {
  readProjectReviewSettings,
  subscribeProjectReviewSettings,
} from "@renderer/services/conversations/projectReview";

export function useProjectReviewSettings(workspacePath?: string, retry = 0) {
  const [loaded, setLoaded] = useState<{
    path: string;
    settings?: ProjectReviewSettings;
    failed?: true;
  }>();
  useLayoutEffect(() => {
    if (!workspacePath) return;
    const path = workspacePath;
    let sequence = 0;
    function publish(settings: ProjectReviewSettings) {
      if (settings.workspacePath !== path) throw new Error("项目已切换。");
      setLoaded({ path, settings });
    }
    async function refresh() {
      const id = ++sequence;
      try {
        const settings = await readProjectReviewSettings(path);
        if (sequence === id) publish(settings);
      } catch {
        if (sequence === id) setLoaded({ path, failed: true });
      }
    }
    setLoaded(undefined);
    const unsubscribe = subscribeProjectReviewSettings((settings) => {
      if (settings.workspacePath !== path) return;
      sequence++;
      publish(settings);
    });
    window.addEventListener("focus", refresh);
    void refresh();
    return () => {
      sequence++;
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, [workspacePath, retry]);
  return loaded?.path === workspacePath ? loaded : undefined;
}
