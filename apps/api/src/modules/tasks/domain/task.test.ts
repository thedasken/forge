import { expect, test } from "vitest";
import { InvalidTask, taskChanges, taskDetails } from "./task.js";

test("normalizes titles and defaults new tasks to incomplete", () => {
  expect(taskDetails({ title: "  Ship Forge  " })).toEqual({
    title: "Ship Forge",
    completed: false,
  });
  expect(
    taskDetails({ title: "x".repeat(120), completed: true }).completed,
  ).toBe(true);
});

test.each(["", "   ", "x".repeat(121)])(
  "rejects an invalid title (%j) on create and update",
  (title) => {
    expect(() => taskDetails({ title })).toThrow(InvalidTask);
    expect(() => taskChanges({ title })).toThrow(InvalidTask);
  },
);

test("rejects empty updates and preserves an explicit false", () => {
  expect(() => taskChanges({})).toThrow(InvalidTask);
  expect(taskChanges({ completed: false })).toEqual({ completed: false });
});
