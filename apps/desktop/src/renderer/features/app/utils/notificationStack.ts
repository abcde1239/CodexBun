export type NoticeTarget = { slot: HTMLElement; close: () => void };
type Member = { show: (target: NoticeTarget) => void; dismiss: () => void };
type Group = { key?: string; members: Member[]; target?: NoticeTarget; closing: boolean };
type Stack = { container: HTMLElement; groups: Group[] };
const stacks = new WeakMap<HTMLElement, Stack>();

function fill(stack: Stack) {
  for (const group of stack.groups.slice(0, 3)) {
    if (group.target) continue;
    const slot = document.createElement("div");
    stack.container.append(slot);
    group.target = {
      slot,
      close() {
        if (group.closing) return;
        group.closing = true;
        for (const member of group.members.slice()) member.dismiss();
      },
    };
    group.members[0].show(group.target);
  }
}

// Only the first source renders a shared message. Queued sources have no portal or timer.
export function registerNotice(owner: HTMLElement, key: string | undefined, member: Member) {
  let stack = stacks.get(owner);
  if (!stack) {
    const container = document.createElement("div");
    container.className = "app-notifications";
    owner.append(container);
    stack = { container, groups: [] };
    stacks.set(owner, stack);
  }
  let group = stack.groups.find((item) => key !== undefined && item.key === key && !item.closing);
  if (!group) {
    group = { key, members: [], closing: false };
    stack.groups.push(group);
  }
  group.members.push(member);
  fill(stack);
  return () => {
    const index = group.members.indexOf(member);
    group.members.splice(index, 1);
    if (group.members.length) {
      if (index === 0 && group.target && !group.closing) group.members[0].show(group.target);
      return;
    }
    group.target?.slot.remove();
    stack.groups.splice(stack.groups.indexOf(group), 1);
    if (stack.groups.length) fill(stack);
    else {
      stack.container.remove();
      stacks.delete(owner);
    }
  };
}
