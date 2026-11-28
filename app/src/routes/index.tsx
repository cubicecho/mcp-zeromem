import { createFileRoute } from '@tanstack/react-router';
import { LoadError } from '@/components/load-state';
import { EmbedderBanner } from '@/components/memory/embedder-banner';
import { PageHeader } from '@/components/page-header';
import { StatTile } from '@/components/stat-tile';
import { Skeleton } from '@/components/ui/skeleton';
import { GrowthCharts } from '@/components/viz/growth-charts';
import { formatCount, formatDuration } from '@/lib/format';
import { useServerStatus } from '@/lib/queries';

export const Route = createFileRoute('/')({
  component: OverviewPage,
});

export function OverviewPage() {
  const status = useServerStatus();
  const { data, isPending, error } = status;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader className="px-0 pt-0" title="Overview" description="What the memory store holds right now." />

      {isPending && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </div>
      )}

      {error && <LoadError what="the server status" error={error} onRetry={() => status.refetch()} />}

      {data && <EmbedderBanner stats={data.engine} />}

      {data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile label="Turns" value={formatCount(data.engine.turns)} />
            <StatTile label="Sessions" value={formatCount(data.engine.sessions)} />
            <StatTile
              label="Entities"
              value={formatCount(data.engine.entities)}
              hint={`${formatCount(data.engine.edges)} co-occurrence edges`}
            />
            <StatTile
              label="Timeline"
              value={formatCount(data.engine.windows)}
              hint={`windows · ${formatCount(data.engine.episodes)} episodes`}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatTile
              label="Embeddings"
              value={formatCount(data.engine.embeddings)}
              hint={data.engine.embedder ?? 'no embedder'}
            />
            <StatTile
              label="Generation"
              value={String(data.engine.generation)}
              hint={`schema v${data.engine.schema_version}`}
            />
            <StatTile
              label="Uptime"
              value={formatDuration(data.uptimeSeconds)}
              hint={`v${data.version}${data.readOnly ? ' · read-only' : ''}`}
            />
            <StatTile label="Auth" value={data.authEnabled ? 'token' : 'open'} hint="bearer token on /mcp and /api" />
          </div>
        </>
      )}

      {data && <GrowthCharts />}

      {data && <p className="text-xs text-muted-foreground">Store: {data.engine.home}</p>}
    </div>
  );
}
