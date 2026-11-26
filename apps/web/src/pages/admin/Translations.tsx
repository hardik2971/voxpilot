import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Languages, Plus, Save, Star, Trash2, Upload } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { cn, formatPercent } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, Checkbox, EmptyState, ErrorState, Field, IconButton, Input, Modal, PageHeader, Progress, SearchInput, Select, Skeleton, Switch, useConfirm } from '../../components/ui';
import { ReadOnlyNote, useIsSuper } from './admin-shared';

interface Lang {
  code: string;
  label: string;
  enabled: boolean;
  rtl: boolean;
  isDefault?: boolean;
  translated?: number;
  total?: number;
  completion?: number;
}
interface I18nAdmin {
  settings: { defaultLocale: string; languages: Lang[] };
  baseKeyCount: number;
  languages: Lang[];
}
interface Entry {
  key: string;
  base: string | null;
  value: string | null;
}

const PAGE = 60;

function LanguagesCard({ data, readOnly }: { data: I18nAdmin; readOnly: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [langs, setLangs] = useState<Lang[]>(data.settings.languages);
  const [def, setDef] = useState(data.settings.defaultLocale);
  const [adding, setAdding] = useState(false);
  const [nl, setNl] = useState({ code: '', label: '', rtl: false });
  useEffect(() => {
    setLangs(data.settings.languages);
    setDef(data.settings.defaultLocale);
  }, [data]);
  const stats = new Map(data.languages.map((l) => [l.code, l]));
  const dirty = JSON.stringify(langs) !== JSON.stringify(data.settings.languages) || def !== data.settings.defaultLocale;
  const save = useMutation({
    mutationFn: () => api.patch('/admin/settings/i18n', { languages: langs.map(({ code, label, enabled, rtl }) => ({ code, label, enabled, rtl })), defaultLocale: def }),
    onSuccess: () => {
      toast.success('Languages saved');
      qc.invalidateQueries({ queryKey: ['admin-i18n'] });
      qc.invalidateQueries({ queryKey: ['public-config'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const set = (code: string, patch: Partial<Lang>) => setLangs((ls) => ls.map((l) => (l.code === code ? { ...l, ...patch } : l)));
  const codeOk = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(nl.code) && !langs.some((l) => l.code === nl.code);
  return (
    <Card>
      <CardHeader
        title="Languages"
        description="Enabled languages appear in every language switcher. English is the fallback for any untranslated key."
        icon={Languages}
        actions={
          !readOnly && (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" icon={Plus} onClick={() => setAdding(true)}>
                Add
              </Button>
              <Button size="sm" icon={Save} disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
                Save
              </Button>
            </div>
          )
        }
      />
      <div className="divide-y divide-ink-100">
        {langs.map((l) => {
          const s = stats.get(l.code);
          const completion = l.code === 'en' ? 1 : (s?.completion ?? 0);
          return (
            <div key={l.code} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <div className="min-w-[150px] flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink-900">{l.label}</span>
                  <span className="rounded bg-ink-100 px-1.5 py-0.5 font-mono text-[11px] text-ink-600">{l.code}</span>
                  {def === l.code && (
                    <Badge tone="brand" icon={Star}>
                      Default
                    </Badge>
                  )}
                  {l.rtl && <Badge tone="blue">RTL</Badge>}
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <Progress size="sm" value={completion} tone={completion >= 0.95 ? 'green' : completion >= 0.5 ? 'amber' : 'red'} className="max-w-[160px]" />
                  <span className="text-xs text-ink-500">
                    {formatPercent(completion)} · {l.code === 'en' ? data.baseKeyCount : (s?.translated ?? 0)}/{data.baseKeyCount}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Switch size="sm" checked={l.enabled} disabled={readOnly || l.code === 'en'} onChange={(v) => set(l.code, { enabled: v })} label="Enabled" />
                <Switch size="sm" checked={l.rtl} disabled={readOnly} onChange={(v) => set(l.code, { rtl: v })} label="RTL" />
                {!readOnly && def !== l.code && (
                  <Button size="xs" variant="ghost" icon={Star} disabled={!l.enabled} onClick={() => setDef(l.code)}>
                    Make default
                  </Button>
                )}
                {!readOnly && l.code !== 'en' && (
                  <IconButton
                    icon={Trash2}
                    label={`Remove ${l.label}`}
                    size="sm"
                    onClick={async () => {
                      if (await confirm({ title: `Remove ${l.label}?`, message: 'The language disappears from switchers after you save. Its translations are kept and return if you add the code again.', tone: 'danger', confirmLabel: 'Remove' })) {
                        setLangs((ls) => ls.filter((x) => x.code !== l.code));
                        if (def === l.code) setDef('en');
                      }
                    }}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {dirty && <p className="mt-3 text-xs text-amber-700">Unsaved language changes.</p>}
      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title="Add language"
        icon={Languages}
        footer={
          <>
            <Button variant="outline" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button
              disabled={!codeOk || !nl.label.trim()}
              onClick={() => {
                setLangs((ls) => [...ls, { code: nl.code, label: nl.label.trim(), enabled: true, rtl: nl.rtl }]);
                setNl({ code: '', label: '', rtl: false });
                setAdding(false);
              }}
            >
              Add language
            </Button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Language code" hint="ISO code such as de, pt-BR, ar" error={nl.code && !codeOk ? 'Invalid or duplicate code' : null}>
            <Input value={nl.code} onChange={(e) => setNl({ ...nl, code: e.target.value.trim() })} placeholder="de" />
          </Field>
          <Field label="Display name" hint="Shown in language switchers">
            <Input value={nl.label} onChange={(e) => setNl({ ...nl, label: e.target.value })} placeholder="Deutsch" />
          </Field>
          <div className="sm:col-span-2">
            <Switch checked={nl.rtl} onChange={(v) => setNl({ ...nl, rtl: v })} label="Right-to-left script" description="Sets dir=rtl on the page (Arabic, Hebrew, Urdu…)." />
          </div>
          <div className="sm:col-span-2">
            <Callout tone="blue">Remember to save the language list, then translate its keys below.</Callout>
          </div>
        </div>
      </Modal>
    </Card>
  );
}

function KeyEditor({ languages, baseKeyCount, readOnly }: { languages: Lang[]; baseKeyCount: number; readOnly: boolean }) {
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [locale, setLocale] = useState(() => languages.find((l) => l.code !== 'en')?.code ?? 'en');
  const [q, setQ] = useState('');
  const [missingOnly, setMissingOnly] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [replaceOnImport, setReplaceOnImport] = useState(false);
  useEffect(() => {
    if (!languages.some((l) => l.code === locale)) setLocale(languages[0]?.code ?? 'en');
  }, [languages, locale]);
  useEffect(() => {
    setEdits({});
    setLimit(PAGE);
  }, [locale]);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-translations', locale], queryFn: () => api.get<{ locale: string; items: Entry[] }>(`/admin/translations/${encodeURIComponent(locale)}`) });
  const items = data?.items ?? [];
  const translated = items.filter((i) => i.base !== null && i.value).length;
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return items.filter((i) => {
      if (missingOnly && (edits[i.key] ?? i.value ?? '').trim()) return false;
      if (!needle) return true;
      return i.key.toLowerCase().includes(needle) || (i.base ?? '').toLowerCase().includes(needle) || (i.value ?? '').toLowerCase().includes(needle);
    });
  }, [items, q, missingOnly, edits]);
  const changed = Object.entries(edits).filter(([k, v]) => (items.find((i) => i.key === k)?.value ?? '') !== v);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['admin-translations', locale] });
    qc.invalidateQueries({ queryKey: ['admin-i18n'] });
    qc.invalidateQueries({ queryKey: ['i18n'] });
  };
  const save = useMutation({
    mutationFn: () => api.patch(`/admin/translations/${encodeURIComponent(locale)}`, { entries: Object.fromEntries(changed.map(([k, v]) => [k, v.trim() ? v : null])) }),
    onSuccess: (r: any) => {
      toast.success(`Saved · ${r.upserted} updated, ${r.removed} cleared`);
      setEdits({});
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const importJson = useMutation({
    mutationFn: (messages: Record<string, string>) => api.post(`/admin/translations/${encodeURIComponent(locale)}/import`, { messages, replace: replaceOnImport }),
    onSuccess: (r: any) => {
      toast.success(`Imported ${r.upserted} translation(s)${r.removed ? `, removed ${r.removed}` : ''}`);
      setEdits({});
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return toast.error('File is larger than 2 MB');
    try {
      const json = JSON.parse(await file.text());
      const messages = json && typeof json === 'object' && json.messages && typeof json.messages === 'object' ? json.messages : json;
      const clean = Object.fromEntries(Object.entries(messages as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
      if (!Object.keys(clean).length) return toast.error('No string translations found in the file');
      importJson.mutate(clean);
    } catch {
      toast.error('The file is not valid JSON');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }
  const lang = languages.find((l) => l.code === locale);
  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 p-4">
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-ink-900">Translation keys</h3>
          <p className="text-xs text-ink-500">
            {lang?.code === 'en' ? 'Overrides replace the built-in English text.' : `${translated} of ${baseKeyCount} keys translated · empty values fall back to English.`}
          </p>
        </div>
        <Select aria-label="Language" className="!w-auto" value={locale} onChange={(e) => setLocale(e.target.value)}>
          {languages.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label} ({l.code})
            </option>
          ))}
        </Select>
        <Button size="sm" variant="outline" icon={Download} onClick={() => api.download(`/admin/translations/${encodeURIComponent(locale)}/export`, undefined, `translations-${locale}.json`).catch((e) => toast.error(errorMessage(e)))}>
          Export
        </Button>
        {!readOnly && (
          <>
            <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
            <Button size="sm" variant="outline" icon={Upload} loading={importJson.isPending} onClick={() => fileRef.current?.click()}>
              Import
            </Button>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-b border-ink-100 px-4 py-3">
        <SearchInput value={q} onChange={setQ} placeholder="Search keys or text…" className="w-full sm:w-72" />
        <Checkbox checked={missingOnly} onChange={setMissingOnly} label="Missing only" />
        {!readOnly && <Checkbox checked={replaceOnImport} onChange={setReplaceOnImport} label="Import replaces all" />}
        {!readOnly && (
          <Button className="ml-auto" size="sm" icon={Save} disabled={!changed.length} loading={save.isPending} onClick={() => save.mutate()}>
            Save {changed.length ? `(${changed.length})` : ''}
          </Button>
        )}
      </div>
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading ? (
        <div className="space-y-2 p-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState icon={Languages} title={missingOnly ? 'Everything is translated' : 'No keys match'} />
      ) : (
        <div className="divide-y divide-ink-100">
          {filtered.slice(0, limit).map((i) => {
            const v = edits[i.key] ?? i.value ?? '';
            const isChanged = i.key in edits && (i.value ?? '') !== edits[i.key];
            return (
              <div key={i.key} className={cn('grid gap-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] md:gap-4', isChanged && 'bg-amber-50/50')}>
                <div className="min-w-0">
                  <div className="truncate font-mono text-[11.5px] text-ink-500" title={i.key}>
                    {i.key}
                  </div>
                  <div className="mt-0.5 break-words text-sm text-ink-800">{i.base ?? <span className="italic text-ink-400">Custom key (not in base dictionary)</span>}</div>
                </div>
                <Input
                  dir={lang?.rtl ? 'rtl' : 'ltr'}
                  aria-label={`${i.key} (${locale})`}
                  value={v}
                  readOnly={readOnly}
                  placeholder={i.base ?? ''}
                  className={cn(!v && 'border-dashed')}
                  onChange={(e) => setEdits((x) => ({ ...x, [i.key]: e.target.value }))}
                />
              </div>
            );
          })}
        </div>
      )}
      {filtered.length > limit && (
        <div className="border-t border-ink-100 p-3 text-center">
          <Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + PAGE)}>
            Show more ({filtered.length - limit} remaining)
          </Button>
        </div>
      )}
    </Card>
  );
}

export default function AdminTranslations() {
  const isSuper = useIsSuper();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-i18n'], queryFn: () => api.get<I18nAdmin>('/admin/i18n') });
  return (
    <div>
      <PageHeader title="Languages & Translations" description="Manage the languages offered across the tenant app, admin console and public site, and translate every UI key." actions={!isSuper && <ReadOnlyNote />} />
      {error && <ErrorState error={error} onRetry={refetch} />}
      {isLoading && <Skeleton className="h-64" />}
      {data && (
        <div className="space-y-6">
          <LanguagesCard data={data} readOnly={!isSuper} />
          <KeyEditor languages={data.settings.languages} baseKeyCount={data.baseKeyCount} readOnly={!isSuper} />
        </div>
      )}
    </div>
  );
}
