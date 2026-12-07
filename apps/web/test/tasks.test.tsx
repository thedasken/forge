import { getGetTaskQueryKey, getListTasksQueryKey } from "@forge/client";
import {
  createTaskRequest,
  taskResponse,
  updateTaskRequest,
} from "@forge/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { AppRoutes } from "@/app/app-routes";
import { createQueryClient } from "@/app/query-client";

const example = taskResponse.parse({
  id: "94aebb0a-654a-4b63-859f-0e14f9a75078",
  title: "Ship Forge",
  completed: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

function renderTasks() {
  const client = createQueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/tasks"]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    client,
    dispose: () => {
      view.unmount();
      client.clear();
    },
  };
}

test("validates, creates, edits and confirms deletion through generated hooks", async ({
  onTestFinished,
}) => {
  const initial = Promise.withResolvers<Response>();
  const creating = Promise.withResolvers<void>();
  const deleting = Promise.withResolvers<void>();
  const posts: unknown[] = [];
  const patches: unknown[] = [];
  let deletes = 0;
  let task: typeof example | undefined;
  let reads = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const request = new Request(
      new URL(String(url), "http://forge.test"),
      init,
    );
    switch (request.method) {
      case "GET":
        reads++;
        if (reads === 1) return initial.promise;
        return Response.json({ items: task ? [task] : [], hasMore: false });
      case "POST": {
        expect(request.url).toBe("http://forge.test/api/tasks");
        const body: unknown = await request.json();
        posts.push(body);
        const { title } = createTaskRequest.parse(body);
        await creating.promise;
        task = { ...example, title };
        return Response.json(task, { status: 201 });
      }
      case "PATCH": {
        expect(request.url).toBe(`http://forge.test/api/tasks/${example.id}`);
        const body: unknown = await request.json();
        patches.push(body);
        task = taskResponse.parse({
          ...task,
          ...updateTaskRequest.parse(body),
        });
        return Response.json(task);
      }
      case "DELETE":
        expect(request.url).toBe(`http://forge.test/api/tasks/${example.id}`);
        deletes++;
        await deleting.promise;
        task = undefined;
        return new Response(null, { status: 204 });
      default:
        throw new Error(`Unexpected method ${request.method}`);
    }
  });
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const { client, dispose } = renderTasks();
  onTestFinished(dispose);
  expect(screen.getByText("Loading tasks…")).toBeTruthy();
  initial.resolve(Response.json({ items: [], hasMore: false }));
  await screen.findByText(/No tasks yet/);

  const title = screen.getByRole("textbox", { name: "Title" });
  await user.click(screen.getByRole("button", { name: "Add task" }));
  await screen.findByRole("alert");
  expect(title.getAttribute("aria-invalid")).toBe("true");
  expect(posts).toHaveLength(0);
  await user.type(title, "  Ship Forge  ");
  const form = screen.getByRole("form", { name: "New task" });
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(
    (
      await screen.findByRole<HTMLButtonElement>("button", { name: "Saving…" })
    ).matches(":disabled"),
  ).toBe(true);
  await waitFor(() =>
    expect(posts).toEqual([{ title: "Ship Forge", completed: false }]),
  );
  creating.resolve();
  await screen.findByText("Ship Forge");
  expect(screen.getByText("Task added.")).toBeTruthy();
  expect(reads).toBe(2);

  const detail = getGetTaskQueryKey(example.id);
  const otherPage = getListTasksQueryKey({ limit: 20, offset: 20 });
  client.setQueryData(detail, example);
  client.setQueryData(otherPage, { items: [], hasMore: false });
  await user.click(screen.getByRole("button", { name: "Edit Ship Forge" }));
  const editTitle = screen.getByRole("textbox", { name: "Title" });
  expect(document.activeElement).toBe(editTitle);
  expect(
    screen.getByRole("button", { name: "Save changes" }).matches(":disabled"),
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect(patches).toEqual([]);

  await user.type(editTitle, "  ");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save changes" }).matches(":disabled"),
    ).toBe(false),
  );
  expect(patches).toEqual([]);

  await user.clear(editTitle);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("alert");
  expect(patches).toHaveLength(0);
  await user.type(editTitle, "Review Forge");
  // Simulate another writer completing the task while this title edit is open.
  task = { ...example, completed: true };
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Review Forge");
  expect(screen.getByText("Task updated.")).toBeTruthy();
  expect(patches).toEqual([{ title: "Review Forge" }]);
  expect(within(screen.getByRole("list")).getByText("Completed")).toBeTruthy();
  expect(client.getQueryState(detail)?.isInvalidated).toBe(true);
  expect(client.getQueryState(otherPage)?.isInvalidated).toBe(true);
  expect(reads).toBe(3);

  await user.click(screen.getByRole("button", { name: "Edit Review Forge" }));
  await user.click(screen.getByRole("checkbox", { name: "Completed" }));
  // A concurrent rename must survive a completion-only edit.
  task = { ...example, title: "Rename from another session", completed: true };
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Rename from another session");
  expect(screen.getByText("Incomplete")).toBeTruthy();
  expect(patches).toEqual([{ title: "Review Forge" }, { completed: false }]);

  await user.click(
    screen.getByRole("button", { name: "Delete Rename from another session" }),
  );
  expect(deletes).toBe(0);
  const cancel = screen.getByRole("button", { name: "Cancel deletion" });
  expect(document.activeElement).toBe(cancel);
  await user.click(cancel);
  expect(screen.queryByRole("button", { name: "Confirm deletion" })).toBeNull();
  expect(deletes).toBe(0);
  await user.click(
    screen.getByRole("button", { name: "Delete Rename from another session" }),
  );
  await user.dblClick(screen.getByRole("button", { name: "Confirm deletion" }));
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Deleting…" })
      .disabled,
  ).toBe(true);
  expect(deletes).toBe(1);
  deleting.resolve();
  await screen.findByText(/No tasks yet/);
  expect(screen.getByText("Task deleted.")).toBeTruthy();
  expect(reads).toBe(5);
});

test("retries list and mutation errors and keeps tasks visible during a background refresh", async ({
  onTestFinished,
}) => {
  const refresh = Promise.withResolvers<Response>();
  const error = () =>
    Response.json(
      { code: "INTERNAL_ERROR", message: "private details" },
      { status: 500 },
    );
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockImplementationOnce(async () => error())
      .mockResolvedValueOnce(
        Response.json({ items: [example], hasMore: false }),
      )
      .mockReturnValueOnce(refresh.promise)
      .mockResolvedValueOnce(
        Response.json({ items: [example], hasMore: false }),
      )
      .mockImplementationOnce(async () => error())
      .mockResolvedValueOnce(
        Response.json({ ...example, title: "Try again" }, { status: 201 }),
      )
      .mockResolvedValueOnce(
        Response.json({
          items: [{ ...example, title: "Try again" }],
          hasMore: false,
        }),
      ),
  );
  const user = userEvent.setup();
  const { dispose } = renderTasks();
  onTestFinished(dispose);

  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not load tasks.",
  );
  await user.click(screen.getByRole("button", { name: "Retry list" }));
  await screen.findByText("Ship Forge");
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Refreshing tasks…");
  expect(screen.getByText("Ship Forge")).toBeTruthy();
  refresh.resolve(error());
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Showing the last loaded list.",
  );
  expect(screen.getByText("Ship Forge")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Retry list" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

  const title = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Title",
  });
  await user.type(title, "Try again");
  await user.click(screen.getByRole("button", { name: "Add task" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not create task. Internal server error.",
  );
  expect(screen.queryByText("private details")).toBeNull();
  expect(title.value).toBe("Try again");
  await user.click(screen.getByRole("button", { name: "Add task" }));
  await screen.findByText("Try again");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(title.value).toBe("");
});

test("navigates list pages, invalidates the previous page after an edit and returns after deleting the last row", async ({
  onTestFinished,
}) => {
  const firstPage = Array.from({ length: 20 }, (_, index) => ({
    ...example,
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    title: `First page task ${index + 1}`,
  }));
  let lastTask: typeof example | undefined = {
    ...example,
    title: "Only task on page two",
  };
  let failDelete = true;
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    const request = new Request(
      new URL(String(url), "http://forge.test"),
      init,
    );
    if (request.method === "GET") {
      const offset = new URL(request.url).searchParams.get("offset");
      expect(new URL(request.url).searchParams.get("limit")).toBe("20");
      expect(["0", "20"]).toContain(offset);
      return Response.json(
        offset === "0"
          ? { items: firstPage, hasMore: lastTask !== undefined }
          : { items: lastTask ? [lastTask] : [], hasMore: false },
      );
    }
    expect(new URL(request.url).pathname).toBe(`/api/tasks/${example.id}`);
    if (request.method === "PATCH") {
      lastTask = taskResponse.parse({
        ...lastTask,
        ...updateTaskRequest.parse(await request.json()),
      });
      return Response.json(lastTask);
    }
    expect(request.method).toBe("DELETE");
    if (failDelete) {
      failDelete = false;
      return Response.json(
        { code: "INTERNAL_ERROR", message: "Private detail" },
        { status: 500 },
      );
    }
    lastTask = undefined;
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const { client, dispose } = renderTasks();
  onTestFinished(dispose);

  const firstPageKey = getListTasksQueryKey({ limit: 20, offset: 0 });
  await screen.findByText("First page task 20");
  expect(
    screen.getByRole("button", { name: "Previous" }).matches(":disabled"),
  ).toBe(true);
  await user.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("Only task on page two");
  expect(screen.getByText("Page 2")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Next" }).matches(":disabled"),
  ).toBe(true);
  expect(screen.queryByText("First page task 20")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Previous" }));
  await screen.findByText("First page task 20");
  expect(screen.getByText("Page 1")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(
    await screen.findByRole("button", { name: "Edit Only task on page two" }),
  );

  await user.click(screen.getByRole("checkbox", { name: "Completed" }));
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByText("Task updated.");
  await within(screen.getByRole("list")).findByText("Completed");
  expect(client.getQueryState(firstPageKey)?.isInvalidated).toBe(true);
  expect(screen.getByText("Page 2")).toBeTruthy();

  await user.click(
    screen.getByRole("button", { name: "Delete Only task on page two" }),
  );
  await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not delete task.",
  );
  expect(screen.getByText("Page 2")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Confirm deletion" }));
  await screen.findByText("Task deleted.");
  await screen.findByText("First page task 20");
  await waitFor(() =>
    expect(client.getQueryState(firstPageKey)?.data).toEqual({
      items: firstPage,
      hasMore: false,
    }),
  );
  expect(screen.queryByRole("navigation", { name: "Task pages" })).toBeNull();
  expect(screen.queryByText("Only task on page two")).toBeNull();
});
