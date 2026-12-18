import type { EnvironmentConfig } from "@shared/settings/programming";
import vscodeIcon from "../../assets/vscode.png";
import notepadIcon from "../../assets/notepad.png";
import systemAppIcon from "../../assets/system-app.png";
import type { SettingsSelectOption } from "../controls/SettingsSelect";

export const projectEditorOptions = [
  { value: "code", label: "VS Code", icon: vscodeIcon },
  { value: "notepad", label: "Windows 记事本", icon: notepadIcon },
  { value: "system", label: "系统默认应用", icon: systemAppIcon },
] as const satisfies readonly (SettingsSelectOption & { value: EnvironmentConfig["editor"] })[];
