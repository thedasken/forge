import {
  getGetTaskQueryKey,
  getListTasksQueryKey,
  type ListTasks200ItemsItem,
  useCreateTask,
  useDeleteTask,
  useListTasks,
  useUpdateTask,
} from "@forge/client";
import { ForgeRequestError } from "@forge/client/errors";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TaskForm } from "./task-form";

const pageSize = 20;
type Task = ListTasks200ItemsItem;
type Selection = { action: "edit" | "delete"; task: Task };

export function TasksPage() {
  const [offset, setOffset] = useState(0);
  const [selection, setSelection] = useState<Selection>();
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState("");
  const [notice, setNotice] = useState("");
  const locked = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusCancel = useCallback((button: HTMLButtonElement | null) => {
    button?.focus();
  }, []);
  const queryClient = useQueryClient();

  const list = useListTasks({ limit: pageSize, offset });
  const create = useCreateTask();
  const update = useUpdateTask();
  const remove = useDeleteTask();
  const editing = selection?.action === "edit" ? selection.task : undefined;

  function select(next?: Selection) {
    setSelection(next);
    setMutationError("");
    setNotice("");
  }

  async function mutate(
    action: "create" | "edit" | "delete",
    request: () => Promise<unknown>,
    id?: string,
  ) {
    if (locked.current) return false;
    locked.current = true;
    setPending(true);
    setNotice("");
    setMutationError("");
    try {
      await request();
      setSelection(undefined);
      if (action === "create") setOffset(0);
      if (action === "delete" && list.data?.items.length === 1) {
        setOffset(Math.max(0, offset - pageSize));
      }
      if (action !== "create") heading.current?.focus();
      setNotice(
        action === "create"
          ? "Task added."
          : action === "edit"
            ? "Task updated."
            : "Task deleted.",
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListTasksQueryKey() }),
        id &&
          queryClient.invalidateQueries({ queryKey: getGetTaskQueryKey(id) }),
      ]);
      return true;
    } catch (error) {
      const reason =
        error instanceof ForgeRequestError
          ? error.failure.kind === "http" && error.failure.status === 404
            ? "This task no longer exists"
            : error.message
          : "Unexpected error";
      setMutationError(
        `Could not ${action === "edit" ? "save" : action} task. ${reason}.`,
      );
      return false;
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  return (
    <>
      <h1
        ref={heading}
        tabIndex={-1}
        className="text-3xl font-semibold tracking-tight"
      >
        Tasks
      </h1>
      <section
        aria-labelledby="task-form-heading"
        className="mt-6 rounded-xl border border-border bg-card p-4 sm:p-5"
      >
        <h2 id="task-form-heading" className="mb-4 text-lg font-semibold">
          {editing ? "Edit task" : "New task"}
        </h2>
        <TaskForm
          key={editing?.id ?? "new"}
          {...(editing ? { initial: editing } : {})}
          disabled={pending || selection?.action === "delete"}
          onCancel={() => {
            select();
            heading.current?.focus();
          }}
          onSave={({ title, completed = false }) => {
            const data = { title, completed };
            return editing
              ? mutate(
                  "edit",
                  () => update.mutateAsync({ id: editing.id, data }),
                  editing.id,
                )
              : mutate("create", () => create.mutateAsync({ data }));
          }}
        />
        {mutationError && selection?.action !== "delete" && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {mutationError}
          </p>
        )}
      </section>

      <section aria-labelledby="task-list-heading" className="mt-10">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="task-list-heading" className="text-lg font-semibold">
            Task list
          </h2>
          <Button
            type="button"
            variant="outline"
            disabled={list.isFetching || list.isPaused || pending}
            onClick={() => void list.refetch()}
          >
            {list.isError ? "Retry list" : "Refresh"}
          </Button>
        </div>
        <div role="status" className="mt-2 text-sm text-muted-foreground">
          {notice && <p>{notice}</p>}
          {list.isPaused && <p>Waiting for a connection…</p>}
          {list.isFetching && (
            <p>{list.data ? "Refreshing tasks…" : "Loading tasks…"}</p>
          )}
        </div>
        {list.isError && !list.isFetching && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {list.data
              ? "Could not refresh tasks. Showing the last loaded list."
              : "Could not load tasks."}{" "}
            {list.error.message}.
          </p>
        )}
        {list.data?.items.length === 0 && (
          <p className="mt-4 border-y border-border py-5 text-sm text-muted-foreground">
            {offset === 0
              ? "No tasks yet. Add a task to get started."
              : "No tasks on this page."}
          </p>
        )}
        {list.data && list.data.items.length > 0 && (
          <ul className="mt-4 divide-y divide-border border-y border-border">
            {list.data.items.map((task) => (
              <li key={task.id} className="py-4">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1 wrap-anywhere">
                    <p className="font-medium">{task.title}</p>
                    <p className="text-sm text-muted-foreground">
                      {task.completed ? "Completed" : "Incomplete"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={pending}
                      aria-label={`Edit ${task.title}`}
                      onClick={() => select({ action: "edit", task })}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={pending}
                      aria-label={`Delete ${task.title}`}
                      onClick={() => select({ action: "delete", task })}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
                {selection?.action === "delete" &&
                  selection.task.id === task.id && (
                    <div className="mt-3 space-y-3 rounded-md bg-muted p-3">
                      <p className="text-sm wrap-anywhere">
                        Delete “{task.title}”?
                      </p>
                      {mutationError && (
                        <p role="alert" className="text-sm text-destructive">
                          {mutationError}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          ref={focusCancel}
                          type="button"
                          variant="outline"
                          disabled={pending}
                          onClick={() => {
                            select();
                            heading.current?.focus();
                          }}
                        >
                          Cancel deletion
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={pending}
                          onClick={() =>
                            void mutate(
                              "delete",
                              () => remove.mutateAsync({ id: task.id }),
                              task.id,
                            )
                          }
                        >
                          {pending ? "Deleting…" : "Confirm deletion"}
                        </Button>
                      </div>
                    </div>
                  )}
              </li>
            ))}
          </ul>
        )}
        {(offset > 0 || list.data?.hasMore) && (
          <nav
            aria-label="Task pages"
            className="mt-4 flex flex-wrap items-center gap-3"
          >
            <Button
              type="button"
              variant="outline"
              disabled={pending || offset === 0}
              onClick={() => {
                select();
                setOffset(offset - pageSize);
              }}
            >
              Previous
            </Button>
            <span className="text-sm tabular-nums">
              Page {offset / pageSize + 1}
            </span>
            <Button
              type="button"
              variant="outline"
              disabled={pending || !list.data?.hasMore}
              onClick={() => {
                select();
                setOffset(offset + pageSize);
              }}
            >
              Next
            </Button>
          </nav>
        )}
      </section>
    </>
  );
}
