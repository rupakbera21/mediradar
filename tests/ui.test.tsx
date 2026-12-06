import React from "react";

jest.mock("lucide-react", () => {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        const IconMock = (props: Record<string, unknown>) =>
          React.createElement("svg", { ...props, "data-icon": String(prop) });
        return IconMock;
      },
    }
  );
});

import { render, screen } from "@testing-library/react";
import { axe, toHaveNoViolations } from "jest-axe";
import { BrandLogo } from "@/components/BrandLogo";
import { RiskBadge } from "@/components/RiskBadge";
import { WorkspaceApp } from "@/components/WorkspaceApp";

expect.extend(toHaveNoViolations);

describe("MediRadar UI & Accessibility", () => {
  test("BrandLogo renders full and icon variants with preserved proportions", () => {
    const { container } = render(
      <div>
        <BrandLogo variant="full" surface="light" height={32} />
        <BrandLogo variant="icon" height={24} />
      </div>
    );
    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]?.getAttribute("src")).toContain("MediRadar_Light_Mode.svg");
    expect(imgs[1]?.getAttribute("src")).toContain("MediRadar_Tab_Icon.svg");
  });

  test("RiskBadge renders accessible label alongside icon", () => {
    render(<RiskBadge tier="critical" />);
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });

  test("WorkspaceApp renders Command Center with zero axe violations", async () => {
    const { container } = render(<WorkspaceApp initialEvalReport={null} />);
    expect(screen.getByRole("heading", { name: "Command Center" })).toBeInTheDocument();
    expect(screen.getByText("Simulated Network")).toBeInTheDocument();
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
