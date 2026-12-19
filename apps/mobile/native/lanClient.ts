// Metro uses lanClient.native.ts. Non-native runtimes cannot use pinned transport.
export const lanAvailable: typeof import("../lan-transport").lanAvailable = () => false;
export const lanFetch: typeof import("../lan-transport").lanFetch = async () => {
  throw new Error("LAN transport unavailable");
};
export const lanSocket: typeof import("../lan-transport").lanSocket = () => {
  throw new Error("LAN transport unavailable");
};
