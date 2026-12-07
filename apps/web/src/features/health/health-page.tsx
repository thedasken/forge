import { useGetLiveness } from "@forge/client";
import { Button } from "@/components/ui/button";

export function HealthPage() {
  const health = useGetLiveness();

  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">API health</h1>
      <div className="mt-5 max-w-xl border-y border-border py-5">
        {health.isFetching ? (
          <p role="status" className="text-muted-foreground">
            Checking API health…
          </p>
        ) : health.isError ? (
          <p role="alert" className="text-destructive">
            Health check failed. {health.error.message}.
          </p>
        ) : health.isSuccess ? (
          <p role="status">API is responding. Status: {health.data.status}.</p>
        ) : (
          <p role="status">Waiting for a connection…</p>
        )}
      </div>
      <Button
        className="mt-4"
        disabled={health.isFetching}
        onClick={() => void health.refetch()}
      >
        Check again
      </Button>
    </>
  );
}
