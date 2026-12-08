import { existsSync } from "node:fs";
import { join } from "node:path";
import { knownRules, type Violation } from "./rules.ts";

export interface ArchitectureException {
  ruleId: string;
  /** Exact project-relative source file. */
  from: string;
  /**
   * Exact project-relative target file, package name or finding identity. For
   * ARCH-DYNAMIC it is the `dynamic:<import|require>:<hash>` identity of one
   * exact argument expression, as printed by the incomplete-analysis issue.
   */
  to: string;
  reason: string;
  /** Versioned justification: a repository-relative Markdown path, optionally with #anchor. */
  reference: string;
}

const keys = ["ruleId", "from", "to", "reason", "reference"] as const;
const unsafe = /[*?[\]{}\\\p{Cc}\s]/u;
const pathLike = (value: string) =>
  value !== "" &&
  !value.startsWith("/") &&
  value
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== "..");

/** Strict validation; any problem makes the whole verification configuration invalid. */
export function validateExceptions(
  entries: unknown,
  root: string,
): { valid: ArchitectureException[]; errors: string[] } {
  const errors: string[] = [];
  const valid: ArchitectureException[] = [];
  if (!Array.isArray(entries))
    return { valid, errors: ["The exception registry must be an array."] };
  const seen = new Set<string>();
  entries.forEach((entry: unknown, index) => {
    const label = `Exception #${index + 1}`;
    const record = entry as Record<string, unknown> | null;
    if (
      typeof record !== "object" ||
      record === null ||
      Object.keys(record).sort().join() !== [...keys].sort().join() ||
      keys.some((key) => typeof record[key] !== "string")
    ) {
      errors.push(`${label} must have exactly ${keys.join(", ")} as strings.`);
      return;
    }
    const exception = record as unknown as ArchitectureException;
    const problems: string[] = [];
    if (!knownRules.includes(exception.ruleId))
      problems.push(
        `rule "${exception.ruleId}" is unknown or not an enforceable rule (ARCH-01 to ARCH-13, ARCH-DYNAMIC)`,
      );
    for (const field of ["from", "to"] as const) {
      const value = exception[field];
      if (value === "" || unsafe.test(value))
        problems.push(
          `${field} must be exact: no wildcards, whitespace or backslashes`,
        );
    }
    if (!pathLike(exception.from))
      problems.push("from must be a project-relative file path");
    if (exception.reason.trim().length < 15)
      problems.push(
        "reason must explain the exception (at least 15 characters)",
      );
    const [path = "", anchor] = exception.reference.split("#");
    if (
      !/^[A-Za-z0-9._/-]+\.md$/.test(path) ||
      !pathLike(path) ||
      (anchor !== undefined && !/^[a-z0-9-]+$/.test(anchor)) ||
      !existsSync(join(root, path))
    )
      problems.push("reference must name an existing repository Markdown file");
    const key = [exception.ruleId, exception.from, exception.to].join("\0");
    if (seen.has(key)) problems.push("duplicates another exception");
    seen.add(key);
    if (problems.length) errors.push(`${label}: ${problems.join("; ")}.`);
    else valid.push(exception);
  });
  return { valid, errors };
}

export interface Applied {
  exception: ArchitectureException;
  violation: Violation;
}

/** An exception suppresses only violations with its exact rule, source and target. */
export function applyExceptions(
  violations: readonly Violation[],
  exceptions: readonly ArchitectureException[],
) {
  const remaining: Violation[] = [];
  const applied: Applied[] = [];
  const used = new Set<ArchitectureException>();
  for (const violation of violations) {
    const exception = exceptions.find(
      (entry) =>
        entry.ruleId === violation.ruleId &&
        entry.from === violation.from &&
        entry.to === violation.to,
    );
    if (exception) {
      used.add(exception);
      applied.push({ exception, violation });
    } else remaining.push(violation);
  }
  return {
    remaining,
    applied,
    unused: exceptions.filter((exception) => !used.has(exception)),
  };
}
