'use client';

import { useState, useTransition } from 'react';
import { Button, Field, Input } from '../../design-system/components.jsx';
import { buyItem } from './actions.js';

const fmt = (n) => Number(n).toLocaleString('en-US');
const blankQuestion = () => ({ prompt: '', kind: 'choice', options: '' });

// Buy one item. Two taps: "Buy" then "Yes, spend …", so a stray tap can't spend jellos.
// A quick survey first asks for its questions (1 to 3; multiple choice or short answer).
export default function ShopBuy({ item, available }) {
  const [step, setStep] = useState('idle'); // idle | survey | confirm | done
  const [questions, setQuestions] = useState([blankQuestion()]);
  const [error, setError] = useState('');
  const [busy, start] = useTransition();
  const isSurvey = item.kind === 'survey';
  const short = available < item.price;

  const setQ = (i, patch) => setQuestions((qs) => qs.map((q, k) => (k === i ? { ...q, ...patch } : q)));
  const surveyPayload = () => questions.map((q) => (q.kind === 'text'
    ? { kind: 'text', prompt: q.prompt.trim() }
    : { kind: 'choice', prompt: q.prompt.trim(), options: q.options.split('\n').map((o) => o.trim()).filter(Boolean) }));

  function checkSurvey() {
    for (const [i, q] of surveyPayload().entries()) {
      if (q.prompt.length < 3) return `Question ${i + 1} needs at least 3 characters.`;
      if (q.kind === 'choice' && (q.options.length < 2 || q.options.length > 6)) return `Give question ${i + 1} 2 to 6 options, one per line.`;
    }
    return '';
  }

  function buy() {
    setError('');
    start(async () => {
      const res = await buyItem({ itemId: item.id, key: crypto.randomUUID(), survey: isSurvey ? surveyPayload() : undefined });
      if (res?.error) { setStep('idle'); return setError(res.error); }
      setStep('done');
      // buyItem / answerSurvey call revalidatePath, so the fresh page arrives with the action's response.
    });
  }

  if (step === 'done') return <p className="shop-msg" role="status">Bought. {isSurvey ? 'Your survey is live in the Surveys tab.' : 'A volunteer will find your team.'}</p>;

  return (
    <div className="shop-buy">
      {step === 'idle' ? (
        <Button type="button" disabled={short} onClick={() => { setError(''); setStep(isSurvey ? 'survey' : 'confirm'); }}>
          {short ? 'Not enough jellos' : `Buy for ${fmt(item.price)}`}
        </Button>
      ) : null}

      {step === 'survey' ? (
        <form className="shop-survey" onSubmit={(e) => { e.preventDefault(); const err = checkSurvey(); if (err) return setError(err); setError(''); setStep('confirm'); }} noValidate>
          <p className="ex-note">Write up to 3 questions. Teams are paid to answer, one answer per team.</p>
          {questions.map((q, i) => (
            <fieldset key={i} className="shop-q">
              <legend>Question {i + 1}</legend>
              <Field label="Question">
                <Input value={q.prompt} maxLength={200} onChange={(e) => setQ(i, { prompt: e.target.value })} placeholder="Would you pay for this?" />
              </Field>
              <Field label="Answer type">
                <Input as="select" value={q.kind} onChange={(e) => setQ(i, { kind: e.target.value })}
                  options={[{ value: 'choice', label: 'Multiple choice' }, { value: 'text', label: 'Short answer' }]} />
              </Field>
              {q.kind === 'choice' ? (
                <Field label="Options" hint="One per line, 2 to 6.">
                  <Input as="textarea" rows={4} value={q.options} onChange={(e) => setQ(i, { options: e.target.value })} placeholder={'Yes\nNo\nMaybe'} />
                </Field>
              ) : null}
              {questions.length > 1 ? <Button variant="ghost" type="button" onClick={() => setQuestions((qs) => qs.filter((_, k) => k !== i))}>Remove question</Button> : null}
            </fieldset>
          ))}
          <div className="ex-btns">
            {questions.length < 3 ? <Button variant="secondary" type="button" onClick={() => setQuestions((qs) => [...qs, blankQuestion()])}>Add a question</Button> : null}
            <Button type="submit">Next</Button>
            <Button variant="ghost" type="button" onClick={() => { setStep('idle'); setError(''); }}>Cancel</Button>
          </div>
        </form>
      ) : null}

      {step === 'confirm' ? (
        <div className="shop-confirm">
          <p>Spend <b>{fmt(item.price)}</b> jellos on {item.name}?</p>
          <div className="ex-btns">
            <Button type="button" onClick={buy} disabled={busy}>{busy ? 'Buying…' : `Yes, spend ${fmt(item.price)}`}</Button>
            <Button variant="ghost" type="button" disabled={busy} onClick={() => setStep(isSurvey ? 'survey' : 'idle')}>Back</Button>
          </div>
        </div>
      ) : null}

      {error ? <p className="ex-msg is-error" role="alert">{error}</p> : null}
    </div>
  );
}
