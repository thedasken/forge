import { NavLink, Outlet, Route, Routes } from "react-router";
import { HealthPage } from "@/features/health/health-page";

import { TasksPage } from "@/features/tasks/tasks-page";

function AppShell() {
  const linkClass =
    "rounded-sm underline-offset-4 hover:underline aria-[current=page]:font-semibold aria-[current=page]:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

  return (
    <>
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-8 gap-y-2 px-5 py-4">
          <span className="text-lg font-semibold">Forge</span>
          <nav aria-label="Main" className="flex gap-5 text-sm">
            <NavLink className={linkClass} to="/" end>
              Home
            </NavLink>
            <NavLink className={linkClass} to="/health">
              API health
            </NavLink>
            <NavLink className={linkClass} to="/tasks">
              Tasks
            </NavLink>
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-5 py-10 sm:py-14">
        <Outlet />
      </main>
    </>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route
          index
          element={
            <h1 className="text-3xl font-semibold tracking-tight">Forge</h1>
          }
        />
        <Route path="health" element={<HealthPage />} />
        <Route path="tasks" element={<TasksPage />} />
        <Route
          path="*"
          element={
            <h1 className="text-3xl font-semibold tracking-tight">
              Page not found
            </h1>
          }
        />
      </Route>
    </Routes>
  );
}
