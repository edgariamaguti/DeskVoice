import { describe, expect, it } from "vitest";
import { tool } from "../../test/mcp-server";
import { mcpToolFingerprint } from "./client";
import type { McpToolSnapshot, RegisteredMcpServer } from "./servers";
import { mcpTools } from "./tool";

const snapshot = (name: string, extra: Partial<McpToolSnapshot>): McpToolSnapshot => {
  const base = tool(name);
  return { name, description: base.description, inputSchema: base.inputSchema, fingerprint: mcpToolFingerprint(base), allowed: true, writes: false, needsApproval: false, supported: true, ...extra };
};

const server: RegisteredMcpServer = {
  slug: "erp",
  label: "ERP da loja",
  url: "https://mcp.example.com/mcp",
  fetchedAt: "2030-05-10T12:00:00.000Z",
  tools: [snapshot("abrir_chamado", { writes: true }), snapshot("pedir_estorno", { needsApproval: true }), snapshot("ver_estoque", {})],
};

describe("mcpTools e a sessão sem efeitos reais", () => {
  it("a ferramenta que escreve ou pede aprovação sai com effect outside; a só de leitura, sem ele", () => {
    const effects = Object.fromEntries(mcpTools(server).map((item) => [item.name, item.effect]));

    expect(effects).toEqual({ erp__abrir_chamado: "outside", erp__pedir_estorno: "outside", erp__ver_estoque: undefined });
  });
});
