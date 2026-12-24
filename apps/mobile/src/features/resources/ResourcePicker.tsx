import { typeScale } from "../../shared/theme/cardStyles";
import {
  resourceReferenceAppearance,
  resourceKindNames,
  resourceOrder,
} from "@codexbun/presentation/resources";
import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { SectionList, Text, View } from "react-native";
import type { ResourceCatalog, ResourceReference } from "@codexbun/mobile-protocol/chats";
import type { ChatCache } from "../../infrastructure/storage/chatCache";
import { ResourceMention } from "./ResourceMention";
import { LoadingSkeleton } from "../../shared/ui/LoadingSkeleton";
import { IconButton, ControlPressable, usePalette } from "../../shared/ui/Controls";
import { matchesResource, resourceGroups, type ResourceSymbol } from "./resourceCatalog";
import { resourcesMessages } from "./resources";

const titles = {
  "@": resourcesMessages.pluginsAndApps,
  $: resourcesMessages.skillsAndApps,
  "/": resourcesMessages.skills,
};

export function ResourcePicker({
  symbol,
  query,
  cache,
  thread,
  choose,
  localChoice,
  selected,
}: {
  localChoice?: ReactNode;
  selected?: readonly ResourceReference[];
  symbol: ResourceSymbol;
  query: string;
  cache: ChatCache;
  thread: string;
  choose: (item: ResourceReference, inline: boolean) => void;
}) {
  const c = usePalette();
  const [revision, retry] = useState(0);
  const epoch = useSyncExternalStore(cache.subscribeResourceInvalidation, cache.resourceEpoch);
  const scope = useMemo(
    () => ({ cache, thread, symbol, revision }),
    [cache, thread, symbol, revision],
  );
  const [snapshot, setSnapshot] = useState<{
    scope: typeof scope;
    epoch: number;
    catalogs: ResourceCatalog[];
    failed: boolean;
    pending: number;
  }>();
  useEffect(() => {
    let live = true;

    const kinds = resourceGroups[symbol];
    let pending = kinds.length;
    const catalogs: ResourceCatalog[] = [];
    const settle = (catalog?: ResourceCatalog) => {
      if (!live) return;
      if (catalog) catalogs.push(catalog);
      pending--;
      setSnapshot({
        scope,
        epoch,
        catalogs: [...catalogs],
        pending,
        failed: catalogs.length + pending < kinds.length,
      });
    };
    for (const kind of kinds)
      void cache.resources(thread, kind, revision ? 0 : undefined).then(settle, () => settle());
    return () => {
      live = false;
    };
  }, [scope, symbol, cache, thread, revision, epoch]);
  const result = snapshot?.scope === scope && snapshot.epoch === epoch ? snapshot : undefined;
  const loading = !result || result.pending > 0;
  const items = result?.catalogs.flatMap((catalog) => catalog.references) ?? [];
  const sections = resourceGroups[symbol]
    .map((kind) => ({
      key: kind,
      title: resourceKindNames[kind],
      data: items
        .filter(
          (item) =>
            item.kind === kind &&
            !selected?.some((ref) => ref.handle === item.handle) &&
            matchesResource(item, query, symbol),
        )
        .sort(resourceOrder(query)),
    }))
    .filter((section) => section.data.length > 0);
  const empty = !sections.length && !localChoice;
  return (
    <SectionList
      keyboardShouldPersistTaps="always"
      style={{
        maxHeight: 288,
        flexGrow: 0,
        flexShrink: 1,
        backgroundColor: c.fill,
        borderRadius: 18,
      }}
      contentContainerStyle={{ paddingHorizontal: 10, paddingVertical: 10 }}
      sections={sections}
      stickySectionHeadersEnabled={false}
      keyExtractor={(item) => item.handle}
      initialNumToRender={5}
      ListHeaderComponent={
        <>
          <View
            style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
          >
            <Text accessibilityRole="header" style={{ color: c.ink, ...typeScale.title }}>
              {titles[symbol]}
            </Text>
            <IconButton
              name="refresh-outline"
              label={resourcesMessages.refreshResources}
              disabled={loading}
              busy={loading}
              onPress={() => retry((n) => n + 1)}
            />
          </View>
          {localChoice}
        </>
      }
      windowSize={3}
      renderSectionHeader={({ section }) => (
        <Text
          accessibilityRole="header"
          style={{
            color: c.soft,
            paddingTop: 12,
            paddingBottom: 6,
            paddingHorizontal: 10,
            ...typeScale.caption,
          }}
        >
          {section.title}
        </Text>
      )}
      renderItem={({ item }) => {
        const { label, description } = resourceReferenceAppearance(item);
        return (
          <ControlPressable
            key={item.handle}
            accessibilityRole="button"
            accessibilityLabel={`${resourceKindNames[item.kind]} ${label}`}
            onPress={() => {
              if (epoch === cache.resourceEpoch())
                choose(
                  item,
                  result?.catalogs.find((catalog) => catalog.references.includes(item))
                    ?.inlineReferences === true,
                );
            }}
            style={({ pressed }) => ({
              minHeight: 54,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: 12,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              backgroundColor: pressed ? c.tint : "transparent",
            })}
          >
            <View style={{ flex: 1, gap: 4 }}>
              <ResourceMention item={item} />
              {!!description && (
                <Text
                  numberOfLines={1}
                  style={{ color: c.soft, marginLeft: 29, ...typeScale.caption }}
                >
                  {description}
                </Text>
              )}
            </View>
          </ControlPressable>
        );
      }}
      ListFooterComponent={
        <>
          {loading && (
            <LoadingSkeleton page="resources" label={resourcesMessages.loadingResources} />
          )}
          {!loading &&
            result &&
            ((empty && !result.failed) || result.catalogs.some((r) => r.partial)) && (
              <Text style={{ color: c.soft, paddingVertical: 6 }}>
                {empty
                  ? resourcesMessages.noMatchingResources
                  : resourcesMessages.verifiedResourcesOnly}
              </Text>
            )}
          {result?.failed && (
            <View>
              <Text style={{ color: c.soft }}>{resourcesMessages.catalogReadFailed}</Text>
            </View>
          )}
        </>
      }
    />
  );
}
