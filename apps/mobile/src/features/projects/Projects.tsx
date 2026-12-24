import { PageTransition } from "../../shared/ui/MotionPreferences";
import { ActivitySheet } from "../activity/ActivitySheet";
import { activityRows } from "../activity/activityRows";
import type { DevicePermissions, Binding } from "@codexbun/mobile-protocol/pairing";
import type {
  ChatProject,
  ChatOptions,
  ChatCatalog,
  MobileChatAttachment,
} from "@codexbun/mobile-protocol/chats";
import {
  loadSnapshot,
  loadPermission,
  savePermission,
  effectivePermission,
  type PermissionPreference,
  saveSnapshot,
  forgetSnapshot,
  type StartupSnapshot,
} from "../../infrastructure/storage/startupSnapshot";
import { creationIntent } from "../../infrastructure/storage/creationIntent";
import { request, RequestError } from "../../infrastructure/relay/request";
import { createChatCache, directoryFreshness } from "../../infrastructure/storage/chatCache";
import { ThreadOptions } from "../conversation/ThreadControls";
import { Action, Header, usePalette } from "../../shared/ui/Controls";
import { DirectoryList, type DirectoryReadStatus } from "../directory/DirectoryList";
import { computerPrompt } from "../composer/composerEdit";
import { type ComposerAttachmentAccess } from "../composer/Composer";
import { type DraftReference } from "../resources/ResourceMention";
import { refreshWhileVisible } from "../../shared/refreshWhileVisible";
import { createThreadDrafts } from "../composer/threadDrafts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Keyboard, TextInput, Text, View } from "react-native";
import {
  isChatSubmission,
  MobileCreationError,
  type MobileCreateResult,
} from "@codexbun/mobile-protocol/chats";
import { projectsMessages } from "../../shared/messages/projects";
import { Thread } from "../conversation/Thread";
import { NewThreadDraft } from "../conversation/NewThreadDraft";
import { navigationStyles } from "../conversation/navigationStyles";
import { useRefresh } from "../conversation/useRefresh";
export function Projects({
  connected,
  binding,
  devicePermissions,
  active,
  visible,
  follow,
  responseNotifications,
  settings,
}: {
  connected: boolean;
  binding: Binding;
  devicePermissions?: DevicePermissions;
  active: boolean;
  visible: boolean;
  follow: boolean;
  responseNotifications: boolean;
  settings: () => void;
}) {
  const c = usePalette();
  const [projects, list] = useState<ChatProject[]>([]),
    [project, choose] = useState(""),
    [note, say] = useState("");
  const [{ id: thread, recentlyCreated }, selectThread] = useState<{
    id: string;
    recentlyCreated: boolean;
  }>({
    id: "",
    recentlyCreated: false,
  });
  const open = useCallback((id: string, created = false) => {
    selectThread((current) =>
      current.id === id && current.recentlyCreated === created
        ? current
        : { id, recentlyCreated: created },
    );
  }, []);
  const [directoryRefreshing, setDirectoryRefreshing] = useState(false);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [projectIndexStatus, setProjectIndexStatus] = useState<DirectoryReadStatus>();
  const [directoryStatus, setDirectoryStatus] = useState<{
    project: string;
    status: DirectoryReadStatus;
  }>();
  const verifiedDirectories = useRef(new Map<string, ChatProject["threads"]>());
  const { revision: refresh, manual: refreshDirectory, invalidate } = useRefresh();
  const [directory, showDirectory] = useState(false);
  const [recoverDirectory, setRecoverDirectory] = useState(false);
  const paused = devicePermissions?.readProjects === false;
  const readingDirectory =
    active && visible && !paused && (!thread || directory || recoverDirectory);
  const {
    revision: modelRevision,
    manual: refreshModels,
    invalidate: invalidateModels,
  } = useRefresh();
  const lastDirectoryRevision = useRef(0);
  const lastDirectoryConnection = useRef(false);
  const cache = useMemo(() => createChatCache(binding), [binding]);
  const drafts = useMemo(createThreadDrafts, [cache]);
  const [preference, setPreference] = useState<PermissionPreference>();
  const [permissionError, setPermissionError] = useState("");
  const [savingPermission, setSavingPermission] = useState(false);
  const permissionLock = useRef(false);
  useEffect(() => {
    let live = true;
    void loadPermission(binding).then(
      (mode) => {
        if (live) setPreference(mode);
      },
      () => {
        if (live) {
          setPreference("read-only");
          setPermissionError(projectsMessages.permissionReadFailed);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [binding]);
  async function choosePermission(next: PermissionPreference) {
    if (permissionLock.current) return;
    permissionLock.current = true;
    setSavingPermission(true);
    try {
      await savePermission(binding, next);
      setPreference(next);
      setPermissionError("");
    } catch {
      setPermissionError(projectsMessages.permissionSaveFailed);
    } finally {
      permissionLock.current = false;
      setSavingPermission(false);
    }
  }
  const [directoryPermissions, setDirectoryPermissions] = useState<DevicePermissions>();
  const permissions = devicePermissions ?? directoryPermissions;
  const [legacyGrants, setLegacyGrants] = useState<Pick<ChatCatalog, "allowFull" | "otherModes">>();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [newThread, setNewThread] = useState(false);
  const [createError, setCreateError] = useState("");
  const createLock = useRef(false);
  useEffect(() => {
    setNewThread(false);
    setEditingName(false);
    setName("");
    setCreateError("");
  }, [project]);
  async function create() {
    if (!active || createLock.current || !name.trim() || !permissions?.createProject) return;
    createLock.current = true;
    setCreating(true);
    setCreateError("");
    const intent = creationIntent(binding, "", name.trim());
    let op: string | undefined;
    try {
      op = await intent.prepare();
      const result = await request<MobileCreateResult>(binding, "/v1/projects", {
        name: name.trim(),
        op,
      });
      await intent.confirm(op);
      if (result.project) {
        cache.invalidateProjects();
        const created = result.project;
        list((rows) =>
          rows.some((row) => row.id === created.id) ? rows : [...rows, { ...created, threads: [] }],
        );
        choose(created.id);
      }
      setEditingName(false);
      setName("");
      invalidate();
    } catch (e) {
      if (op && e instanceof MobileCreationError) await intent.confirm(op).catch(() => {});
      setCreateError(
        e instanceof MobileCreationError
          ? {
              "invalid-name": projectsMessages.invalidProjectName,
              "project-exists": projectsMessages.projectExists,
              "not-started": projectsMessages.creationNotStarted,
            }[e.reason]
          : e instanceof RequestError && e.status === 403
            ? projectsMessages.projectCreationDenied
            : projectsMessages.creationUnconfirmed,
      );
    } finally {
      createLock.current = false;
      setCreating(false);
    }
  }
  async function sendFirstMessage(
    text: string,
    references: DraftReference[],
    options: ChatOptions,
    attachments: MobileChatAttachment[],
  ) {
    if (!active || !project || !permissions?.createThread || createLock.current) return;
    if (!isChatSubmission(computerPrompt(text, references), { attachments })) {
      setCreateError(projectsMessages.firstMessageTooLong);
      return;
    }
    createLock.current = true;
    setCreating(true);
    setCreateError("");
    const title = text
      .trim()
      .split(/[\r\n\u2028\u2029]/u, 1)[0]
      .replace(/[\p{Cc}]/gu, " ")
      .trim();
    // The legacy create request limits title length in UTF-16 code units.
    let name = "";
    for (const part of title) {
      if (name.length + part.length > 48) break;
      name += part;
    }
    // Keep the title written to the desktop independent of the interface locale.
    name = name.trimEnd() || "新会话";
    const intent = creationIntent(binding, project, name, text);
    let op: string | undefined;
    try {
      op = await intent.prepare();
      const result = await request<MobileCreateResult>(
        binding,
        "/v1/projects/" + project + "/threads",
        { name, op },
      );
      const created = result.thread;
      if (!created?.id) throw new Error("Missing thread receipt");
      await intent.confirm(op);
      cache.invalidateThreads(project);
      cache.preferences.set(created.id, options);
      drafts.thread(project, created.id).update((state) => ({
        ...state,
        firstRevision: state.draft.revision + 1,
        draft: {
          ...state.draft,
          text,
          references,
          attachments,
          revision: state.draft.revision + 1,
        },
      }));
      list((rows) =>
        rows.map((row) =>
          row.id === project
            ? { ...row, threads: [created, ...row.threads.filter((t) => t.id !== created.id)] }
            : row,
        ),
      );
      setNewThread(false);
      selectThread({ id: created.id, recentlyCreated: true });
    } catch (e) {
      if (op && e instanceof MobileCreationError) await intent.confirm(op).catch(() => {});
      setCreateError(
        e instanceof RequestError && e.status === 403
          ? projectsMessages.threadCreationDenied
          : projectsMessages.threadCreationUnconfirmed,
      );
    } finally {
      createLock.current = false;
      setCreating(false);
    }
  }
  const snapshot = useRef<StartupSnapshot>({});
  const restored = useMemo(() => loadSnapshot(binding), [binding]);
  useEffect(() => {
    let live = true;
    void restored.then((value) => {
      if (live) snapshot.current = { ...value, ...snapshot.current };
    });
    return () => {
      live = false;
    };
  }, [restored]);
  const [catalog, setCatalog] = useState<ChatCatalog>();
  const [attachmentAccess, setAttachmentAccess] = useState<ComposerAttachmentAccess>("checking");
  const fullGrant = devicePermissions?.allowFull;
  const otherModesGrant = devicePermissions?.otherModes;
  const grants = devicePermissions
    ? {
        allowFull: fullGrant === true && catalog?.allowFull === true,
        otherModes: otherModesGrant === true && catalog?.otherModes !== false,
      }
    : legacyGrants;
  const [catalogError, setCatalogError] = useState("");
  const lastCatalogRead = useRef({
    connected: false,
    modelRevision: 0,
    fullGrant,
    otherModesGrant,
  });
  useEffect(
    () => () => {
      cache.clear();
      drafts.clear();
    },
    [cache, drafts],
  );
  useEffect(() => {
    if (paused) {
      cache.clear();
      verifiedDirectories.current.clear();
      setProjectIndexStatus(undefined);
      setDirectoryStatus(undefined);
      setCatalog(undefined);
      setAttachmentAccess("checking");
      setDirectoryPermissions(undefined);
      setLegacyGrants(undefined);
      list([]);
      snapshot.current = {};
      void forgetSnapshot(binding);
      setDirectoryLoading(true);
      setRecoverDirectory(true);
    }
  }, [binding, cache, open, paused]);
  useEffect(() => {
    const previous = lastCatalogRead.current;
    lastCatalogRead.current = { connected, modelRevision, fullGrant, otherModesGrant };
    if (!active || paused || (!visible && !connected)) return;
    let live = true;
    const fresh =
      (connected && !previous.connected) ||
      modelRevision !== previous.modelRevision ||
      fullGrant !== previous.fullGrant ||
      otherModesGrant !== previous.otherModesGrant;
    setAttachmentAccess((current) => (current === "available" ? current : "checking"));
    cache
      .catalog(fresh ? 0 : 60000)
      .then((value) => {
        if (live) {
          setCatalog(value);
          setAttachmentAccess(value.attachments === true ? "available" : "unsupported");
          setLegacyGrants(value);
          setCatalogError("");
          void restored.then(() => {
            if (live) {
              snapshot.current = { ...snapshot.current, models: value.models };
              void saveSnapshot(binding, snapshot.current);
            }
          });
        }
      })
      .catch((e) => {
        if (!live) return;
        const status = e instanceof RequestError ? e.status : undefined;
        if (status === 401 || status === 403) {
          setCatalog(undefined);
          setLegacyGrants(undefined);
        }
        setAttachmentAccess(
          status === 401 || status === 403
            ? "denied"
            : status === 404 || status === 405
              ? "unsupported"
              : "unreachable",
        );
        setCatalogError(projectsMessages.modelCatalogRetry);
      });
    return () => {
      live = false;
    };
  }, [
    active,
    visible,
    connected,
    cache,
    modelRevision,
    binding,
    restored,
    fullGrant,
    otherModesGrant,
    paused,
  ]);
  useEffect(() => {
    if (!active || !connected || paused) return;
    void cache.warmResources();
  }, [active, connected, cache, paused]);
  const back = useCallback(() => {
    if (createLock.current) return true;
    if (newThread) {
      setNewThread(false);
      setCreateError("");
    } else if (thread) open("");
    else if (project) choose("");
    else return false;
    return true;
  }, [newThread, thread, project, open]);
  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", back);
    return () => sub.remove();
  }, [visible, back]);
  useEffect(() => {
    if (!readingDirectory) {
      setDirectoryRefreshing(false);
      return;
    }
    let live = true;
    const force = refresh !== lastDirectoryRevision.current;
    const reconnected = connected && !lastDirectoryConnection.current;
    lastDirectoryConnection.current = connected;
    lastDirectoryRevision.current = refresh;
    setDirectoryRefreshing(force);
    const load = async (initial: boolean) => {
      const fresh = !initial || force || reconnected;
      const cachedDirectory =
        verifiedDirectories.current.get(project) ?? cache.cachedThreads(project);
      setDirectoryLoading(project ? cachedDirectory === undefined || force : true);
      let denied = false;
      let removedProject = false;
      function authFailure(error: unknown) {
        if (!live || denied) return denied;
        if (!(error instanceof RequestError) || ![401, 403].includes(error.status)) return false;
        denied = true;
        setDirectoryPermissions(undefined);
        setLegacyGrants(undefined);
        verifiedDirectories.current.clear();
        setProjectIndexStatus(undefined);
        setDirectoryStatus(undefined);
        setEditingName(false);
        cache.clear();
        setCatalog(undefined);
        snapshot.current = {};
        void forgetSnapshot(binding);
        list([]);
        open("");
        choose("");
        say(projectsMessages.sharingUnavailable);
        return true;
      }
      const index = cache.projects(fresh ? 0 : directoryFreshness);
      const indexUpdate = index.then(
        (value) => {
          if (!live || denied) return;
          setProjectIndexStatus("ready");
          setDirectoryPermissions(value.permissions);
          if (value.permissions) setLegacyGrants(value.permissions);
          const ids = new Set(value.projects.map(({ id }) => id));
          for (const [id, entries] of verifiedDirectories.current) {
            if (!ids.has(id)) {
              cache.forgetHistory(entries);
              cache.invalidateThreads(id);
              verifiedDirectories.current.delete(id);
            }
          }
          list(
            value.projects.map((row) => {
              const entries =
                verifiedDirectories.current.get(row.id) ?? cache.cachedThreads(row.id);
              if (entries) verifiedDirectories.current.set(row.id, entries);
              return { ...row, threads: entries ?? row.threads };
            }),
          );
          if (project && !ids.has(project)) {
            removedProject = true;
            choose("");
            open("");
            say(projectsMessages.projectNotShared);
          } else if (!project) {
            say("");
          }
          void restored.then(() => {
            if (!live || denied) return;
            const seed = snapshot.current;
            if (seed.models?.length)
              setCatalog((previous) => previous ?? { models: seed.models!, allowFull: false });
            if (connected) void cache.warmDirectories(value.projects, seed);
          });
        },
        (error: unknown) => {
          if (!live || authFailure(error)) return;
          setProjectIndexStatus((previous) =>
            previous === "ready" || previous === "failed-with-cache"
              ? "failed-with-cache"
              : "failed-without-cache",
          );
          if (!project) say("");
          throw error;
        },
      );
      const updateProject = async () => {
        if (!project) return;
        try {
          const entries = await cache
            .threads(project, fresh || directory ? 0 : directoryFreshness)
            .catch(async (error: unknown) => {
              if (!(error instanceof RequestError) || ![404, 405].includes(error.status))
                throw error;
              const owner =
                cache.cachedProject(project) ??
                (await index).projects.find(({ id }) => id === project);
              if (!live || denied || !owner) throw error;
              if (error.status === 405 || owner.threads.length) return owner.threads;
              // A host restart can discard the directory mapping before a concurrent index read restores it.
              if (reconnected) {
                await index;
                if (live && !denied) return cache.threads(project, 0);
              }
              throw error;
            });
          if (!live || denied || removedProject) return;
          const removed = (cachedDirectory ?? []).filter(
            ({ id }) => !entries.some((entry) => entry.id === id),
          );
          cache.forgetHistory(removed);
          verifiedDirectories.current.set(project, entries);
          list((rows) =>
            rows.map((row) => (row.id === project ? { ...row, threads: entries } : row)),
          );
          setDirectoryStatus({ project, status: "ready" });
          say("");
          if (!directory && connected)
            void cache.warmProjectHistory(entries, () => live && !denied);
        } catch (error) {
          if (!live || authFailure(error)) return;
          const missing = error instanceof RequestError && error.status === 404;
          if (missing) {
            cache.forgetHistory(cachedDirectory ?? []);
            verifiedDirectories.current.delete(project);
            list((rows) => rows.map((row) => (row.id === project ? { ...row, threads: [] } : row)));
          }
          setDirectoryStatus({
            project,
            status:
              missing || cachedDirectory === undefined
                ? "failed-without-cache"
                : "failed-with-cache",
          });
          if (missing && !directory) open("");
          throw error;
        } finally {
          if (live) setDirectoryLoading(false);
        }
      };
      try {
        const results = await Promise.allSettled([indexUpdate, updateProject()]);
        if (results.some((result) => result.status === "rejected"))
          throw new Error("Directory refresh failed");
        if (live && !denied) setRecoverDirectory(false);
      } finally {
        if (live && initial) setDirectoryRefreshing(false);
        if (live && !project) setDirectoryLoading(false);
      }
    };
    const stop = refreshWhileVisible(load, directoryFreshness);
    return () => {
      live = false;
      stop();
    };
  }, [readingDirectory, directory, connected, binding, cache, project, refresh, restored, open]);
  const p = projects.find((p) => p.id === project),
    t = p?.threads.find((t) => t.id === thread);
  useEffect(() => {
    if (!active || !p || !t) return;
    const previous = snapshot.current;
    const next = {
      ...previous,
      project: p.id,
      thread: t.id,
      threads:
        verifiedDirectories.current.get(p.id)?.slice(0, 6) ??
        (previous.project === p.id ? previous.threads : undefined),
    };
    if (JSON.stringify(next) === JSON.stringify(snapshot.current)) return;
    snapshot.current = next;
    void saveSnapshot(binding, next);
  }, [active, binding, p, t]);
  const currentDirectoryStatus = p
    ? directoryStatus?.project === p.id
      ? directoryStatus.status
      : undefined
    : projectIndexStatus;
  const activities = useMemo(() => activityRows(projects), [projects]);
  const directoryRows = p ? p.threads : projects;
  const canCreate = p ? permissions?.createThread : permissions?.createProject;
  const startCreation = () => {
    Keyboard.dismiss();
    if (p) setNewThread(true);
    else setEditingName(true);
  };
  if (paused) {
    return (
      <View style={{ flex: 1, backgroundColor: c.page }}>
        <Header title="CodexBun" settings={settings} />
        <Text accessibilityLiveRegion="polite" style={{ color: c.soft, padding: 24 }}>
          {projectsMessages.sharingPaused}
        </Text>
      </View>
    );
  }
  return (
    <PageTransition
      route={JSON.stringify([project, thread, newThread])}
      style={{ flex: 1, backgroundColor: c.page }}
    >
      {newThread && p ? (
        <NewThreadDraft
          key={p.id}
          project={p.name}
          back={back}
          cache={cache}
          attachmentAccess={
            permissions?.createThread === false
              ? "denied"
              : !permissions?.createThread || !preference || savingPermission
                ? "checking"
                : attachmentAccess
          }
          retryAttachmentAccess={refreshModels}
          active={
            active && visible && !!permissions?.createThread && !!preference && !savingPermission
          }
          creating={creating}
          error={createError}
          send={sendFirstMessage}
          computerAllowed={!!permissions?.createThread}
          controls={(options, change, render) => (
            <ThreadOptions
              grants={grants}
              preference={preference ?? "read-only"}
              permissionMode={effectivePermission(preference ?? "read-only", undefined, grants)}
              permissionError={permissionError}
              permissionPending={savingPermission || !preference}
              choosePermission={choosePermission}
              value={options}
              disabled={creating}
              catalog={catalog}
              error={catalogError}
              retry={refreshModels}
              change={change}
            >
              {render}
            </ThreadOptions>
          )}
        />
      ) : thread && p ? (
        <Thread
          grants={grants}
          preference={preference}
          permissionPending={savingPermission || !preference}
          permissionError={permissionError}
          choosePermission={choosePermission}
          canApprove={!!permissions?.approveRequests && visible}
          canReadProjects={permissions?.readProjects !== false}
          cache={cache}
          drafts={drafts}
          catalog={catalog}
          attachmentAccess={attachmentAccess}
          catalogError={catalogError}
          retryCatalog={refreshModels}
          invalidateCatalog={invalidateModels}
          follow={follow}
          responseNotifications={responseNotifications}
          key={JSON.stringify([p.id, thread])}
          projectId={p.id}
          id={thread}
          title={t?.name}
          visible={visible}
          directory={directory}
          showDirectory={showDirectory}
          projectName={p.name}
          b={binding}
          active={active}
          connected={connected}
          back={back}
          settings={settings}
          siblings={p.threads}
          directoryLoading={readingDirectory && directoryLoading}
          directoryReadStatus={
            directoryStatus?.project === p.id ? directoryStatus.status : undefined
          }
          retryDirectory={refreshDirectory}
          recentlyCreated={recentlyCreated}
          selectThread={open}
          allProjects={() => {
            showDirectory(false);
            open("");
            choose("");
          }}
        />
      ) : (
        <>
          <Header
            title={p ? p.name : "CodexBun"}
            back={project ? back : undefined}
            settings={settings}
            refresh={refreshDirectory}
            refreshBusy={directoryRefreshing}
            activity={
              visible &&
              active &&
              connected &&
              !editingName &&
              activities.length > 0 &&
              projectIndexStatus === "ready" ? (
                <ActivitySheet
                  key={project}
                  rows={activities}
                  refresh={refreshDirectory}
                  resolve={async (row) => {
                    const threads = await cache.threads(row.project, 0);
                    if (!threads.some((t) => t.id === row.id)) return false;
                    return true;
                  }}
                  visit={(row) => {
                    const threads = cache.cachedThreads(row.project);
                    if (!threads?.some((t) => t.id === row.id)) return;
                    verifiedDirectories.current.set(row.project, threads);
                    list((old) => old.map((p) => (p.id === row.project ? { ...p, threads } : p)));
                    choose(row.project);
                    open(row.id);
                  }}
                />
              ) : undefined
            }
          />
          <DirectoryList
            key={p?.id ?? "projects"}
            project={!p}
            rows={directoryRows}
            loading={active && directoryLoading && !createError}
            readStatus={currentDirectoryStatus}
            emptyDetail={
              p
                ? canCreate
                  ? projectsMessages.createThreadHint
                  : projectsMessages.openDesktopThreadHint
                : canCreate
                  ? projectsMessages.createProjectHint
                  : projectsMessages.shareProjectHint
            }
            onRetry={refreshDirectory}
            notice={createError || note}
            onSelect={(id) => {
              if (createLock.current) return;
              Keyboard.dismiss();
              if (p) open(id);
              else {
                const cached = cache.cachedThreads(id) ?? verifiedDirectories.current.get(id);
                say("");
                setDirectoryStatus(
                  cached === undefined ? undefined : { project: id, status: "ready" },
                );
                setDirectoryLoading(cached === undefined);
                if (cached)
                  list((rows) =>
                    rows.map((row) => (row.id === id ? { ...row, threads: cached } : row)),
                  );
                choose(id);
              }
            }}
            heading={
              <View style={navigationStyles.heading}>
                <View style={navigationStyles.headingText}>
                  <Text
                    accessibilityRole="header"
                    style={[navigationStyles.title, { color: c.ink }]}
                  >
                    {p ? projectsMessages.thread : projectsMessages.project}
                  </Text>
                  {currentDirectoryStatus === "ready" &&
                    (!directoryLoading || directoryRows.length > 0) && (
                      <Text style={[navigationStyles.count, { color: c.soft }]}>
                        {p
                          ? projectsMessages.threadCount(directoryRows.length)
                          : projectsMessages.projectCount(directoryRows.length)}
                      </Text>
                    )}
                </View>
                {!editingName && canCreate && (
                  <Action
                    label={p ? projectsMessages.createThread : projectsMessages.createProject}
                    icon={p ? "compose" : "add"}
                    onPress={startCreation}
                  />
                )}
              </View>
            }
            form={
              editingName &&
              permissions?.createProject && (
                <View style={{ backgroundColor: c.fill, borderRadius: 16, padding: 14, gap: 10 }}>
                  <TextInput
                    autoFocus
                    accessibilityLabel={projectsMessages.projectName}
                    placeholder={projectsMessages.projectName}
                    placeholderTextColor={c.soft}
                    style={{
                      color: c.ink,
                      borderBottomWidth: 1,
                      borderColor: c.line,
                      fontSize: 16,
                      minHeight: 48,
                    }}
                    maxLength={48}
                    value={name}
                    editable={!creating}
                    onChangeText={(value) => {
                      setName(value);
                      setCreateError("");
                    }}
                    onSubmitEditing={() => void create()}
                  />
                  <Text style={{ color: c.soft }}>{projectsMessages.projectNameHint}</Text>
                  <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
                    <Action
                      label={projectsMessages.cancel}
                      disabled={creating}
                      onPress={() => {
                        setEditingName(false);
                        setName("");
                        setCreateError("");
                      }}
                    />
                    <Action
                      primary
                      label={
                        creating ? projectsMessages.creating : projectsMessages.confirmCreation
                      }
                      disabled={creating || !name.trim()}
                      onPress={() => void create()}
                    />
                  </View>
                </View>
              )
            }
          />
        </>
      )}
    </PageTransition>
  );
}
