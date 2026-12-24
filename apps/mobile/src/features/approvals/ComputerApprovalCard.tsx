import { accents, typeScale } from "../../shared/theme/cardStyles";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  matchesComputerApproval,
  type ComputerApprovalAnswer,
  type ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";
import {
  computerApprovalButtonLabel,
  computerApprovalCapabilities,
} from "@codexbun/presentation/computerApproval";
import { ControlPressable, usePalette } from "../../shared/ui/Controls";
import { approvalsMessages } from "./approvals";

export function ComputerApprovalCard({
  request,
  details,
  disabled,
  onAnswer,
}: {
  request: ComputerApprovalRequest;
  details: string;
  disabled: boolean;
  onAnswer: (answer?: ComputerApprovalAnswer) => void;
}) {
  const c = usePalette();
  const [more, setMore] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(() =>
    request.capabilities.some((item) => item === "draft" || item === "submit"),
  );
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (request.expiresAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [request.expiresAt]);
  const stopped = request.expiresAt !== undefined && now >= request.expiresAt;
  const once = { version: 1, scope: "once" } as const;
  const task = { version: 1, scope: "task" } as const;
  const chat = { version: 1, scope: "chat" } as const;
  const session = { version: 1, scope: "session" } as const;
  const capabilities = computerApprovalCapabilities(request);
  const locked = disabled || stopped;
  const answer = (scoped?: ComputerApprovalAnswer) => {
    if (disabled || (scoped && !matchesComputerApproval(request, scoped))) return;
    onAnswer(scoped);
  };
  const button = (label: string, click: () => void, blocked = locked, primary = false) => (
    <ControlPressable
      disabled={blocked}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: blocked }}
      onPress={click}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        maxWidth: "100%",
        minHeight: 48,
        justifyContent: "center",
        paddingVertical: 11,
        paddingHorizontal: 10,
        borderRadius: 14,
        backgroundColor: primary ? accents(c.dark).blue.fill : c.fill,
        opacity: blocked ? 0.65 : pressed ? 0.8 : 1,
      })}
    >
      <Text
        style={{
          color: primary ? accents(c.dark).blue.ink : c.ink,
          fontSize: 15,
          lineHeight: 21,
          fontWeight: "500",
        }}
      >
        {label}
      </Text>
    </ControlPressable>
  );
  return (
    <View style={{ gap: 10 }}>
      <Text
        accessibilityRole="header"
        style={{ color: accents(c.dark).amber.ink, ...typeScale.title, fontWeight: "600" }}
      >
        {approvalsMessages.computerApprovalTitle}
      </Text>
      <Text style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>
        {approvalsMessages.target(request.target)}
      </Text>
      <Text style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>
        {approvalsMessages.capabilities(capabilities)}
      </Text>
      {!!request.recipient && (
        <Text style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>
          {approvalsMessages.recipient(request.recipient)}
        </Text>
      )}
      {!!request.purpose && (
        <Text style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>
          {approvalsMessages.purpose(request.purpose)}
        </Text>
      )}
      {!!details && (
        <ControlPressable
          focusIndicator="fill"
          accessibilityRole="button"
          accessibilityState={{ expanded: detailsOpen }}
          onPress={() => setDetailsOpen((value) => !value)}
          style={() => ({
            alignSelf: "flex-start",
            paddingVertical: 10,
            paddingHorizontal: 6,
            borderRadius: 12,
          })}
        >
          <Text style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>
            {detailsOpen
              ? approvalsMessages.collapseOperationDetails
              : approvalsMessages.expandOperationDetails}
          </Text>
        </ControlPressable>
      )}
      {!!details && detailsOpen && (
        <Text selectable style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>
          {details}
        </Text>
      )}
      {request.scopes.includes("chat") && (
        <>
          <ControlPressable
            focusIndicator="fill"
            accessibilityRole="button"
            accessibilityState={{ expanded: more }}
            onPress={() => setMore((open) => !open)}
            style={() => ({
              alignSelf: "flex-start",
              paddingVertical: 10,
              paddingHorizontal: 6,
              borderRadius: 12,
            })}
          >
            <Text style={{ color: c.ink, fontSize: 15, lineHeight: 22 }}>
              {approvalsMessages.moreScopes}
            </Text>
          </ControlPressable>
          {more && (
            <>
              <Text style={{ color: c.soft }}>{approvalsMessages.sameTargetScope}</Text>
              {button(computerApprovalButtonLabel("chat"), () => answer(chat))}
            </>
          )}
        </>
      )}
      {request.scopes.includes("session") && (
        <Text style={{ color: c.soft }}>{approvalsMessages.sameRecipientScope}</Text>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {button(approvalsMessages.declineAndStop, () => answer(), disabled)}
        {button(
          computerApprovalButtonLabel("once"),
          () => answer(once),
          locked || !matchesComputerApproval(request, once),
          true,
        )}
        {request.scopes.includes("session") &&
          button(
            computerApprovalButtonLabel("session"),
            () => answer(session),
            locked || !matchesComputerApproval(request, session),
          )}
        {request.scopes.includes("task") &&
          button(
            computerApprovalButtonLabel("task"),
            () => answer(task),
            locked || !matchesComputerApproval(request, task),
          )}
      </View>
      {stopped && <Text style={{ color: c.soft }}>{approvalsMessages.expired}</Text>}
    </View>
  );
}
