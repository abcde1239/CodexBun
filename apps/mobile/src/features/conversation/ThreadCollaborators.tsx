import { accents, statusAccent, typeScale } from "../../shared/theme/cardStyles";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { isMobileCollaborators, type MobileCollaborator } from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { request } from "../../infrastructure/relay/request";
import { ControlPressable, Icon, IconButton, usePalette } from "../../shared/ui/Controls";
import { collaboratorMessages as messages } from "./collaboratorMessages";

type Props = { binding: Binding; projectId: string; threadId: string; connected: boolean };
type Result = { phase: "loading" | "unavailable" } | { phase: "ready"; rows: MobileCollaborator[] };

export function ThreadCollaborators({ binding, projectId, threadId, connected }: Props) {
  const c = usePalette();
  const { origin, token, lanPin } = binding;
  const scope = useMemo(
    () => ({ binding: { origin, token, lanPin }, projectId, threadId, connected }),
    [origin, token, lanPin, threadId, projectId, connected],
  );
  const live = useRef<{ scope: typeof scope; pending: boolean } | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<{ scope: typeof scope; result: Result }>();
  const [expanded, setExpanded] = useState<{ rows: MobileCollaborator[]; index: number }>();
  const result = snapshot?.scope === scope ? snapshot.result : undefined;

  useLayoutEffect(() => {
    if (!scope.connected) return;
    live.current = { scope, pending: false };
    return () => {
      live.current = undefined;
    };
  }, [scope]);
  const refresh = useCallback(async () => {
    const owner = live.current;
    if (owner?.scope !== scope || owner.pending) return;
    owner.pending = true;
    setExpanded(undefined);
    setSnapshot({ scope, result: { phase: "loading" } });
    let result: Result;
    try {
      const value = await request<unknown>(
        scope.binding,
        `/v1/threads/${encodeURIComponent(scope.threadId)}/collaborators`,
      );
      result = isMobileCollaborators(value)
        ? { phase: "ready", rows: value }
        : { phase: "unavailable" };
    } catch {
      // Optional read: do not change the chat's connectivity, permissions or history state.
      result = { phase: "unavailable" };
    } finally {
      owner.pending = false;
    }
    if (live.current === owner) setSnapshot({ scope, result });
  }, [scope]);
  useEffect(() => {
    if (connected) void refresh();
  }, [connected, refresh]);

  const busy = connected && (!result || result.phase === "loading");
  const note = !connected
    ? messages.offline
    : busy
      ? undefined
      : result?.phase === "unavailable"
        ? messages.unavailable
        : result?.phase === "ready" && !result.rows.length
          ? messages.empty
          : undefined;
  return (
    <View style={[styles.group, { backgroundColor: c.page }]}>
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.heading, { color: c.ink }]}>
          {messages.title}
        </Text>
        <IconButton
          name="refresh-outline"
          label={messages.refresh}
          onPress={() => void refresh()}
          disabled={!connected || busy}
          busy={busy}
        />
      </View>
      {note && (
        <Text accessibilityLiveRegion="polite" style={[styles.note, { color: c.soft }]}>
          {note}
        </Text>
      )}
      {connected &&
        result?.phase === "ready" &&
        result.rows.map((row, index, rows) => (
          <CollaboratorRow
            // The protocol has no row IDs. Order and expansion belong to this snapshot only.
            key={index}
            row={row}
            open={expanded?.rows === rows && expanded.index === index}
            toggle={() =>
              setExpanded((current) =>
                current?.rows === rows && current.index === index ? undefined : { rows, index },
              )
            }
          />
        ))}
    </View>
  );
}

function CollaboratorRow({
  row,
  open,
  toggle,
}: {
  row: MobileCollaborator;
  open: boolean;
  toggle: () => void;
}) {
  const c = usePalette();
  const detail = !!(row.task || row.answer || row.effects);
  const state = [
    row.source === "a2a" ? "A2A" : row.source === "native" ? "Codex" : undefined,
    messages[row.state],
    row.historical && messages.historical,
    row.partial && messages.partial,
    row.cancelRequested && messages.cancelRequested,
  ]
    .filter(Boolean)
    .join(" · ");
  const tone = statusAccent(c.dark, row.historical ? "unknown" : row.state);
  const source = row.source === "a2a" ? accents(c.dark).purple : accents(c.dark).blue;
  const summary = (
    <>
      <View
        style={{
          width: 34,
          height: 34,
          borderRadius: 12,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: source.fill,
        }}
      >
        <Icon name={row.source === "a2a" ? "globe" : "team"} color={source.ink} size={20} />
      </View>
      <View style={styles.summary}>
        <Text
          numberOfLines={open || !detail ? undefined : 1}
          style={[typeScale.title, { color: c.ink }]}
        >
          {row.name}
        </Text>
        <Text
          style={[
            styles.state,
            {
              color: tone.ink,
            },
          ]}
        >
          {state}
        </Text>
      </View>
    </>
  );
  return (
    <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.line }}>
      {detail ? (
        <ControlPressable
          focusIndicator="fill"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={toggle}
          style={({ pressed }) => [styles.row, { backgroundColor: pressed ? c.fill : undefined }]}
        >
          {summary}
          <Icon name={open ? "chevron-down" : "chevron-forward"} size={15} color={c.soft} />
        </ControlPressable>
      ) : (
        <View style={styles.row}>{summary}</View>
      )}
      {open && (
        <View style={[styles.details, { backgroundColor: c.nav }]}>
          {row.task ? <CollaboratorDetail label={messages.task} text={row.task} /> : null}
          {row.effects && (
            <CollaboratorDetail
              label={messages.effects}
              text={[
                messages.counts(row.effects.files, row.effects.tools),
                row.effects.coverage === "partial" && messages.partial,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          )}
          {row.answer ? <CollaboratorDetail label={messages.answer} text={row.answer} /> : null}
        </View>
      )}
    </View>
  );
}

function CollaboratorDetail({ label, text }: { label: string; text: string }) {
  const c = usePalette();
  return (
    <View style={{ gap: 4 }}>
      <Text style={[styles.state, { color: c.soft }]}>{label}</Text>
      <Text selectable style={[styles.name, { color: c.ink }]}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { borderRadius: 16, paddingHorizontal: 10, paddingVertical: 6 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingStart: 6 },
  heading: { flex: 1, minWidth: 0, fontSize: 15, lineHeight: 22, fontWeight: "600" },
  note: { fontSize: 13, lineHeight: 19, paddingBottom: 8 },
  row: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 12,
  },
  summary: { flex: 1, minWidth: 0, gap: 3 },
  name: typeScale.body,
  state: typeScale.caption,
  details: { gap: 12, padding: 14, borderRadius: 12, marginVertical: 6 },
});
