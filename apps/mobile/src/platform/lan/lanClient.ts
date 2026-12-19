// Metro uses lanClient.native.ts. Non-native runtimes cannot use pinned transport.
export const lanAvailable: typeof import("./bridge").lanAvailable = () => false;
export const lanFetch: typeof import("./bridge").lanFetch = async () => {
  throw new Error("LAN transport unavailable");
};
export const lanSocket: typeof import("./bridge").lanSocket = () => {
  throw new Error("LAN transport unavailable");
};
