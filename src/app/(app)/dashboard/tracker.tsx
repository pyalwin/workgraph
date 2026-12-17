import Link from 'next/link';
import type { TrackerData } from '@/lib/dashboard';

export function TrackerSection({data}: {data: TrackerData}) {
  return (
    <section className="tracker">
      <header className="tracker-head">
        <h2>Your week</h2>
      </header>

      <div className="tracker-grid">
        <Card title="Your open work" count={data.myItems.length}>
          {data.myItems.length === 0 ? (
            <Empty text="Nothing open is yours right now. " />
          ) : (
            <ul className="tracker-list">
              {data.myItems.map((it) => (
                <li key={it.id}>
                  <PriorityChip p={it.ai_priority} />
                  <a href={it.url ?? '#'} target="_blank" rel="noreferrer" className="tracker-item-link">
                    <span className="tracker-item-key">{it.source_id}</span>
                    <span className="tracker-item-title">{it.title}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Action items for you" count={data.myActions.length}>
          {data.myActions.length === 0 ? (
            <Empty text="No action items pinned to you. AI extracts these from issue bodies + comments." />
          ) : (
            <ul className="tracker-list">
              {data.myActions.map((a) => (
                <li key={a.id}>
                  <PriorityChip p={a.user_priority ?? a.ai_priority} />
                  <span className="tracker-item-title">
                    {a.text}
                    <span className="tracker-item-from">— {a.source_title.slice(0, 60)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Your goals" count={data.ownedGoals.length}>
          {data.ownedGoals.length === 0 ? (
            <Empty text="No goals owned by you yet. Create one or claim an AI-suggested goal." />
          ) : (
            <ul className="tracker-list">
              {data.ownedGoals.map((g) => {
                const pct = g.total_count > 0 ? Math.round((g.done_count / g.total_count) * 100) : 0;
                return (
                  <li key={g.id} className="tracker-goal">
                    <div className="tracker-goal-head">
                      <span className="tracker-item-title">{g.name}</span>
                      <span className="tracker-goal-pct">{pct}%</span>
                    </div>
                    <div className="tracker-goal-bar">
                      <div className="tracker-goal-bar-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="tracker-goal-meta">
                      {g.done_count}/{g.total_count} done
                      {g.target_at ? ` · due ${new Date(g.target_at).toLocaleDateString()}` : ''}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Card title="Watch this week" count={data.openAnomalies.length}>
          {data.openAnomalies.length === 0 ? (
            <Empty text="No anomalies detected. The weekly scan runs Mondays." />
          ) : (
            <ul className="tracker-list">
              {data.openAnomalies.map((a) => (
                <li key={a.id} className="tracker-anomaly">
                  <span className={`tracker-anomaly-kind tracker-anomaly-${a.kind}`}>
                    {a.kind.replace('_', ' ')}
                  </span>
                  <span className="tracker-item-title">{a.explanation ?? a.scope}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </section>
  );
}

function Card({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <article className="tracker-card">
      <div className="tracker-card-head">
        <h3>{title}</h3>
        <span className="tracker-card-count">{count}</span>
      </div>
      {children}
    </article>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="tracker-empty">{text}</p>;
}

function PriorityChip({ p }: { p: string | null | undefined }) {
  const v = (p ?? 'p3').toLowerCase();
  return <span className={`tracker-pri tracker-pri-${v}`}>{v}</span>;
}
