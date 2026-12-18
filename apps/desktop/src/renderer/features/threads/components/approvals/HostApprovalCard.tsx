import { useLayoutEffect, useRef } from "react";
import type { HostApproval } from "@shared/conversation/hostApproval";
import { answerHostApproval } from "@renderer/services/platform/hostApprovals";
import { useHostApprovals } from "../../hooks/useHostApprovals";
import { ApprovalCard } from "./ApprovalCard";

export function HostApprovalCard({
  request,
  editingDraft,
}: {
  request: HostApproval;
  editingDraft?: boolean;
}) {
  return (
    <ApprovalCard
      approval={request}
      editingDraft={editingDraft}
      onDecide={async (decision) => {
        if (decision === "allowSimilar") return;
        answerHostApproval(
          request,
          decision === "acceptForSession" ? "session" : decision === "accept" ? "once" : "deny",
        );
      }}
    />
  );
}

function WindowCard({ request }: { request: HostApproval }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="window-approval"
      aria-label={request.title}
      onCancel={() => answerHostApproval(request, "deny")}
    >
      <HostApprovalCard request={request} />
    </dialog>
  );
}

export function WindowApprovalLayer() {
  const request = useHostApprovals().find((row) => !row.route);
  return request ? <WindowCard key={request.id} request={request} /> : null;
}
