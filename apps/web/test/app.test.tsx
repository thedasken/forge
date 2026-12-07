import { healthOkResponse, httpErrorMessages } from "@forge/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { AppRoutes } from "@/app/app-routes";
import { createQueryClient } from "@/app/query-client";

test("navigates to API health, renders loading and errors, and recovers on retry", async () => {
  const request = Promise.withResolvers<Response>();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockReturnValueOnce(request.promise)
    .mockResolvedValueOnce(
      Response.json(healthOkResponse.parse({ status: "ok" })),
    );
  vi.stubGlobal("fetch", fetch);

  const user = userEvent.setup();
  const client = createQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  try {
    expect(screen.getByRole("heading", { name: "Forge" })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();

    const healthLink = screen.getByRole("link", { name: "API health" });
    await user.click(healthLink);
    expect(healthLink.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "API health" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Checking API health…");
    const retry = screen.getByRole<HTMLButtonElement>("button", {
      name: "Check again",
    });
    expect(retry.disabled).toBe(true);
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/health/live");

    request.resolve(
      Response.json(
        { code: "INTERNAL_ERROR", message: "Private upstream detail" },
        { status: 500 },
      ),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      httpErrorMessages.INTERNAL_ERROR,
    );
    expect(screen.queryByText(/Private upstream detail/)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);

    await user.click(retry);
    expect((await screen.findByRole("status")).textContent).toBe(
      "API is responding. Status: ok.",
    );
    expect(fetch).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("link", { name: "Home" }));
    expect(screen.getByRole("heading", { name: "Forge" })).toBeTruthy();
  } finally {
    view.unmount();
    client.clear();
  }
});
