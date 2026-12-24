const light = {
  blue: { ink: "#2454B4", fill: "#E8F0FF" },
  amber: { ink: "#925008", fill: "#FFF0D5" },
  green: { ink: "#087254", fill: "#DCF6EB" },
  purple: { ink: "#6A44B3", fill: "#F0EAFF" },
  red: { ink: "#A83952", fill: "#FDE9EE" },
  gray: { ink: "#5D6679", fill: "#EBEEF4" },
};
const dark: typeof light = {
  blue: { ink: "#A9C9FF", fill: "#223859" },
  amber: { ink: "#FFCF82", fill: "#44321F" },
  green: { ink: "#86E5BD", fill: "#193E35" },
  purple: { ink: "#D1B9FF", fill: "#382B53" },
  red: { ink: "#FFAABC", fill: "#4D2936" },
  gray: { ink: "#C0C7D6", fill: "#303541" },
};
export function accents(isDark: boolean) {
  return isDark ? dark : light;
}
export function statusAccent(isDark: boolean, status: string) {
  const t = accents(isDark);
  switch (status) {
    case "approval":
    case "question":
    case "waiting-input":
    case "waiting-auth":
      return t.amber;
    case "running":
      return t.blue;
    case "completed":
      return t.green;
    default:
      return t.gray;
  }
}
export const typeScale = {
  heading: { fontSize: 18, lineHeight: 26, fontWeight: "600" },
  title: { fontSize: 16, lineHeight: 23, fontWeight: "500" },
  reading: { fontSize: 16, lineHeight: 25 },
  code: { fontFamily: "monospace", fontSize: 14, lineHeight: 22 },
  detail: { fontSize: 14, lineHeight: 21 },
  body: { fontSize: 15, lineHeight: 23 },
  caption: { fontSize: 13, lineHeight: 19, fontWeight: "500" },
} as const;
