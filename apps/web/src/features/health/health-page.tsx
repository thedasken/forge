import { useGetLiveness } from "@forge/client";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

export function HealthPage() {
  const health = useGetLiveness();
  const { data, isFetching, isPaused, isError } = health;

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">API health</h1>
      <div className="mt-5 max-w-xl border-y border-border py-5">
        <div role="status">
          {data && (
            <p>
              {isFetching || isPaused || isError
                ? `Last successful check: ${data.status}.`
                : `API is responding. Status: ${data.status}.`}
            </p>
          )}
          {isFetching && (
            <p className="text-muted-foreground">
              {data ? "Refreshing API health…" : "Checking API health…"}
            </p>
          )}
          {isPaused && (
            <p className="text-muted-foreground">Waiting for a connection…</p>
          )}
        </div>
        {isError && !isFetching && !isPaused && (
          <p role="alert" className="text-destructive">
            {data
              ? "Health refresh failed. Current API availability is unknown."
              : "Health check failed."}{" "}
            {health.error.message}.
          </p>
        )}
      </div>
      <Button
        type="button"
        className="mt-4"
        disabled={isFetching || isPaused}
        onClick={() => void health.refetch()}
      >
        <RefreshCw aria-hidden="true" />
        Check again
      </Button>
    </>
  );
}
