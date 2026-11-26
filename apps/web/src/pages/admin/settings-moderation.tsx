import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FlaskConical, Plus, Save, ShieldAlert, X } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { Badge, Button, Callout, Card, CardHeader, Field, Input, SearchInput, Segmented, Textarea } from '../../components/ui';

export interface ModerationSettings {
  bannedWords: string[];
  mode: 'block' | 'mask';
}

const normalize = (w: string) => w.trim().toLowerCase().replace(/\s+/g, ' ');
const validWord = (w: string) => w.length >= 2 && w.length <= 60;

function useDebounced<T>(v: T, ms = 350) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

export function ModerationPanel({ value, readOnly }: { value: ModerationSettings; readOnly: boolean }) {
  const qc = useQueryClient();
  const [words, setWords] = useState<string[]>(value.bannedWords);
  const [mode, setMode] = useState<'block' | 'mask'>(value.mode);
  const [input, setInput] = useState('');
  const [bulk, setBulk] = useState('');
  const [filter, setFilter] = useState('');
  const [sample, setSample] = useState('');
  useEffect(() => {
    setWords(value.bannedWords);
    setMode(value.mode);
  }, [value]);
  const dirty = mode !== value.mode || JSON.stringify([...words].sort()) !== JSON.stringify([...value.bannedWords].sort());
  const add = (list: string[]) => {
    const clean = list.map(normalize).filter(validWord);
    const next = [...new Set([...words, ...clean])];
    if (next.length > 1000) {
      toast.error('A maximum of 1,000 words or phrases is allowed');
      return null;
    }
    setWords(next);
    return clean.length;
  };
  const save = useMutation({
    mutationFn: () => api.patch('/admin/settings/moderation', { bannedWords: words, mode }),
    onSuccess: () => {
      toast.success('Moderation settings saved');
      qc.invalidateQueries({ queryKey: ['admin-settings'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const debouncedSample = useDebounced(sample);
  const debouncedWords = useDebounced(words);
  const test = useQuery({
    queryKey: ['admin-moderation-test', debouncedSample, debouncedWords],
    queryFn: () => api.post<{ matches: string[]; masked: string }>('/admin/moderation/test', { text: debouncedSample, bannedWords: debouncedWords }),
    enabled: debouncedSample.trim().length > 0,
  });
  const shown = words.filter((w) => !filter || w.includes(filter.toLowerCase())).sort();
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
      <Card>
        <CardHeader
          title="Banned words"
          description="Whole-word, case-insensitive matching on agent prompts, greetings, templates and outbound text. Phrases match across any spacing."
          icon={ShieldAlert}
          actions={
            !readOnly && (
              <Button size="sm" icon={Save} disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
                Save
              </Button>
            )
          }
        />
        <Field label="Enforcement mode">
          <Segmented
            value={mode}
            onChange={(v) => !readOnly && setMode(v)}
            options={[
              { value: 'block', label: 'Block saves' },
              { value: 'mask', label: 'Mask with ***' },
            ]}
          />
        </Field>
        <p className="mt-1.5 text-xs text-ink-500">
          {mode === 'block' ? 'Content containing a banned word is rejected with a 422 error listing the words. Generated replies are still masked.' : 'Content is saved, but banned words are replaced with *** in generated replies and outbound messages.'}
        </p>
        {!readOnly && (
          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <Field label="Add a word or phrase">
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!validWord(normalize(input))) return toast.error('Use 2–60 characters');
                  add([input]);
                  setInput('');
                }}
              >
                <Input value={input} onChange={(e) => setInput(e.target.value)} placeholder="e.g. guaranteed returns" maxLength={60} />
                <Button type="submit" variant="outline" icon={Plus} disabled={!input.trim()}>
                  Add
                </Button>
              </form>
            </Field>
            <Field label="Bulk paste" hint="Comma or newline separated">
              <div className="flex gap-2">
                <Textarea rows={1} value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder="word one, word two" />
                <Button
                  variant="outline"
                  disabled={!bulk.trim()}
                  onClick={() => {
                    const n = add(bulk.split(/[,\n]/));
                    if (typeof n === 'number') toast.success(`${n} entr${n === 1 ? 'y' : 'ies'} added`);
                    setBulk('');
                  }}
                >
                  Add all
                </Button>
              </div>
            </Field>
          </div>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink-700">
            {words.length} entr{words.length === 1 ? 'y' : 'ies'} {dirty && <span className="text-xs text-amber-700">· unsaved</span>}
          </span>
          {words.length > 12 && <SearchInput value={filter} onChange={setFilter} placeholder="Filter…" className="w-full sm:w-56" debounce={0} />}
        </div>
        <div className="mt-3 flex max-h-[320px] flex-wrap gap-2 overflow-y-auto">
          {shown.length === 0 && <p className="text-sm text-ink-500">No banned words yet.</p>}
          {shown.map((w) => (
            <span key={w} className="inline-flex max-w-full items-center gap-1 rounded-full bg-red-50 py-1 pl-3 pr-1.5 text-sm text-red-800 ring-1 ring-red-200">
              <span className="truncate">{w}</span>
              {!readOnly && (
                <button aria-label={`Remove ${w}`} className="rounded-full p-0.5 hover:bg-red-100" onClick={() => setWords((ws) => ws.filter((x) => x !== w))}>
                  <X size={13} />
                </button>
              )}
            </span>
          ))}
        </div>
      </Card>
      <Card>
        <CardHeader title="Test text" description="Checks against the list above, including unsaved changes." icon={FlaskConical} />
        <Textarea rows={6} value={sample} onChange={(e) => setSample(e.target.value)} placeholder="Paste an agent greeting, prompt or message…" maxLength={10_000} />
        {sample.trim() && test.data && (
          <div className="mt-4 space-y-3">
            {test.data.matches.length ? (
              <Callout tone="red" title={`${test.data.matches.length} match${test.data.matches.length === 1 ? '' : 'es'}`}>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {test.data.matches.map((m) => (
                    <Badge key={m} tone="red">
                      {m}
                    </Badge>
                  ))}
                </div>
              </Callout>
            ) : (
              <Callout tone="green">No banned words found.</Callout>
            )}
            <div>
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">Masked output</div>
              <div className="whitespace-pre-wrap break-words rounded-xl bg-ink-50 p-3 text-sm text-ink-800">{test.data.masked}</div>
            </div>
          </div>
        )}
        {test.error && <p className="mt-3 text-sm text-red-600">{errorMessage(test.error)}</p>}
      </Card>
    </div>
  );
}
