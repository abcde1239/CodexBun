import { expect, test } from "vite-plus/test";
import {
  parseNativeRpcReply,
  parseNativeToolReply,
} from "../../../../src/host/platform/windows/cua/nativeReply.ts";
import { actionReceipt } from "../../../../src/host/tools/computer/nativeReceipt.ts";

function reply(result: unknown) {
  return parseNativeToolReply(parseNativeRpcReply({ jsonrpc: "2.0", id: 1, result }, 1)!);
}

test("keeps complete structured, text, and image data private to the host", () => {
  const secret = "private-session-token";
  const rawResult = {
    isError: true,
    privateMetadata: { secret },
    content: [
      { type: "text", text: secret },
      { type: "image", mimeType: "image/png", data: secret },
      { type: "resource", resource: { uri: "file:///private" } },
    ],
    structuredContent: {
      status: "refused",
      committed: "not_committed",
      requested_chars: 4,
      delivered_chars: 2,
      reason_code: "background_unavailable",
      code: secret,
      effect: "refused",
      path: "C:/private/file",
      value: secret,
      message: secret,
      refusal: { detail: secret },
      escalation: { recommended: "foreground", private: secret },
    },
  };
  const parsed = reply(rawResult);
  expect(parsed.raw.result).toBe(rawResult);
  expect(parsed.structuredContent).toBe(rawResult.structuredContent);
  expect(parsed.content).toBe(rawResult.content);
  expect(parsed.text).toEqual([secret]);
  expect(parsed.images).toEqual([{ mimeType: "image/png", data: secret }]);
  const projected = actionReceipt("type", parsed, "background");
  expect(projected).toMatchObject({
    ok: false,
    code: "background_unavailable",
    delivered_chars: 2,
    requested_chars: 4,
    committed: "not_committed",
    verdict: { status: "unverified", recommended: "capture" },
    do_not_replay: true,
  });
  expect(projected).not.toHaveProperty("escalation");
  const serialized = JSON.stringify(projected);
  for (const privateValue of [secret, "C:/private/file", "file:///private", "privateMetadata"])
    expect(serialized).not.toContain(privateValue);
});

test("prefers the whole structured payload and rejects malformed structured content", () => {
  const content = [{ type: "text", text: '{"pid":100,"committed":"committed","verified":true}' }];
  const structuredContent = { effect: "unverifiable" };
  expect(reply({ structuredContent, content }).state).toEqual(structuredContent);
  const malformed = reply({ structuredContent: null, content });
  expect(malformed.state).toEqual({});
  expect(malformed.failed).toBe(true);
  expect(reply({ content }).state).toEqual({ pid: 100, committed: "committed", verified: true });
  expect(
    reply({
      content: [
        { type: "text", text: '{"pid":100,' },
        { type: "image", data: "opaque" },
        { type: "text", text: '"verified":true}' },
      ],
    }).state,
  ).toEqual({ pid: 100, verified: true });
});

test("retains matching JSON-RPC errors internally and rejects invalid envelopes", () => {
  const error = { code: -32000, message: "private failure", data: { committed: "unknown", id: 4 } };
  const raw = { jsonrpc: "2.0", id: 2, error };
  const parsed = parseNativeToolReply(parseNativeRpcReply(raw, 2)!);
  expect(parsed.raw.error).toBe(error);
  expect(parsed.failed).toBe(true);
  expect(actionReceipt("click", parsed)).toMatchObject({
    ok: false,
    code: "driver_failed",
    verdict: { status: "unverified", recommended: "capture" },
    do_not_replay: true,
  });
  expect(JSON.stringify(actionReceipt("click", parsed))).not.toContain(error.message);
  expect(() => parseNativeRpcReply(raw, 1)).toThrow();
  expect(() => parseNativeRpcReply({ ...raw, result: {} }, 2)).toThrow();
});

test("partial and unknown outcomes cannot be promoted by verified=true", () => {
  for (const fields of [
    { code: "partial_delivery" },
    { status: "unknown" },
    { effect: "future_effect" },
  ]) {
    const parsed = reply({
      structuredContent: { verified: true, ...fields, escalation: { recommended: "page" } },
    });
    expect(actionReceipt("type", parsed)).toMatchObject({
      verdict: { status: "unverified", recommended: "capture" },
      do_not_replay: true,
    });
  }
});

test.each([
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "scroll",
  "type",
  "key",
  "set_value",
  "drag",
  "drag_path",
])("a global or foreground report never confirms a background %s", (action) => {
  for (const { fields, path } of [
    {
      fields: { route: "global_input", path: "px", delivery_mode: "background" },
      path: "global_input",
    },
    {
      fields: { route: "foreground", path: "px", delivery_mode: "background" },
      path: "foreground",
    },
    { fields: { path: "foreground", delivery_mode: "background" }, path: "foreground" },
    { fields: { delivery_mode: "foreground" }, path: "foreground" },
    { fields: { delivery_mode: "global_input" }, path: "global_input" },
  ]) {
    const parsed = reply({
      structuredContent: { ...fields, verified: true, effect: "confirmed" },
    });
    expect(actionReceipt(action, parsed, "background")).toMatchObject({
      ok: false,
      code: "background_route_unverified",
      requested_delivery_mode: "background",
      path,
      effect: "unverifiable",
      verdict: { status: "unverified" },
      do_not_replay: true,
    });
    expect(actionReceipt(action, parsed, "foreground")).toMatchObject({
      ok: true,
      verdict: { status: "confirmed" },
    });
  }
});

test("a structured error cannot confirm input even when the driver reports verified", () => {
  const parsed = reply({
    structuredContent: { isError: true, verified: true, effect: "confirmed" },
  });
  expect(parsed.failed).toBe(true);
  expect(actionReceipt("click", parsed)).toMatchObject({
    ok: false,
    code: "driver_failed",
    verdict: { status: "unverified", recommended: "capture" },
    do_not_replay: true,
  });
});

test("dispatch counts above the requested count cannot confirm input", () => {
  for (const deliveredOnly of [{}, { status: "refused", committed: "not_committed" }]) {
    const parsed = reply({
      structuredContent: {
        verified: true,
        delivered_chars: 4,
        requested_chars: 3,
        ...deliveredOnly,
      },
    });
    expect(actionReceipt("type", parsed)).toMatchObject({
      delivered_chars: 4,
      requested_chars: 3,
      verdict: { status: "unverified", recommended: "capture" },
      do_not_replay: true,
    });
  }
});

test("outer failure status cannot be overridden by a successful structured payload", () => {
  for (const failure of [{ status: "failed" }, { ok: false }, { committed: "not_committed" }]) {
    const parsed = reply({ ...failure, structuredContent: { ok: true, verified: true } });
    expect(parsed.failed).toBe(true);
    expect(actionReceipt("click", parsed)).toMatchObject({
      ok: false,
      verdict: { status: "unverified" },
    });
  }
});

test("suggests a fresh semantic read only for a proven, wholly refused background input", () => {
  const refusal = {
    status: "refused",
    committed: "not_committed",
    reason_code: "background_unavailable",
    delivered_chars: 0,
    requested_chars: 3,
  };
  const receiptFor = (fields = {}, action = "type", mode = "background") =>
    actionReceipt(action, reply({ structuredContent: { ...refusal, ...fields } }), mode, mode);
  expect(receiptFor()).toMatchObject({
    verdict: {
      status: "refused",
      recommended: "capture",
      guidance: expect.stringContaining("set_value"),
    },
  });
  expect(receiptFor({}, "click").verdict.guidance).toContain("same intended control");
  for (const contradictory of [
    { committed: "unknown" },
    { committed: undefined },
    { delivered_chars: 1 },
    { delivered_chars: "0" },
    { verified: true },
    { dispatched: true },
    { effect: "confirmed" },
    { status: "completed" },
    { success: true },
    { partial: true },
    { delivery_mode: "foreground" },
    { code: "partial_delivery" },
    { code: "access_denied" },
  ]) {
    expect(receiptFor(contradictory).verdict.guidance ?? "").not.toContain("set_value");
  }
  expect(receiptFor({}, "type", "foreground").verdict.guidance).toBeUndefined();
  expect(receiptFor({}, "drag").verdict.guidance).toBeUndefined();
});

test("the default route evaluates an equivalent background action before a fresh foreground request", () => {
  const clean = { status: "refused", code: "background_unavailable" };
  for (const evidence of [{ committed: "not_committed" }, { dispatched: false }]) {
    const parsed = reply({ structuredContent: { ...clean, ...evidence } });
    const click = actionReceipt("click", parsed, "background");
    expect(click.verdict).toMatchObject({ status: "refused", recommended: "capture" });
    expect(click.verdict.guidance).toMatch(
      /Capture.*same intended control.*equivalent background.*delivery_mode="foreground".*separate approval.*Do not automatically replay/,
    );
    const drag = actionReceipt("drag_path", parsed, "background", undefined);
    expect(drag.verdict.guidance).toMatch(/equivalent background.*delivery_mode="foreground"/);
    expect(click).not.toHaveProperty("escalation");
    const explicit = actionReceipt("click", parsed, "background", "background");
    expect(explicit.verdict.guidance).toContain("new background action");
    expect(explicit.verdict.guidance).not.toContain("foreground");
    const alreadyForeground = actionReceipt("click", parsed, "foreground", "foreground");
    expect(alreadyForeground.verdict.guidance).toBeUndefined();
    expect(actionReceipt("set_value", parsed, "background").verdict.guidance).not.toContain(
      "foreground",
    );
  }
});

test.each(["click", "double_click"])(
  "a refused %s with missing delivery evidence calls for observation, not another click",
  (action) => {
    const refusal = { effect: "refused", status: "refused" };
    const parsed = reply({ structuredContent: refusal });
    const result = actionReceipt(action, parsed, "background", "background");
    expect(result.do_not_replay).toBe(true);
    expect(result.verdict).toMatchObject({
      recommended: "capture",
      guidance: expect.stringContaining("Do not replay"),
    });
    const undispatched = reply({
      structuredContent: {
        ...refusal,
        ...(action === "double_click" ? { code: "background_unavailable" } : {}),
        dispatched: false,
        committed: "not_committed",
      },
    });
    expect(actionReceipt(action, undispatched, "background").verdict.guidance).toContain(
      "separate approval",
    );
  },
);

test("a default request never suggests foreground from ambiguous or contradictory refusal data", () => {
  const clean = { status: "refused", code: "background_unavailable", dispatched: false };
  for (const { inner, outer } of [
    { inner: { dispatched: undefined } },
    { inner: { dispatched: true, committed: "not_committed" } },
    { inner: { committed: "unproven" } },
    { inner: { committed: "unknown" } },
    { inner: { committed: "partial" } },
    { inner: { delivered_chars: 1 } },
    { inner: { effect: "unverifiable" } },
    { inner: { status: "failed" } },
    { inner: { status: undefined, committed: "not_committed" } },
    { inner: { code: "delivery_unknown" } },
    { inner: { reason_code: "access_denied" } },
    { inner: { route: "foreground" } },
    { inner: { path: "global_input" } },
    { inner: { route: "unrecognized_route" } },
    { outer: { dispatched: true } },
    { outer: { delivery_mode: "foreground" } },
    { outer: { committed: "unknown" } },
    { outer: { code: "partial_delivery" } },
  ]) {
    const parsed = reply({
      ...outer,
      structuredContent: { ...clean, escalation: { recommended: "foreground" }, ...inner },
    });
    const receipt = actionReceipt("key", parsed, "background");
    expect(receipt.verdict.guidance ?? "").not.toContain('delivery_mode="foreground"');
    expect(receipt).not.toHaveProperty("escalation");
  }
  const unstructured = reply({ content: [{ type: "text", text: JSON.stringify(clean) }] });
  expect(actionReceipt("key", unstructured, "background").verdict.guidance).toBeUndefined();
});

test("conflicting evidence of dispatch or commitment makes a refusal unverified and non-replayable", () => {
  const refusal = { status: "refused", code: "background_unavailable" };
  for (const { inner, outer } of [
    { inner: { dispatched: true } },
    { inner: { committed: "committed" } },
    { outer: { dispatched: true } },
    { outer: { partial: true } },
    { outer: { committed: "committed" } },
    { outer: { delivered_chars: 1 } },
    { outer: { status: "success" } },
  ]) {
    expect(
      actionReceipt(
        "key",
        reply({ ...outer, structuredContent: { ...refusal, ...inner } }),
        "background",
      ),
    ).toMatchObject({
      ok: false,
      do_not_replay: true,
      verdict: {
        status: "unverified",
        recommended: "capture",
        guidance: expect.stringContaining("Do not repeat"),
      },
    });
  }
});

test.each(["foreground", "background"])(
  "projects structured refusal codes without claiming dispatch or offering a route switch (%s)",
  (delivery) => {
    const privateText = "private-title-and-target";
    for (const [nestedCode, expected] of [
      ["stale_revision", "stale_revision"],
      [privateText, "driver_failed"],
      ["background_unavailable", "background_unavailable"],
    ]) {
      const parsed = reply({
        isError: true,
        structuredContent: {
          status: "refused",
          effect: "refused",
          refusal: { code: nestedCode, detail: privateText },
        },
      });
      const receipt = actionReceipt("click", parsed, delivery);
      expect(receipt).toMatchObject({
        code: expected,
        reason_code: expected === "driver_failed" ? undefined : expected,
        dispatch: "unknown",
        do_not_replay: true,
        verdict: { status: "refused", recommended: "capture" },
      });
      expect(receipt.verdict.guidance).toContain("Do not replay or escalate");
      expect(JSON.stringify(receipt)).not.toContain(privateText);
    }
  },
);

test("nested refusal evidence cannot authorize a foreground retry", () => {
  const structuredContent = {
    status: "refused",
    code: "background_unavailable",
    dispatched: false,
    committed: "not_committed",
  };
  for (const result of [
    { refusal: { dispatched: true }, structuredContent },
    { refusal: { route: "foreground" }, structuredContent },
    { structuredContent: { ...structuredContent, refusal: { dispatched: true } } },
    { structuredContent: { ...structuredContent, refusal: { delivery_mode: "foreground" } } },
  ]) {
    const receipt = actionReceipt("click", reply(result), "background");
    expect(receipt).toMatchObject({ verdict: { status: "unverified" }, do_not_replay: true });
    expect(receipt.verdict.guidance).not.toContain('delivery_mode="foreground"');
  }
});
