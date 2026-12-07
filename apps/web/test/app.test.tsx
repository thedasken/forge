import { healthOkResponse, httpErrorMessages } from "@forge/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { AppRoutes } from "@/app/app-routes";
import { createQueryClient } from "@/app/query-client";

function renderApp(initialPath = "/") {
  const client = createQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return () => {
    view.unmount();
    client.clear();
  };
}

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
  const dispose = renderApp();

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
    dispose();
  }
});

test("keeps the previous result visible during refresh, marks it stale on error, and confirms recovery", async () => {
  const refresh = Promise.withResolvers<Response>();
  const recovery = Promise.withResolvers<Response>();
  const live = healthOkResponse.parse({ status: "ok" });
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(live))
      .mockReturnValueOnce(refresh.promise)
      .mockReturnValueOnce(recovery.promise),
  );
  const user = userEvent.setup();
  const dispose = renderApp("/health");
  const confirmed = "API is responding. Status: ok.";
  const previous = "Last successful check: ok.";
  const refreshing = "Refreshing API health…";

  try {
    await screen.findByText(confirmed);
    const check = screen.getByRole<HTMLButtonElement>("button", {
      name: "Check again",
    });

    await user.click(check);
    expect(await screen.findByText(refreshing)).toBeTruthy();
    expect(screen.getByText(previous)).toBeTruthy();
    expect(screen.queryByText("Checking API health…")).toBeNull();
    expect(check.disabled).toBe(true);

    refresh.resolve(new Response(null, { status: 503 }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Health refresh failed. Current API availability is unknown.",
    );
    expect(screen.getByText(previous)).toBeTruthy();
    expect(screen.queryByText(confirmed)).toBeNull();
    expect(check.disabled).toBe(false);

    await user.click(check);
    expect(await screen.findByText(refreshing)).toBeTruthy();
    expect(screen.getByText(previous)).toBeTruthy();
    recovery.resolve(Response.json(live));
    await screen.findByText(confirmed);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(previous)).toBeNull();
    expect(screen.queryByText(refreshing)).toBeNull();
  } finally {
    dispose();
  }
});
