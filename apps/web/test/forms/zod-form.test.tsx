import { zodResolver } from "@hookform/resolvers/zod";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { expect, test, vi } from "vitest";
import { z } from "zod";

const fixtureSchema = z.object({
  label: z.string().trim().min(1, "Enter a label."),
});

function FixtureForm({
  onSubmit,
}: {
  onSubmit: (data: z.output<typeof fixtureSchema>) => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(fixtureSchema),
    defaultValues: { label: "" },
  });

  return (
    <form onSubmit={handleSubmit((data) => onSubmit(data))} noValidate>
      <label htmlFor="label">Label</label>
      <input
        id="label"
        aria-invalid={Boolean(errors.label)}
        aria-describedby={errors.label ? "label-error" : undefined}
        {...register("label")}
      />
      {errors.label && (
        <p id="label-error" role="alert">
          {errors.label.message}
        </p>
      )}
      <button type="submit">Submit</button>
    </form>
  );
}

test("Zod rejects whitespace and React Hook Form submits the normalized value", async () => {
  const submit = vi.fn();
  const user = userEvent.setup();
  render(<FixtureForm onSubmit={submit} />);
  const label = screen.getByRole("textbox", { name: "Label" });
  const button = screen.getByRole("button", { name: "Submit" });

  await user.type(label, "   ");
  await user.click(button);
  expect((await screen.findByRole("alert")).textContent).toBe("Enter a label.");
  expect(label.getAttribute("aria-invalid")).toBe("true");
  expect(submit).not.toHaveBeenCalled();

  await user.clear(label);
  await user.type(label, "  Example  ");
  await user.click(button);
  await waitFor(() =>
    expect(submit).toHaveBeenCalledExactlyOnceWith({ label: "Example" }),
  );
  expect(screen.queryByRole("alert")).toBeNull();
});
