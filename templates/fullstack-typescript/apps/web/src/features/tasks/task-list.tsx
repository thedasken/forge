import type { ListTasks200ItemsItem } from "@forge/client";
import { Button } from "@/components/ui/button";

type Task = ListTasks200ItemsItem;

interface DeleteConfirmation {
  id: string;
  error: string;
  cancel: () => void;
  confirm: () => void;
}

interface TaskListProps {
  tasks: Task[];
  pending: boolean;
  confirmation: DeleteConfirmation | undefined;
  onEdit: (task: Task) => void;
  onDelete: (task: Task) => void;
}

function focusCancel(button: HTMLButtonElement | null) {
  button?.focus();
}

export function TaskList({
  tasks,
  pending,
  confirmation,
  onEdit,
  onDelete,
}: TaskListProps) {
  return (
    <ul className="mt-4 divide-y divide-border border-y border-border">
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          task={task}
          pending={pending}
          confirmation={confirmation?.id === task.id ? confirmation : undefined}
          onEdit={() => onEdit(task)}
          onDelete={() => onDelete(task)}
        />
      ))}
    </ul>
  );
}

interface TaskRowProps {
  task: Task;
  pending: boolean;
  confirmation: DeleteConfirmation | undefined;
  onEdit: () => void;
  onDelete: () => void;
}

function TaskRow({
  task,
  pending,
  confirmation,
  onEdit,
  onDelete,
}: TaskRowProps) {
  return (
    <li className="py-4">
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
            onClick={onEdit}
          >
            Edit
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            aria-label={`Delete ${task.title}`}
            onClick={onDelete}
          >
            Delete
          </Button>
        </div>
      </div>
      {confirmation && (
        <div className="mt-3 space-y-3 rounded-md bg-muted p-3">
          <p className="text-sm wrap-anywhere">Delete “{task.title}”?</p>
          {confirmation.error && (
            <p role="alert" className="text-sm text-destructive">
              {confirmation.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              ref={focusCancel}
              type="button"
              variant="outline"
              disabled={pending}
              onClick={confirmation.cancel}
            >
              Cancel deletion
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={confirmation.confirm}
            >
              {pending ? "Deleting…" : "Confirm deletion"}
            </Button>
          </div>
        </div>
      )}
    </li>
  );
}
