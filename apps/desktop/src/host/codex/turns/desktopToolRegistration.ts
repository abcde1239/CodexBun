import { isComputerToolName } from "@shared/computer/computerStepOutcome.ts";
import type { DesktopTools } from "../../platform/toolContract.ts";
import { clarifySpec } from "./clarify.ts";
import { prepareDesktopToolSpecs } from "./desktopToolProtocol.ts";

function readOwnerSpecs(owner: DesktopTools) {
  // Read the live declaration getter once, including the name of each entry.
  // The protocol still owns validation and serialization of the schema itself.
  return Array.from(owner.specs, (spec) => ({ ...spec }));
}

export function createDesktopToolRegistration({
  managementTools,
  computerTool,
  localChat,
  ephemeral,
}: {
  managementTools?: DesktopTools;
  computerTool?: DesktopTools;
  localChat: boolean;
  ephemeral: boolean;
}) {
  if (managementTools && (localChat || typeof managementTools.call !== "function"))
    throw new Error("Invalid desktop tool owner");
  const managementSpecs = managementTools ? readOwnerSpecs(managementTools) : [];
  if (managementSpecs.some(({ name }) => isComputerToolName(name) || name === clarifySpec.name))
    throw new Error("Invalid desktop tool owner");

  if (computerTool && typeof computerTool.call !== "function")
    throw new Error("Invalid desktop tool owner");
  const computerSpecs = computerTool ? readOwnerSpecs(computerTool) : [];
  if (
    computerTool &&
    (!computerSpecs.length || computerSpecs.some(({ name }) => !isComputerToolName(name)))
  )
    throw new Error("Invalid desktop tool owner");

  const registeredComputer = ephemeral ? undefined : computerTool;
  const call: DesktopTools["call"] | undefined =
    registeredComputer || managementTools
      ? (request, signal) => {
          const owner = isComputerToolName(request.name) ? registeredComputer : managementTools;
          if (!owner) throw new Error("Invalid desktop tool owner");
          return owner.call(request, signal);
        }
      : undefined;

  return {
    call,
    // This snapshot neither replaces the live owner checks nor authorizes a turn.
    snapshot(defaultQuestionsConfigured: boolean, persistentReview: boolean) {
      const registerClarify = defaultQuestionsConfigured && !ephemeral && !persistentReview;
      const desktopToolSpecs = prepareDesktopToolSpecs([
        ...managementSpecs,
        ...(registeredComputer ? computerSpecs : []),
        ...(registerClarify ? [clarifySpec] : []),
      ]);
      const desktopToolNames = new Set(
        desktopToolSpecs.filter(({ name }) => name !== clarifySpec.name).map(({ name }) => name),
      );
      const computerToolNames = new Set([...desktopToolNames].filter(isComputerToolName));
      const managementToolNames = new Set(
        [...desktopToolNames].filter((name) => !isComputerToolName(name)),
      );
      return {
        registerClarify,
        desktopToolSpecs,
        desktopToolNames,
        computerToolNames,
        managementToolNames,
      };
    },
  };
}
