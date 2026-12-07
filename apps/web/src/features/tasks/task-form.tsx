import { createTaskRequest, updateTaskRequest } from "@forge/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useId } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { Button } from "@/components/ui/button";

type TaskDraft = z.output<typeof createTaskRequest>;
const editTaskForm = createTaskRequest.and(updateTaskRequest);

interface TaskFormProps {
  initial?: TaskDraft;
  disabled: boolean;
  onSave: (draft: TaskDraft) => Promise<boolean>;
  onCancel: () => void;
}

export function TaskForm({
  initial,
  disabled,
  onSave,
  onCancel,
}: TaskFormProps) {
  const titleId = useId();
  const errorId = useId();
  const editing = initial !== undefined;
  const { register, handleSubmit, reset, setFocus, formState } =
    useForm<TaskDraft>({
      resolver: zodResolver(editing ? editTaskForm : createTaskRequest),
      defaultValues: {
        title: initial?.title ?? "",
        completed: initial?.completed ?? false,
      },
    });
  const { errors, isSubmitting } = formState;

  useEffect(() => {
    if (editing) setFocus("title");
  }, [editing, setFocus]);

  return (
    <form
      noValidate
      aria-label={editing ? "Edit task" : "New task"}
      onSubmit={handleSubmit(async (draft) => {
        if ((await onSave(draft)) && !editing) reset();
      })}
    >
      <fieldset disabled={disabled || isSubmitting} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={titleId} className="block text-sm font-medium">
            Title
          </label>
          <input
            id={titleId}
            required
            className="h-10 w-full rounded-md border border-input bg-background px-3 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive"
            aria-invalid={Boolean(errors.title)}
            aria-describedby={errors.title ? errorId : undefined}
            {...register("title")}
          />
          {errors.title && (
            <p id={errorId} role="alert" className="text-sm text-destructive">
              {errors.title.message}
            </p>
          )}
        </div>
        <label className="flex min-h-8 w-fit items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary focus-visible:outline-ring"
            {...register("completed")}
          />
          Completed
        </label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit">
            {isSubmitting ? "Saving…" : editing ? "Save changes" : "Add task"}
          </Button>
          {editing && (
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel edit
            </Button>
          )}
        </div>
      </fieldset>
    </form>
  );
}
