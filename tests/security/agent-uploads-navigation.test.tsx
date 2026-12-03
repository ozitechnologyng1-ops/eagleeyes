import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import Agents from "../../src/pages/Agents";

const account = vi.hoisted(() => ({
  id: "agent-to-test",
  role: "national_admin",
  stateId: 24,
}));

vi.mock("../../src/context/AppContext", () => ({
  useApp: () => ({ user: account, stats: {}, locations: [] }),
  roleHierarchy: { national_admin: 5, state_admin: 4, lga_admin: 3, ward_admin: 2, pu_agent: 1 },
}));
vi.mock("../../src/components/AgentModal", () => ({ default: () => null }));
vi.mock("../../src/lib/supabase", () => ({ supabase: {} }));

function renderAgents(path: string) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[path]}>
      <Agents />
    </MemoryRouter>,
  );
}

describe("Result uploads navigation", () => {
  it("shows the visible Result uploads tab in the national agent directory", () => {
    account.role = "national_admin";
    const html = renderAgents("/agents");
    expect(html).toContain("Agent Management views");
    expect(html).toContain("Result uploads");
    expect(html).toContain("Search agents by name or phone");
    expect(html).not.toContain("Polling-unit submissions");
  });

  it("opens the uploads panel directly for national and Lagos regional admins", () => {
    for (const role of ["national_admin", "state_admin", "lga_admin", "ward_admin"]) {
      account.role = role;
      account.stateId = 24;
      const html = renderAgents("/agents?view=result-uploads");
      expect(html).toContain("Polling-unit submissions");
      expect(html).toContain("Location status");
      expect(html).not.toContain("Search agents by name or phone");
    }
  });

  it("keeps the directory visible if the account cannot review uploads", () => {
    account.role = "pu_agent";
    const html = renderAgents("/agents?view=result-uploads");
    expect(html).toContain("Search agents by name or phone");
    expect(html).not.toContain("Result uploads");
    expect(html).not.toContain("Polling-unit submissions");
  });
});
