import { useState, type ReactNode } from "react";
import { ThreadRunningContext, createThreadRunningStore } from "../../state/threadRunningStore";
export function ThreadRunningProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createThreadRunningStore);
  return <ThreadRunningContext.Provider value={store}>{children}</ThreadRunningContext.Provider>;
}
