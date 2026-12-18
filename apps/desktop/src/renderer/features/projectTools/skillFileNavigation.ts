export type SkillFile = {
  handle: string;
  name: string;
  markdown: string;
};

type Receiver = {
  workspacePath: string;
  projectless: boolean;
  open: (file: SkillFile, opener?: HTMLElement) => void;
};

let current: Receiver | undefined;

export function registerSkillFilePane(receiver: Receiver) {
  current = receiver;
  return () => {
    if (current === receiver) current = undefined;
  };
}

function receiverFor(workspacePath: string | undefined) {
  return current &&
    (workspacePath === current.workspacePath ||
      (workspacePath === undefined && current.projectless))
    ? current
    : undefined;
}

// Accept only a document already returned by the authorized skill RPC.
export function openSkillFile(
  workspacePath: string | undefined,
  name: string,
  markdown: string,
  handle: string,
  opener?: HTMLElement,
) {
  const receiver = receiverFor(workspacePath);
  if (!receiver) return false;
  receiver.open({ handle, name, markdown }, opener);
  return true;
}
