// The Surveys view (server): surveys this team can answer (and get paid for), then the team's own surveys
// with every answer in a table.
import { Badge, PeanutAmount } from '../../design-system/components.jsx';
import { formatDateTime } from '../../lib/event.js';
import SurveyAnswer from './SurveyAnswer.jsx';

export default function SurveysView({ surveys, playing }) {
  const { open, mine, answeredCount } = surveys;
  return (
    <>
      <section className="ex-section" aria-labelledby="sv-open">
        <h2 id="sv-open" className="ex-h">Answer and earn</h2>
        <p className="ex-note">Other teams pay for your answers. Your team can answer each survey once.{answeredCount ? ` You’ve answered ${answeredCount} that are still open.` : ''}</p>
        {!playing ? <p className="dash-alert">Surveys are for teams that have paid the entry fee.</p> : null}
        {open.length === 0 ? <p className="ex-empty">No surveys to answer right now.</p> : null}
        <ul className="sv-list">
          {open.map((s) => (
            <li key={s.id} className="sv-card">
              <div className="shop-top">
                <h3 className="shop-name">{s.buyer}</h3>
                <span className="sv-pay">Earn <PeanutAmount value={s.pay} size="sm" /></span>
              </div>
              <p className="shop-meta"><span>{s.answers} of {s.max} answers</span>{s.closesAt ? <span>Closes {formatDateTime(s.closesAt)}</span> : null}</p>
              {playing ? <SurveyAnswer survey={s} /> : null}
            </li>
          ))}
        </ul>
      </section>

      {mine.length ? (
        <section className="ex-section" aria-labelledby="sv-mine">
          <h2 id="sv-mine" className="ex-h">Your surveys</h2>
          {mine.map((s) => (
            <div key={s.id} className="sv-card">
              <div className="shop-meta">
                <Badge tone={s.closed ? 'cloud' : 'gain'}>{s.closed ? 'Closed' : 'Collecting answers'}</Badge>
                <span>{s.answers} of {s.max} answers</span>
                {!s.closed && s.closesAt ? <span>Closes {formatDateTime(s.closesAt)}</span> : null}
                {s.closed && s.refunded > 0 ? <span>{s.refunded.toLocaleString('en-US')} jellos refunded</span> : null}
              </div>
              <div className="sv-table-wrap">
                <table className="sv-table">
                  <thead>
                    <tr><th>Team</th>{s.questions.map((q) => <th key={q.position}>{q.prompt}</th>)}</tr>
                  </thead>
                  <tbody>
                    {s.responses.map((r) => (
                      <tr key={r.team}><td>{r.team}</td>{s.questions.map((q) => <td key={q.position}>{r.answers[q.position]}</td>)}</tr>
                    ))}
                    {s.responses.length === 0 ? <tr><td colSpan={s.questions.length + 1}>No answers yet.</td></tr> : null}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </section>
      ) : null}
    </>
  );
}
