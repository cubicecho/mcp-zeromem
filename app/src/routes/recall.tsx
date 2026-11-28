import type { Abstained, RecallRequest } from '@mcp-zeromem/shared';
import { createFileRoute } from '@tanstack/react-router';
import { CircleSlashIcon } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { FormField } from '@/components/form-field';
import { LoadError } from '@/components/load-state';
import { EvidenceList } from '@/components/memory/evidence-list';
import { ScopeSelect } from '@/components/memory/scope-select';
import { TraceView } from '@/components/memory/trace-view';
import { PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Search } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useRecall, useRecallTrace, useServerStatus } from '@/lib/queries';
import { formatUtcWindow } from '@/lib/utc-day';

export const Route = createFileRoute('/recall')({
  component: RecallPage,
});

/**
 * The playground runs every query with `detail: full`: this is where a person
 * judges a ranking, and the route and the per-hit sources are the judgement's
 * raw material.
 */
export function RecallPage() {
  const [text, setText] = useState('');
  const [topK, setTopK] = useState(5);
  const [excludeSession, setExcludeSession] = useState('');
  const [scope, setScope] = useState('');
  const scopes = useServerStatus().data?.engine.scopes;
  const [submitted, setSubmitted] = useState<RecallRequest | null>(null);
  const [mode, setMode] = useState<'evidence' | 'trace'>('evidence');
  const result = useRecall(mode === 'evidence' ? submitted : null);
  const trace = useRecallTrace(mode === 'trace' ? submitted : null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = text.trim();
    if (!query) {
      return;
    }
    setSubmitted({
      query,
      top_k: topK,
      detail: 'full',
      ...(excludeSession.trim() ? { exclude_session: excludeSession.trim() } : {}),
      ...(scope ? { scope } : {}),
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        className="px-0 pt-0"
        title="Recall"
        description="Ask memory a question and see what it returns, and why."
      />

      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex gap-2">
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Who owns the billing service on Heron?"
            aria-label="Query"
            autoFocus
          />
          <Button type="submit" disabled={result.isFetching} iconSlot={<Search />} content="Recall" />
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <FormField
            className="w-24"
            label="Top k"
            controlSlot={
              <Input
                type="number"
                min={1}
                max={50}
                value={topK}
                onChange={(event) => setTopK(Math.max(1, Math.min(50, Number(event.target.value) || 1)))}
              />
            }
          />
          <FormField
            className="w-64"
            label="Exclude session"
            controlSlot={
              <Input
                value={excludeSession}
                onChange={(event) => setExcludeSession(event.target.value)}
                placeholder="optional session id"
              />
            }
          />
          {scopes?.some((item) => item.scope !== '') && (
            <FormField
              className="w-64"
              label="Scope"
              controlSlot={(wired) => <ScopeSelect {...wired} scopes={scopes} value={scope} onValueChange={setScope} />}
            />
          )}
        </div>
      </form>

      {submitted && (
        <Tabs value={mode} onValueChange={(value) => setMode(value as 'evidence' | 'trace')}>
          <TabsList>
            <TabsTrigger value="evidence">Evidence</TabsTrigger>
            <TabsTrigger value="trace">Trace</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      {(result.isFetching || trace.isFetching) && <Skeleton className="h-32 w-full" />}
      {result.error && <LoadError what="the recall" error={result.error} onRetry={() => result.refetch()} />}
      {trace.error && <LoadError what="the trace" error={trace.error} onRetry={() => trace.refetch()} />}

      {mode === 'trace' && trace.data && !trace.isFetching && <TraceView trace={trace.data} />}

      {mode === 'evidence' && result.data && !result.isFetching && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              {result.data.evidence.length} of {result.data.considered} candidates in {result.data.took_ms} ms
            </span>
            {result.data.route?.views.map((view) => (
              <Badge key={view.view} variant="outline" title={`weight ${view.weight}`}>
                {view.view} · {view.candidates}
              </Badge>
            ))}
            {result.data.route?.profile.entities.length ? (
              <span>Entities: {result.data.route.profile.entities.join(', ')}</span>
            ) : null}
            {result.data.route?.profile.temporal && <Badge variant="secondary">temporal</Badge>}
            {result.data.route?.profile.history && <Badge variant="secondary">history</Badge>}
            {result.data.route?.profile.window && (
              <Badge variant="secondary">{formatUtcWindow(result.data.route.profile.window)}</Badge>
            )}
          </div>
          {result.data.abstained && <AbstainedNotice abstained={result.data.abstained} />}
          <EvidenceList evidence={result.data.evidence} />
        </div>
      )}
    </div>
  );
}

/**
 * The engine declined to answer. The evidence under this is the closest it
 * found, and without the notice a near miss reads like a hit.
 */
function AbstainedNotice({ abstained }: { abstained: Abstained }) {
  const missing = abstained.missing ?? [];
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-md border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm"
    >
      <CircleSlashIcon className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
      <div className="flex flex-col gap-1">
        <p className="font-medium">Memory does not hold the answer.</p>
        <p className="text-muted-foreground">
          {missing.length > 0
            ? `No turn mentions ${missing.join(', ')}.`
            : `Nothing matches this closely (best score ${abstained.best.toFixed(2)}).`}{' '}
          The turns below are the closest, and are probably not the answer.
        </p>
      </div>
    </div>
  );
}
