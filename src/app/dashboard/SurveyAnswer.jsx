'use client';

import { useState, useTransition } from 'react';
import { Button, Input } from '../../design-system/components.jsx';
import { answerSurvey } from './actions.js';

// Answer one survey. Every question is required; the team is paid when it submits.
export default function SurveyAnswer({ survey }) {
  const [answers, setAnswers] = useState({});
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, start] = useTransition();

  function submit(e) {
    e.preventDefault();
    const missing = survey.questions.find((q) => !String(answers[q.position] ?? '').trim());
    if (missing) return setError(`Answer question ${missing.position}.`);
    setError('');
    start(async () => {
      const res = await answerSurvey({ surveyId: survey.id, answers });
      if (res?.error) return setError(res.error);
      setDone(true);
      // buyItem / answerSurvey call revalidatePath, so the fresh page arrives with the action's response.
    });
  }

  if (done) return <p className="shop-msg" role="status">Thanks. {survey.pay.toLocaleString('en-US')} jellos were added to your team.</p>;

  return (
    <form className="sv-form" onSubmit={submit} noValidate>
      {survey.questions.map((q) => (
        <fieldset key={q.position} className="sv-q">
          <legend>{q.prompt}</legend>
          {q.kind === 'choice' ? (
            <div className="sv-options">
              {q.options.map((o) => (
                <label key={o} className="sv-option">
                  <input type="radio" name={`${survey.id}-${q.position}`} value={o} checked={answers[q.position] === o}
                    onChange={() => setAnswers((a) => ({ ...a, [q.position]: o }))} />
                  <span>{o}</span>
                </label>
              ))}
            </div>
          ) : (
            <Input as="textarea" rows={3} maxLength={300} aria-label={q.prompt} value={answers[q.position] ?? ''}
              onChange={(e) => setAnswers((a) => ({ ...a, [q.position]: e.target.value }))} />
          )}
        </fieldset>
      ))}
      <div className="ex-btns">
        <Button type="submit" disabled={busy}>{busy ? 'Sending…' : `Send answers · earn ${survey.pay.toLocaleString('en-US')}`}</Button>
      </div>
      {error ? <p className="ex-msg is-error" role="alert">{error}</p> : null}
    </form>
  );
}
