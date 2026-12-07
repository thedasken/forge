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
import { updateTaskRequest } from "@forge/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type TaskDraft, TaskForm } from "./task-form";
import { TaskList } from "./task-list";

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

  async function saveTask({ title, completed = false }: TaskDraft) {
    if (!editing) {
      return mutate("create", () =>
        create.mutateAsync({ data: { title, completed } }),
      );
    }

    // Compare the normalized form output with the snapshot taken when editing began.
    const changes = {
      ...(title !== editing.title && { title }),
      ...(completed !== editing.completed && { completed }),
    };
    if (Object.keys(changes).length === 0) {
      setNotice("No changes to save.");
      setMutationError("");
      return false;
    }
    const result = updateTaskRequest.safeParse(changes);
    if (!result.success) {
      setMutationError(
        result.error.issues[0]?.message ?? "Invalid task changes.",
      );
      return false;
    }
    const data = {
      ...(result.data.title !== undefined && {
        title: result.data.title,
      }),
      ...(result.data.completed !== undefined && {
        completed: result.data.completed,
      }),
    };
    return mutate(
      "edit",
      () => update.mutateAsync({ id: editing.id, data }),
      editing.id,
    );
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
          onSave={saveTask}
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
          <TaskList
            tasks={list.data.items}
            pending={pending}
            confirmation={
              selection?.action === "delete"
                ? {
                    id: selection.task.id,
                    error: mutationError,
                    cancel: () => {
                      select();
                      heading.current?.focus();
                    },
                    confirm: () => {
                      const { id } = selection.task;
                      void mutate(
                        "delete",
                        () => remove.mutateAsync({ id }),
                        id,
                      );
                    },
                  }
                : undefined
            }
            onEdit={(task) => select({ action: "edit", task })}
            onDelete={(task) => select({ action: "delete", task })}
          />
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
