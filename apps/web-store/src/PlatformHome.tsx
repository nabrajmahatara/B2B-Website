import { useEffect, useState, type FormEvent } from 'react';
import { BUSINESS_TYPES, formatMoney, signupSchema } from '@platform/shared';
import { Alert, Button, Card, Field, Input, Select } from '@platform/ui';
import { api, ApiError, PLATFORM_NAME, ROOT_DOMAIN } from './api';

type Form = { store_name: string; owner_name: string; email: string; password: string; subdomain: string; business_type: string; plan_id: string; interval: 'monthly' | 'annual' };
const empty: Form = { store_name: '', owner_name: '', email: '', password: '', subdomain: '', business_type: 'clothing', plan_id: '', interval: 'monthly' };
type PublicPlan = { id: string; name: string; description: string; monthly_price: number; annual_price: number; limits: Record<string, number | null>; features: string[] };
const npr = (p: number) => formatMoney(p, 'NPR').replace(/\.00$/, '');
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);

/** Root domain: what the platform is, and self-service signup. */
export function PlatformHome() {
  const [form, setForm] = useState(empty);
  const [subTouched, setSubTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [availability, setAvailability] = useState<{ ok: boolean; msg: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [plans, setPlans] = useState<PublicPlan[]>([]);
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => {
    api<{ items: PublicPlan[] }>('/plans').then((r) => { setPlans(r.items); setForm((f) => ({ ...f, plan_id: f.plan_id || r.items[0]?.id || '' })); }).catch(() => {});
  }, []);

  useEffect(() => { document.title = `${PLATFORM_NAME}: your shop online`; }, []);
  useEffect(() => { if (!subTouched) setForm((f) => ({ ...f, subdomain: slugify(f.store_name) })); }, [form.store_name, subTouched]);
  useEffect(() => {
    if (form.subdomain.length < 3) return setAvailability(null);
    const t = setTimeout(async () => {
      const r = await api<{ available: boolean; reason?: string }>(`/subdomains/${encodeURIComponent(form.subdomain)}/availability`).catch(() => null);
      if (r) setAvailability({ ok: r.available, msg: r.available ? 'Available' : r.reason ?? 'Already taken' });
    }, 350);
    return () => clearTimeout(t);
  }, [form.subdomain]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const parsed = signupSchema.safeParse({ ...form, plan_id: form.plan_id || undefined });
    if (!parsed.success) {
      return setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    }
    setErrors({});
    setSubmitting(true);
    try {
      await api('/signup', { method: 'POST', body: JSON.stringify(parsed.data) });
      setCreated(parsed.data.subdomain);
    } catch (err) {
      setErrors(err instanceof ApiError ? { ...err.fields, _: err.fields ? '' : err.message } : { _: 'Could not reach the server' });
    } finally {
      setSubmitting(false);
    }
  }

  const storeUrl = (sub: string) => `${location.protocol}//${sub}.${location.host}`;

  return (
    <div className="min-h-screen bg-paper font-sans text-ink">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <span className="text-lg font-semibold tracking-tight">{PLATFORM_NAME}</span>
      </header>
      <main className="mx-auto grid max-w-6xl gap-12 px-6 pb-20 pt-8 lg:grid-cols-[1fr_440px] lg:pt-16">
        <section className="max-w-xl">
          <h1 className="text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">Your shop, online and in stock.</h1>
          <p className="mt-5 text-lg text-ink/70">
            One monthly membership gives your store its own website, an inventory system that keeps counts honest,
            and a theme editor for Dashain, Tihar and every season in between. No code needed.
          </p>
          <ul className="mt-8 space-y-3 text-sm text-ink/80">
            <li><strong className="font-semibold text-ink">Your own address</strong>: yourshop.{ROOT_DOMAIN}</li>
            <li><strong className="font-semibold text-ink">Stock you can trust</strong>: every change is recorded with who, when and why</li>
            <li><strong className="font-semibold text-ink">Festival-ready themes</strong>: switch by hand or let them change on their dates</li>
            <li><strong className="font-semibold text-ink">14 days free</strong>, then monthly or yearly</li>
          </ul>
        </section>

        <Card className="p-6">
          {created ? (
            <div className="space-y-4">
              <h2 className="text-xl font-semibold">Your store is ready</h2>
              <p className="text-sm text-ink/70">Log in to your dashboard with the email and password you just chose.</p>
              <a className="inline-flex h-9 items-center rounded-md bg-ink px-4 text-sm font-medium text-paper" href={`${storeUrl(created)}/admin/login?email=${encodeURIComponent(form.email)}`}>
                Go to my dashboard
              </a>
              <p className="text-sm text-ink/60">Your website: <a className="underline" href={storeUrl(created)}>{created}.{ROOT_DOMAIN}</a></p>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="space-y-4">
              <h2 className="text-xl font-semibold">Start your free trial</h2>
              {errors._ && <Alert>{errors._}</Alert>}
              <Field label="Store name" error={errors.store_name}>{(id, d) => <Input id={id} aria-describedby={d} aria-invalid={!!errors.store_name} value={form.store_name} onChange={set('store_name')} autoComplete="organization" />}</Field>
              <Field label="Web address" error={errors.subdomain} hint={availability?.msg ?? `Letters, numbers and hyphens`}>
                {(id, d) => (
                  <div className="flex items-center gap-2">
                    <Input id={id} aria-describedby={d} aria-invalid={!!errors.subdomain || availability?.ok === false} value={form.subdomain}
                      onChange={(e) => { setSubTouched(true); setForm((f) => ({ ...f, subdomain: e.target.value.toLowerCase() })); }} />
                    <span className="shrink-0 text-sm text-ink/60">.{ROOT_DOMAIN}</span>
                  </div>
                )}
              </Field>
              <Field label="Your name" error={errors.owner_name}>{(id, d) => <Input id={id} aria-describedby={d} aria-invalid={!!errors.owner_name} value={form.owner_name} onChange={set('owner_name')} autoComplete="name" />}</Field>
              <Field label="Email" error={errors.email}>{(id, d) => <Input id={id} type="email" aria-describedby={d} aria-invalid={!!errors.email} value={form.email} onChange={set('email')} autoComplete="email" />}</Field>
              <Field label="Password" error={errors.password} hint="At least 10 characters">{(id, d) => <Input id={id} type="password" aria-describedby={d} aria-invalid={!!errors.password} value={form.password} onChange={set('password')} autoComplete="new-password" />}</Field>
              <Field label="Business type">{(id) => (
                <Select id={id} value={form.business_type} onChange={set('business_type')}>
                  {BUSINESS_TYPES.map((b) => <option key={b} value={b}>{b[0].toUpperCase() + b.slice(1)}</option>)}
                </Select>
              )}</Field>
              {!!plans.length && (
                <fieldset>
                  <legend className="mb-1.5 text-sm font-medium">Plan</legend>
                  <div role="radiogroup" aria-label="Billing period" className="mb-2 inline-flex rounded-md border border-line bg-white p-0.5 text-xs">
                    {(['monthly', 'annual'] as const).map((v) => (
                      <button type="button" key={v} role="radio" aria-checked={form.interval === v} onClick={() => setForm((f) => ({ ...f, interval: v }))}
                        className={`rounded px-2.5 py-1 ${form.interval === v ? 'bg-ink text-paper' : ''}`}>{v === 'monthly' ? 'Monthly' : 'Yearly (save)'}</button>
                    ))}
                  </div>
                  <div className="space-y-2">
                    {plans.map((p) => (
                      <label key={p.id} className={`flex cursor-pointer items-start gap-3 rounded-md border p-3 text-sm ${form.plan_id === p.id ? 'border-ink' : 'border-line'}`}>
                        <input type="radio" name="plan" className="mt-1" checked={form.plan_id === p.id} onChange={() => setForm((f) => ({ ...f, plan_id: p.id }))} />
                        <span className="flex-1">
                          <span className="flex justify-between gap-2 font-medium"><span>{p.name}</span><span className="tabular-nums">{npr(form.interval === 'annual' ? p.annual_price : p.monthly_price)}<span className="font-normal text-ink/60"> / {form.interval === 'annual' ? 'year' : 'month'}</span></span></span>
                          <span className="block text-xs text-ink/60">{p.description} {p.limits.products === null ? 'Unlimited' : `Up to ${p.limits.products}`} products.</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <Button type="submit" className="w-full" disabled={submitting}>{submitting ? 'Creating your store…' : 'Create my store'}</Button>
              <p className="text-xs text-ink/50">14 days free. You won't be charged today; pay with eSewa or Khalti before the trial ends.</p>
            </form>
          )}
        </Card>
      </main>
    </div>
  );
}
