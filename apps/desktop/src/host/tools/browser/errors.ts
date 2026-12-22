import { DesktopToolError } from "../../platform/toolContract.ts";

export const invalid = () => new DesktopToolError("invalid_arguments");
export const stopped = () => new DesktopToolError("computer_stopped");
export const notAllowed = () => new DesktopToolError("not_allowed");
export const changed = () => new DesktopToolError("changed");
export class DialogPaused extends Error {}

export class DocumentReplaced extends DesktopToolError {
  constructor() {
    super("computer_stopped");
  }
}
