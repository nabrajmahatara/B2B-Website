import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  COLOR_KEYS, contrastWarnings, EFFECTS, FONTS, googleFontsHref, paletteThemes, starterThemes, themeInputSchema, themeToCssVars,
  type ColorKey, type StorefrontLayout, type Theme, type ThemeInput,
} from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea, ThemeEffect } from '@platform/ui';
import { api, ApiError, send } from './api';
import { PageTitle, useAuth } from './main';

type ThemesResponse = { themes: Theme[]; mode: 'manual' | 'automatic'; selected_theme_id: string; live_theme_id: string };

const COLOR_LABELS: Record<ColorKey, string> = {
  background: 'Page background', card: 'Cards', text: 'Main text', soft_text: 'Soft text', accent: 'Buttons and accents',
  on_accent: 'Text on buttons', border: 'Borders', header_bg: 'Header background', header_text: 'Header text',
  footer_bg: 'Footer background', footer_text: 'Footer text',
};
const toInput = ({ id: _i, store_id: _s, created_at: _c, updated_at: _u, ...t }: Theme): ThemeInput => t;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtMD = (md: string) => `${Number(md.slice(3))} ${MONTHS[Number(md.slice(0, 2)) - 1]}`;

export function Themes() {
  const { store } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['themes'], queryFn: () => api<ThemesResponse>('/themes') });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ThemeInput | null>(null);
  const [notice, setNotice] = useState<{ tone: 'green' | 'red'; msg: string } | null>(null);

  const data = q.data;
  const current = data?.themes.find((t) => t.id === selectedId) ?? data?.themes.find((t) => t.id === data.live_theme_id);
  useEffect(() => { if (current) setDraft(toInput(current)); }, [current?.id, current?.updated_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = !!(current && draft && JSON.stringify(draft) !== JSON.stringify(toInput(current)));

  const done = (msg: string) => { setNotice({ tone: 'green', msg }); return qc.invalidateQueries({ queryKey: ['themes'] }); };
  const fail = (e: unknown) => setNotice({ tone: 'red', msg: e instanceof ApiError ? e.message : 'Could not reach the server' });
  const opts = { onError: fail };

  const save = useMutation({ mutationFn: () => send<Theme>('PATCH', `/themes/${current!.id}`, draft), onSuccess: () => done('Theme saved'), ...opts });
  const makeLive = useMutation({ mutationFn: () => send('POST', `/themes/${current!.id}/activate`), onSuccess: () => done(data?.mode === 'manual' ? 'Theme is live' : 'Fallback theme set'), ...opts });
  const duplicate = useMutation({ mutationFn: () => send<Theme>('POST', `/themes/${current!.id}/duplicate`), onSuccess: (t) => { setSelectedId(t.id); return done('Theme duplicated'); }, ...opts });
  const create = useMutation({
    mutationFn: (base: ThemeInput & { label?: string }) => {
      const names = new Set(data!.themes.map((t) => t.name));
      const first = base.label ?? base.name;
      let name = first;
      for (let n = 2; names.has(name); n++) name = `${first} ${n}`;
      const { label: _l, ...theme } = base;
      return send<Theme>('POST', '/themes', { ...theme, name });
    },
    onSuccess: (t) => { setSelectedId(t.id); return done('Theme created'); }, ...opts,
  });
  const remove = useMutation({ mutationFn: () => send('DELETE', `/themes/${current!.id}`), onSuccess: () => { setSelectedId(null); return done('Theme deleted'); }, ...opts });
  const setMode = useMutation({ mutationFn: (mode: 'manual' | 'automatic') => send('PUT', '/themes/mode', { mode }), onSuccess: () => done('Mode updated'), ...opts });

  if (q.isPending || !data || !current || !draft) return q.isError ? <Alert>Could not load themes</Alert> : <p className="text-sm text-ink/60">Loading…</p>;

  const parsed = themeInputSchema.safeParse(draft);
  const errors = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message]));
  const warnings = contrastWarnings(draft.colors);
  const isSelected = current.id === data.selected_theme_id;
  const set = (patch: Partial<ThemeInput>) => setDraft({ ...draft, ...patch });
  const setText = (k: keyof ThemeInput['text']) => (e: { target: { value: string } }) => set({ text: { ...draft.text, [k]: e.target.value } });
  const pick = (id: string) => {
    if (dirty && !confirm('Discard unsaved changes to this theme?')) return;
    setSelectedId(id); setNotice(null);
  };

  return (
    <>
      <PageTitle title="Theme editor">
        <div role="radiogroup" aria-label="Theme switching" className="flex rounded-md bg-white p-0.5 ring-1 ring-line">
          {(['manual', 'automatic'] as const).map((m) => (
            <button key={m} role="radio" aria-checked={data.mode === m} onClick={() => setMode.mutate(m)}
              className={`rounded px-3 py-1.5 text-sm ${data.mode === m ? 'bg-ink text-paper' : 'text-ink/70 hover:text-ink'}`}>
              {m === 'manual' ? 'Manual' : 'Automatic by date'}
            </button>
          ))}
        </div>
      </PageTitle>
      <p className="-mt-3 mb-5 text-sm text-ink/60">
        {data.mode === 'manual'
          ? 'The theme you make live stays live until you change it.'
          : 'Each scheduled theme goes live on its dates; the fallback theme shows the rest of the year.'}
      </p>
      {notice && <div className="mb-4"><Alert tone={notice.tone}>{notice.msg}</Alert></div>}

      <div className="grid gap-5 xl:grid-cols-[200px_minmax(0,1fr)_minmax(0,1.1fr)]">
        {/* List */}
        <Card className="h-fit p-2">
          <ul className="space-y-0.5">
            {data.themes.map((t) => (
              <li key={t.id}>
                <button onClick={() => pick(t.id)} aria-current={t.id === current.id}
                  className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${t.id === current.id ? 'bg-ink/5 font-medium' : 'hover:bg-ink/5'}`}>
                  <span className="size-3 shrink-0 rounded-full ring-1 ring-black/10" style={{ background: t.colors.accent }} />
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  {t.id === data.live_theme_id && <Badge tone="green">Live</Badge>}
                </button>
              </li>
            ))}
          </ul>
          <Button variant="ghost" className="mt-2 w-full" onClick={() => create.mutate({ ...starterThemes(store.name)[0], label: 'New theme' })} disabled={create.isPending}>+ New theme</Button>
          <div className="mt-3 border-t border-line px-2 pt-3">
            <p className="text-xs text-ink/60">Start from a palette: two calm colours, and one for buttons.</p>
            <ul className="mt-2 space-y-1">
              {paletteThemes(store.name).map((p) => (
                <li key={p.name}>
                  <button type="button" disabled={create.isPending} onClick={() => create.mutate(p)}
                    className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-sm hover:bg-ink/5 disabled:opacity-50">
                    <span aria-hidden="true" className="flex overflow-hidden rounded-sm ring-1 ring-black/10">
                      <span className="size-4" style={{ background: p.colors.background }} /><span className="size-4" style={{ background: p.colors.text }} /><span className="size-4" style={{ background: p.colors.accent }} />
                    </span>
                    {p.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </Card>

        {/* Form */}
        <Card className="space-y-5 p-5">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => save.mutate()} disabled={!dirty || !parsed.success || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
            <Button variant="secondary" onClick={() => makeLive.mutate()} disabled={isSelected || dirty || makeLive.isPending}
              title={dirty ? 'Save first' : undefined}>
              {data.mode === 'manual' ? (isSelected ? 'Live now' : 'Make selected theme live') : (isSelected ? 'Fallback theme' : 'Use as fallback')}
            </Button>
            <Button variant="ghost" onClick={() => duplicate.mutate()} disabled={duplicate.isPending}>Duplicate</Button>
            <Button variant="danger" disabled={isSelected || remove.isPending} title={isSelected ? 'Make another theme live first' : undefined}
              onClick={() => confirm(`Delete "${current.name}"? This cannot be undone.`) && remove.mutate()}>Delete</Button>
          </div>

          <Section title="Text">
            <Field label="Theme name" error={errors.name}>{(i) => <Input id={i} value={draft.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
            <Field label="Banner message" hint="Thin strip at the top. Leave empty to hide." error={errors['text.banner']}>{(i) => <Input id={i} value={draft.text.banner} onChange={setText('banner')} />}</Field>
            <Field label="Headline" error={errors['text.headline']}>{(i) => <Input id={i} value={draft.text.headline} onChange={setText('headline')} />}</Field>
            <Field label="Subtext" error={errors['text.subtext']}>{(i) => <Textarea id={i} rows={2} value={draft.text.subtext} onChange={setText('subtext')} />}</Field>
            <Field label="Button text" error={errors['text.button']}>{(i) => <Input id={i} value={draft.text.button} onChange={setText('button')} />}</Field>
          </Section>

          <Section title="Colours">
            {warnings.length > 0 && <Alert tone="amber"><ul className="list-disc pl-4">{warnings.map((w) => <li key={w}>{w}</li>)}</ul></Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              {COLOR_KEYS.map((k) => (
                <div key={k} className="flex items-center gap-2">
                  <input type="color" aria-label={COLOR_LABELS[k]} value={draft.colors[k]} onChange={(e) => set({ colors: { ...draft.colors, [k]: e.target.value } })}
                    className="h-9 w-10 cursor-pointer rounded border border-line bg-white p-0.5" />
                  <div className="min-w-0">
                    <p className="truncate text-sm">{COLOR_LABELS[k]}</p>
                    <p className="font-mono text-xs text-ink/50">{draft.colors[k]}</p>
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section title="Fonts and shape">
            <div className="grid gap-3 sm:grid-cols-2">
              {(['heading', 'body'] as const).map((k) => (
                <Field key={k} label={k === 'heading' ? 'Heading font' : 'Body font'}>{(i) => (
                  <Select id={i} value={draft.fonts[k]} onChange={(e) => set({ fonts: { ...draft.fonts, [k]: e.target.value as ThemeInput['fonts']['heading'] } })}>
                    {FONTS.map((f) => <option key={f}>{f}</option>)}
                  </Select>
                )}</Field>
              ))}
            </div>
            <Field label={`Roundness: ${draft.radius}px`}>{(i) => (
              <input id={i} type="range" min={0} max={32} value={draft.radius} onChange={(e) => set({ radius: Number(e.target.value) })} className="w-full accent-accent" />
            )}</Field>
            <Field label="Effect" hint="Hidden automatically for visitors who turn on reduce motion">{(i) => (
              <Select id={i} value={draft.effect} onChange={(e) => set({ effect: e.target.value as ThemeInput['effect'] })}>
                {EFFECTS.map((f) => <option key={f} value={f}>{{ none: 'None', confetti: 'Confetti', snow: 'Snow', petals: 'Flower petals', leaves: 'Autumn leaves' }[f]}</option>)}
              </Select>
            )}</Field>
          </Section>

          <Section title="Schedule">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-accent" checked={!!draft.schedule}
                onChange={(e) => set({ schedule: e.target.checked ? { start: '01-01', end: '01-07' } : null })} />
              Repeat every year on these dates
            </label>
            {draft.schedule && (
              <div className="grid gap-3 sm:grid-cols-2">
                {(['start', 'end'] as const).map((k) => (
                  <MonthDay key={k} label={k === 'start' ? 'From' : 'To'} value={draft.schedule![k]} onChange={(v) => set({ schedule: { ...draft.schedule!, [k]: v } })} />
                ))}
                <p className="text-xs text-ink/60 sm:col-span-2">
                  {fmtMD(draft.schedule.start)} – {fmtMD(draft.schedule.end)}. Festivals on the lunar calendar (Dashain, Tihar) move each year, so update their dates annually.
                  {data.mode === 'manual' && ' Schedules only apply in Automatic mode.'}
                </p>
              </div>
            )}
          </Section>
        </Card>

        {/* Preview */}
        <div className="xl:sticky xl:top-6 xl:h-fit">
          <p className="mb-2 text-sm font-medium">Live preview</p>
          <Preview theme={draft} storeName={store.name} layout={store.layout} />
        </div>
      </div>
    </>
  );
}

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="space-y-3 border-t border-line pt-4 first-of-type:border-0"><h2 className="font-semibold">{title}</h2>{children}</section>
);

function MonthDay({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [m, d] = [value.slice(0, 2), value.slice(3)];
  const days = new Date(2001, Number(m), 0).getDate(); // non-leap year: Feb has 28
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="flex gap-2">
        <Select aria-label={`${label} month`} value={m} onChange={(e) => {
          const max = new Date(2001, Number(e.target.value), 0).getDate();
          onChange(`${e.target.value}-${String(Math.min(Number(d), max)).padStart(2, '0')}`);
        }}>
          {MONTHS.map((name, i) => <option key={name} value={String(i + 1).padStart(2, '0')}>{name}</option>)}
        </Select>
        <Select aria-label={`${label} day`} value={d} onChange={(e) => onChange(`${m}-${e.target.value}`)}>
          {Array.from({ length: days }, (_, i) => String(i + 1).padStart(2, '0')).map((x) => <option key={x}>{x}</option>)}
        </Select>
      </div>
    </fieldset>
  );
}

/** A miniature storefront drawn from the draft, so every keystroke shows immediately, in the store's own layout. */
function Preview({ theme, storeName, layout }: { theme: ThemeInput; storeName: string; layout: StorefrontLayout }) {
  useEffect(() => {
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: googleFontsHref(theme) });
    document.head.appendChild(link);
    return () => link.remove();
  }, [theme.fonts.heading, theme.fonts.body]); // eslint-disable-line react-hooks/exhaustive-deps
  const box = 'rounded-t bg-t-card ring-1 ring-t-border ring-inset';
  const price = <p className="text-xs text-t-soft">रु 1,200</p>;
  return (
    <div style={themeToCssVars(theme)} className="relative overflow-hidden rounded-md border border-line bg-t-bg font-t-body text-t-text">
      <ThemeEffect effect={theme.effect} density={18} />
      {theme.text.banner && <div className="bg-t-accent px-3 py-1.5 text-center text-xs font-medium text-t-on-accent">{theme.text.banner}</div>}
      <div className="flex items-center justify-between border-b border-t-border bg-t-header px-4 py-3 text-t-header-text">
        <span className="font-t-heading font-bold">{storeName}</span>
        <span className="flex items-center gap-3 text-xs opacity-85"><span>{layout === 'menu' ? 'Menu' : 'Products'}</span><span>About</span><span className="font-medium">Cart</span></span>
      </div>
      {layout === 'menu' ? (
        // Mirrors the menu layout: the home page is the menu, centred, with name……price rows.
        <div className="px-6 py-5">
          <p className="text-center font-t-heading text-xl font-bold leading-tight">{theme.text.headline || 'Headline'}</p>
          {theme.text.subtext && <p className="mt-1.5 text-center text-xs text-t-soft">{theme.text.subtext}</p>}
          <p className="mt-3 flex justify-center gap-4 border-y border-t-border py-1.5 text-xs font-medium"><span>Coffee</span><span>Tea</span><span>Bakery</span></p>
          <p className="mt-4 text-center font-t-heading font-bold">Coffee</p>
          <ul className="mt-1 divide-y divide-t-border">
            {['Cappuccino', 'Café latte'].map((n) => (
              <li key={n} className="flex gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="flex items-baseline gap-1.5 text-xs font-semibold">{n}<span className="flex-1 border-b border-dotted border-t-border" />रु 250</p>
                  <p className="mt-1.5 flex items-center gap-1.5 text-[10px]">
                    <span className="rounded-t bg-t-text px-1.5 py-0.5 text-t-bg">Regular</span><span className="rounded-t border border-t-border px-1.5 py-0.5">Large</span>
                    <span className="rounded-t bg-t-accent px-2 py-0.5 font-semibold text-t-on-accent">Add</span>
                  </p>
                </div>
                <div className={`size-10 shrink-0 ${box}`} />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          {/* Mirrors the storefront: headline beside the store's pictures, then products in the store's layout. */}
          <div className="grid grid-cols-[1.1fr_1fr] items-center gap-3 border-b border-t-border px-4 py-5">
            <div>
              <p className="font-t-heading text-xl font-bold leading-tight">{theme.text.headline || 'Headline'}</p>
              {theme.text.subtext && <p className="mt-1.5 text-xs text-t-soft">{theme.text.subtext}</p>}
              <span className="mt-3 inline-block rounded-t bg-t-accent px-3 py-1.5 text-xs font-semibold text-t-on-accent">{theme.text.button || 'Button'}</span>
            </div>
            <div className="grid h-36 grid-cols-[1.25fr_1fr] grid-rows-2 gap-1.5">
              <div className={`row-span-2 ${box}`} /><div className={box} /><div className={box} />
            </div>
          </div>
          {layout === 'shelf' ? (
            <div className="grid grid-cols-4 gap-2 px-4 py-4">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className={`p-1.5 ${box}`}>
                  <div className="aspect-square rounded-t bg-t-bg" />
                  <p className="mt-1 text-[10px]">Product {n}</p><p className="text-xs font-bold">रु 120</p>
                  <p className="mt-1 rounded-t bg-t-accent py-0.5 text-center text-[10px] font-semibold text-t-on-accent">Add</p>
                </div>
              ))}
            </div>
          ) : layout === 'catalogue' ? (
            <ul className="mx-4 my-3 divide-y divide-t-border border-y border-t-border">
              {[1, 2].map((n) => (
                <li key={n} className="grid grid-cols-[48px_1fr_auto] gap-3 py-3">
                  <div className={`aspect-square ${box}`} />
                  <div><p className="font-t-heading text-sm font-bold">Product {n}</p><p className="text-[10px] text-t-soft">RAM: 8 GB  /  Storage: 256 GB</p></div>
                  <div className="text-right"><p className="text-sm font-semibold">रु 45,000</p><p className="mt-0.5 flex items-center justify-end gap-1 text-[10px]"><span className="size-1.5 rounded-full bg-t-accent" />In stock</p></div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="grid grid-cols-3 gap-2 px-4 py-4">
              {[1, 2, 3].map((n) => (
                <div key={n}><div className={`aspect-[4/5] ${box}`} /><p className="mt-1.5 text-xs font-medium">Product {n}</p>{price}</div>
              ))}
            </div>
          )}
        </>
      )}
      <div className="bg-t-footer px-4 py-3 text-xs text-t-footer-text"><span className="font-t-heading font-bold">{storeName}</span></div>
    </div>
  );
}
