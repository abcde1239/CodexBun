export type View = "market" | "plugins" | "skills";
export type GallerySource = "public" | "personal" | "local";
export type PluginLocation = {
  view: View;
  query: string;
  source: GallerySource;
  scrollTop: number;
  plugin: string;
  key: string;
  focusKey?: string;
};
export const marketHome: PluginLocation = {
  view: "market",
  query: "",
  source: "public",
  scrollTop: 0,
  plugin: "",
  key: "",
};
export type PluginPageNavigation = {
  current: PluginLocation;
  back: PluginLocation[];
  forward: PluginLocation[];
  installedQuery: string;
  railSearching?: boolean;
};
export type PluginPageHandle = {
  goBack: () => boolean;
  goForward: () => boolean;
  snapshotNavigation: (galleryOnly?: boolean) => PluginPageNavigation;
  openGallery: () => void;
};

export function createPluginHistory(initial?: PluginPageNavigation) {
  let back = initial?.back.slice() ?? [];
  let forward = initial?.forward.slice() ?? [];
  let editingSearch = false;

  function push(from: PluginLocation) {
    back = [...back.slice(-39), from];
    forward = [];
  }

  return {
    visit(from: PluginLocation) {
      push(from);
    },
    search(from: PluginLocation, query: string) {
      // Additional characters update the current search destination.
      if (!editingSearch || !query) push(from);
      editingSearch = Boolean(query);
    },
    endSearch() {
      editingSearch = false;
    },
    goBack(snapshot: () => PluginLocation) {
      const target = back.pop();
      if (target) forward.push(snapshot());
      return target;
    },
    goForward(snapshot: () => PluginLocation) {
      const target = forward.pop();
      if (target) back.push(snapshot());
      return target;
    },
    canGoForward: () => forward.length > 0,
    lastGallery: () =>
      back.findLast((entry) => entry.view === "market" && !entry.plugin) ?? marketHome,
    snapshot: () => ({ back: back.slice(), forward: forward.slice() }),
  };
}
