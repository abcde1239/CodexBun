import { useMemo, useState, type ReactNode } from "react";
import { FlatList, StyleSheet, Text, TextInput, View } from "react-native";
import type { ChatEntry } from "@codexbun/mobile-protocol/chats";
import { Action, Icon, IconButton, ListRow, usePalette } from "../../shared/ui/Controls";
import { LoadingSkeleton } from "../../shared/ui/LoadingSkeleton";
import { directoryMessages } from "./directory";

export type DirectoryReadStatus = "ready" | "failed-with-cache" | "failed-without-cache";

export function DirectoryList({
  rows,
  project = false,
  selected,
  onSelect,
  heading,
  form,
  notice,
  loading = false,
  readStatus,
  onRetry,
  emptyDetail,
}: {
  rows: ChatEntry[];
  project?: boolean;
  selected?: string;
  onSelect: (id: string) => void;
  heading?: ReactNode;
  form?: ReactNode;
  notice?: string;
  loading?: boolean;
  readStatus?: DirectoryReadStatus;
  onRetry?: () => void;
  emptyDetail?: string;
}) {
  const c = usePalette();
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const needle = query.trim().toLowerCase();
  const failedWithoutCache = readStatus === "failed-without-cache";
  const matches = useMemo(() => {
    if (failedWithoutCache) return [];
    return needle ? rows.filter((row) => row.name.toLowerCase().includes(needle)) : rows;
  }, [failedWithoutCache, rows, needle]);
  const labels = project ? directoryMessages.project : directoryMessages.thread;
  const searchLabel = labels.search;
  const noMatches = !failedWithoutCache && !!needle && rows.length > 0;
  const hasEmptyState = noMatches || (!loading && readStatus === "ready");
  return (
    <FlatList
      style={{ flex: 1 }}
      contentContainerStyle={s.content}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      data={matches}
      keyExtractor={(row) => row.id}
      ListHeaderComponent={
        <View style={s.header}>
          {heading}
          {form}
          <View
            style={[
              s.search,
              { backgroundColor: c.fill, borderColor: searchFocused ? c.blue : c.fill },
            ]}
          >
            <View accessible={false} style={[s.lens, { borderColor: c.soft }]}>
              <View style={[s.handle, { backgroundColor: c.soft }]} />
            </View>
            <TextInput
              accessibilityLabel={searchLabel}
              placeholder={searchLabel}
              value={query}
              onChangeText={setQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              placeholderTextColor={c.soft}
              returnKeyType="search"
              autoCapitalize="none"
              autoCorrect={false}
              underlineColorAndroid="transparent"
              style={[s.input, { color: c.ink }]}
            />
            {!!query && (
              <IconButton
                name="close"
                label={directoryMessages.clearSearch}
                onPress={() => setQuery("")}
              />
            )}
          </View>
          {readStatus === "failed-with-cache" && (
            <View style={[s.status, { backgroundColor: c.fill }]}>
              <Text accessibilityLiveRegion="polite" style={{ flex: 1, color: c.danger }}>
                {directoryMessages.cachedAfterRefreshFailed}
              </Text>
              {onRetry && (
                <Action
                  label={directoryMessages.retry}
                  busy={loading}
                  disabled={loading}
                  onPress={onRetry}
                />
              )}
            </View>
          )}
          {!!notice && (
            <Text accessibilityLiveRegion="polite" style={{ color: c.soft }}>
              {notice}
            </Text>
          )}
        </View>
      }
      ListEmptyComponent={
        failedWithoutCache ? (
          <View style={s.empty}>
            <Text accessibilityLiveRegion="polite" style={[s.emptyTitle, { color: c.ink }]}>
              {labels.loadFailed}
            </Text>
            <Text style={[s.emptyDetail, { color: c.soft }]}>
              {directoryMessages.connectionHint}
            </Text>
            {onRetry && (
              <View style={s.emptyAction}>
                <Action
                  label={directoryMessages.retry}
                  busy={loading}
                  disabled={loading}
                  onPress={onRetry}
                />
              </View>
            )}
          </View>
        ) : loading && !rows.length && readStatus !== "failed-with-cache" ? (
          <LoadingSkeleton
            page={project ? "projects" : "threads"}
            label={project ? directoryMessages.loadingProjects : directoryMessages.loadingThreads}
          />
        ) : hasEmptyState ? (
          <View style={s.empty}>
            <Icon
              name={project ? "folder-open-outline" : "chatbubble-outline"}
              size={26}
              color={c.soft}
            />
            <Text accessibilityLiveRegion="polite" style={[s.emptyTitle, { color: c.ink }]}>
              {noMatches ? labels.noMatches : labels.empty}
            </Text>
            <Text style={[s.emptyDetail, { color: c.soft }]}>
              {noMatches ? directoryMessages.noMatchesHint : (emptyDetail ?? labels.emptyHint)}
            </Text>
          </View>
        ) : undefined
      }
      ItemSeparatorComponent={() => <View style={[s.divider, { backgroundColor: c.line }]} />}
      renderItem={({ item }) => (
        <ListRow
          project={project}
          selected={item.id === selected}
          label={item.name}
          onPress={() => onSelect(item.id)}
        />
      )}
    />
  );
}

const s = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingTop: 14, paddingBottom: 24 },
  header: { gap: 12, marginBottom: 12 },
  status: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, paddingLeft: 12 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 14,
    gap: 12,
    borderWidth: 1,
    borderRadius: 13,
  },
  input: { flex: 1, fontSize: 16, minHeight: 48, paddingVertical: 8, paddingRight: 8 },
  lens: { width: 14, height: 14, borderWidth: 1.5, borderRadius: 7, marginRight: 3 },
  handle: {
    position: "absolute",
    width: 7,
    height: 1.5,
    right: -5,
    bottom: -2,
    transform: [{ rotate: "45deg" }],
  },
  empty: { alignItems: "center", gap: 8, padding: 24, paddingTop: 32 },
  emptyTitle: { fontSize: 17, fontWeight: "600", textAlign: "center" },
  emptyDetail: { fontSize: 14, lineHeight: 21, textAlign: "center" },
  emptyAction: { marginTop: 4 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 46 },
});
