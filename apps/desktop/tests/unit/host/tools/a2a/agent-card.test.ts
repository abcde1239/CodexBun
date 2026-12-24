import { describe, expect, it } from "vite-plus/test";
import { inspectAgentCard } from "@host/tools/a2a/agentCard.ts";

const endpoint = "https://agent.example/rpc";
const source = { trustedSourceUrl: "https://agent.example/.well-known/agent-card.json" };
const jsonrpc = { protocolBinding: "JSONRPC", protocolVersion: "1.0", url: endpoint };
const modern = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "Example Agent", supportedInterfaces: [jsonrpc], ...overrides });
const legacy = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ name: "Example Agent", protocolVersion: "0.3.0", url: endpoint, ...overrides });

const invalid = (reason: string) => ({ status: "invalid", reason });
const unsupported = { status: "unsupported", reason: "no-compatible-interface" };

describe("inspectAgentCard", () => {
  it("selects the first matching 1.0 JSONRPC interface, returning only bounded summary fields", () => {
    const card = modern({
      name: "  Example\u202e\t Agent  ",
      supportedInterfaces: [
        { ...jsonrpc, protocolBinding: "GRPC" },
        { ...jsonrpc, protocolVersion: "0.3" },
        { ...jsonrpc, tenant: "org/preview" },
        { ...jsonrpc, url: "https://other.example/rpc", tenant: "ignored" },
      ],
      provider: { organization: "Unverified Provider", url: "https://provider.example/" },
      capabilities: { streaming: true },
      securityRequirements: [{ schemes: { synthetic: { list: [] } } }],
      skills: [{ id: "example", name: "Compare documents" }],
    });
    expect(inspectAgentCard(card, source)).toEqual({
      status: "compatible",
      name: "Example Agent",
      protocol: "1.0",
      endpoint,
      tenant: "org/preview",
      origin: "same",
      streaming: true,
      authenticationDeclared: true,
      skillCount: 1,
      skillNames: ["Compare documents"],
    });
  });

  it("only exposes short unique same-origin skill labels from either card format", () => {
    const skills = [
      "  Read  ",
      "Read",
      "https://private.example/",
      "\u202eunsafe",
      "分析",
      ...Array(8)
        .fill("x")
        .map((x, i) => x + i),
    ].map((name) => ({ name, description: "private example" }));
    for (const make of [modern, legacy]) {
      const card = make({ skills });
      expect(inspectAgentCard(card, source)).toMatchObject({
        skillNames: ["Read", "分析", "x0", "x1", "x2", "x3"],
      });
      expect(inspectAgentCard(card)).not.toHaveProperty("skillNames");
      expect(
        inspectAgentCard(card, { trustedSourceUrl: "https://elsewhere.example/" }),
      ).not.toHaveProperty("skillNames");
    }
  });

  it("does not reorder compatible interfaces to obtain a same-origin endpoint", () => {
    const first = "https://other.example/rpc";
    const card = modern({ supportedInterfaces: [{ ...jsonrpc, url: first }, jsonrpc] });
    expect(inspectAgentCard(card, source)).toMatchObject({
      status: "approval-required",
      origin: "cross",
      endpoint: first,
    });
  });

  it.each([null, {}, [], [null], [{ ...jsonrpc, protocolVersion: undefined }]])(
    "never uses the legacy form when supportedInterfaces is malformed: %j",
    (supportedInterfaces) => {
      expect(inspectAgentCard(legacy({ supportedInterfaces }))).toEqual(
        invalid("invalid-interfaces"),
      );
    },
  );

  it("does not overlook an invalid interface after a matching one", () => {
    const card = legacy({ supportedInterfaces: [jsonrpc, { ...jsonrpc, url: "/relative" }] });
    expect(inspectAgentCard(card, source)).toEqual(invalid("invalid-endpoint"));
  });

  it("does not downgrade when all modern interfaces use unsupported bindings or versions", () => {
    const card = legacy({
      supportedInterfaces: [
        { ...jsonrpc, protocolBinding: "HTTP+JSON" },
        { ...jsonrpc, protocolVersion: "0.3" },
      ],
    });
    expect(inspectAgentCard(card, source)).toEqual(unsupported);
  });

  it.each(["0.3", "0.3.0"])(
    "accepts an explicitly versioned %s preferred JSONRPC endpoint",
    (v) => {
      const card = legacy({
        preferredTransport: "JSONRPC",
        protocolVersion: v,
        additionalInterfaces: [{ transport: "JSONRPC", url: "https://other.example/rpc" }],
        security: [{ synthetic: [] }],
      });
      expect(inspectAgentCard(card, source)).toEqual({
        status: "compatible",
        name: "Example Agent",
        protocol: "0.3",
        endpoint,
        origin: "same",
        streaming: false,
        authenticationDeclared: true,
        skillCount: 0,
      });
    },
  );

  it("defaults an omitted 0.3 preferredTransport to JSONRPC, without implicitly permitting HTTP", () => {
    const url = "http://localhost:43210/";
    const card = legacy({
      url,
      securitySchemes: { synthetic: { type: "http", scheme: "bearer" } },
    });
    expect(inspectAgentCard(card, { trustedSourceUrl: url })).toEqual(invalid("invalid-endpoint"));
    expect(
      inspectAgentCard(card, { trustedSourceUrl: url, allowLoopbackHttp: true }),
    ).toMatchObject({
      status: "compatible",
      protocol: "0.3",
      endpoint: url,
      authenticationDeclared: true,
    });
    expect(
      inspectAgentCard(card, {
        trustedSourceUrl: "https://localhost:43210/card",
        allowLoopbackHttp: true,
      }),
    ).toMatchObject({ status: "approval-required", origin: "cross" });
  });

  it("uses the first compatible additional legacy interface when the preferred binding differs", () => {
    const card = legacy({
      preferredTransport: "GRPC",
      url: "https://grpc.example/rpc",
      additionalInterfaces: [
        { transport: "HTTP+JSON", url: "https://rest.example/" },
        { transport: "JSONRPC", url: endpoint },
        { transport: "JSONRPC", url: "https://other.example/rpc" },
      ],
    });
    expect(inspectAgentCard(card, source)).toMatchObject({ status: "compatible", endpoint });
  });

  it.each([null, 0, "", " JSONRPC "])(
    "does not default malformed preferredTransport %j",
    (value) => {
      const card = legacy({
        preferredTransport: value,
        additionalInterfaces: [{ transport: "JSONRPC", url: endpoint }],
      });
      expect(inspectAgentCard(card, source)).toEqual(invalid("invalid-interfaces"));
    },
  );

  it.each([undefined, "0.2", "0.3.1", "1.0"])("does not assume legacy version %s", (version) => {
    expect(inspectAgentCard(legacy({ protocolVersion: version }), source)).toEqual(unsupported);
  });

  it("uses an independently supplied origin, comparing scheme, host and effective port", () => {
    const card = modern({ url: endpoint, provider: { url: endpoint } });
    expect(inspectAgentCard(card)).toMatchObject({
      status: "approval-required",
      origin: "unknown",
    });
    expect(
      inspectAgentCard(card, { trustedSourceUrl: "https://agent.example/card?token=synthetic" }),
    ).toMatchObject({
      status: "approval-required",
      origin: "unknown",
    });
    expect(
      inspectAgentCard(card, { trustedSourceUrl: "https://AGENT.example:443/card" }),
    ).toMatchObject({ status: "compatible", origin: "same" });
    expect(
      inspectAgentCard(card, { trustedSourceUrl: "https://agent.example:8443/card" }),
    ).toMatchObject({ status: "approval-required", origin: "cross" });
  });

  it.each([
    "/relative",
    "https:agent.example/rpc",
    "https:///agent.example/rpc",
    "https://agent.example:bad/rpc",
    "https://agent.example/rpc%zz",
    "https://agent.example/rpc\n",
    "https://agent.example\\rpc",
    "https://synthetic:secret@agent.example/rpc",
    "https://@agent.example/rpc",
    "https://agent.example/rpc?token=synthetic",
    "https://agent.example/rpc?",
    "https://agent.example/rpc#synthetic",
    "https://agent.example/rpc#",
    "file:///rpc",
    "http://agent.example/rpc",
    "http://localhost.example/rpc",
    "http://127.1/rpc",
  ])("rejects unsafe endpoint %j without echoing its value", (url) => {
    const card = modern({ supportedInterfaces: [{ ...jsonrpc, url }] });
    expect(inspectAgentCard(card, { ...source, allowLoopbackHttp: true })).toEqual(
      invalid("invalid-endpoint"),
    );
  });

  it.each(["localhost", "127.0.0.2", "[::1]"])(
    "allows explicit HTTP loopback host %s only by opt-in",
    (host) => {
      const url = `http://${host}:43210/rpc`;
      const card = modern({ supportedInterfaces: [{ ...jsonrpc, url }] });
      expect(inspectAgentCard(card)).toEqual(invalid("invalid-endpoint"));
      expect(inspectAgentCard(card, { allowLoopbackHttp: true })).toMatchObject({
        status: "approval-required",
        origin: "unknown",
        endpoint: url,
      });
    },
  );

  it("reports only whether any authentication is declared, including by individual skills", () => {
    const card = modern({
      skills: [{ securityRequirements: [{ schemes: { synthetic: {} } }] }],
    });
    expect(inspectAgentCard(card, source)).toMatchObject({ authenticationDeclared: true });
    const empty = legacy({ securitySchemes: {}, security: [{}] });
    expect(inspectAgentCard(empty, source)).toMatchObject({ authenticationDeclared: false });
  });

  it("rejects malformed JSON and non-object roots without exposing input", () => {
    expect(inspectAgentCard('{"synthetic-secret":')).toEqual(invalid("invalid-json"));
    expect(inspectAgentCard("[]")).toEqual(invalid("invalid-card"));
  });

  it("bounds raw input, interface and skill arrays, endpoint length and labels", () => {
    expect(inspectAgentCard(" ".repeat(64 * 1024 + 1))).toEqual(invalid("card-too-large"));
    expect(inspectAgentCard(modern({ supportedInterfaces: Array(17).fill(jsonrpc) }))).toEqual(
      invalid("invalid-interfaces"),
    );
    expect(inspectAgentCard(modern({ skills: Array(129).fill({}) }))).toEqual(
      invalid("invalid-card"),
    );
    expect(inspectAgentCard(modern({ name: "n".repeat(129) }))).toEqual(invalid("invalid-card"));
    for (const tenant of ["bad\u202evalue", "t".repeat(129)]) {
      expect(inspectAgentCard(modern({ supportedInterfaces: [{ ...jsonrpc, tenant }] }))).toEqual(
        invalid("invalid-interfaces"),
      );
    }
    expect(inspectAgentCard(legacy({ url: endpoint.padEnd(2049, "x") }))).toEqual(
      invalid("invalid-endpoint"),
    );
    expect(inspectAgentCard(modern({ capabilities: { streaming: "true" } }))).toEqual(
      invalid("invalid-card"),
    );
  });
});

it("negotiates text and structured results without enabling required extensions or unsupported input", () => {
  for (const make of [modern, legacy]) {
    for (const payload of [
      { defaultInputModes: ["image/png"] },
      { defaultOutputModes: ["audio/*"] },
      { capabilities: { extensions: [{ required: true, uri: "https://example.org/ext" }] } },
    ])
      expect(inspectAgentCard(make(payload), source)).toEqual(unsupported);
    expect(
      inspectAgentCard(
        make({
          defaultInputModes: ["text"],
          defaultOutputModes: ["TEXT/*", "image/png", "application/json"],
        }),
        source,
      ),
    ).toMatchObject({ acceptedOutputModes: ["text/plain", "text/markdown", "application/json"] });
    expect(inspectAgentCard(make({ defaultInputModes: [false] }), source)).toEqual(
      invalid("invalid-card"),
    );
  }
});
