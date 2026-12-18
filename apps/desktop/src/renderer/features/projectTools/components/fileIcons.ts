import { fileTones } from "@codexbun/presentation/fileIcons";
export { fileIcon } from "@codexbun/presentation/fileIcons";
export const fileColors = new Map<string, string>();
for (const [kind, [light, dark]] of fileTones) fileColors.set(kind, `light-dark(${light},${dark})`);
