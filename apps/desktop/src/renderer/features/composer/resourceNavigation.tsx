import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useState,
} from "react";
import type { ReactNode } from "react";
import type { ComposerResourceTargetRequest } from "@shared/composer/composerResources";
import { openSkillFile } from "@renderer/features/projectTools/skillFileNavigation";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import "./resource-navigation.css";

type Navigate = (target: "computer" | "theme" | ComposerResourceTargetRequest) => void;
const ResourceNavigation = createContext<Navigate>(() => {});

export function useResourceNavigation(): Navigate {
  return useContext(ResourceNavigation);
}

export function ResourceNavigationProvider({
  children,
  workspacePath,
  onComputer,
  onTheme,
  onPlugin,
}: {
  children: ReactNode;
  workspacePath?: string;
  onComputer: () => void;
  onTheme?: () => void;
  onPlugin: (pluginId: string) => void;
}) {
  const [selection, setSelection] = useState<{
    request: ComposerResourceTargetRequest;
    opener?: HTMLElement;
  }>();
  const [failed, setFailed] = useState(false);
  const openPlugin = useEffectEvent(onPlugin);

  useLayoutEffect(() => {
    setSelection(undefined);
    setFailed(false);
  }, [workspacePath]);

  useEffect(() => {
    if (!selection || selection.request.workspacePath !== workspacePath) return;
    let active = true;
    const { request, opener } = selection;
    async function load() {
      try {
        const rpc = await getDesktopRpc();
        if (!active) return;
        const target = await rpc.request.readComposerResourceTarget(request, {
          maxRequestTime: 16_000,
        });
        if (!active) return;
        if (target.kind === "skill") {
          setFailed(
            !openSkillFile(workspacePath, target.name, target.markdown, request.handle, opener),
          );
        } else {
          openPlugin(target.pluginId);
        }
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) setSelection(undefined);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [selection, workspacePath]);

  const navigate: Navigate = (target) => {
    setFailed(false);
    if (target === "theme") {
      setSelection(undefined);
      onTheme?.();
    } else if (target === "computer") {
      setSelection(undefined);
      onComputer();
    } else if (target.workspacePath === workspacePath) {
      const opener = document.activeElement;
      setSelection({ request: target, opener: opener instanceof HTMLElement ? opener : undefined });
    }
  };
  return (
    <ResourceNavigation.Provider value={navigate}>
      {children}
      {selection && (
        <div className="resource-navigation-status">
          <LoadingSkeleton scene="source" label="正在读取资源" />
        </div>
      )}
      {failed && (
        <Notification type="error" onClose={() => setFailed(false)}>
          无法打开此资源，请重新选择。
        </Notification>
      )}
    </ResourceNavigation.Provider>
  );
}
