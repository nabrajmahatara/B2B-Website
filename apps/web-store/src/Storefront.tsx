import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes, useParams, useSearchParams } from 'react-router';
import { formatMoney, googleFontsHref, themeToCssVars, type ThemeInput } from '@platform/shared';
import { ThemeEffect } from '@platform/ui';
import { api, ApiError } from './api';

// ---------- Data ----------
type StoreInfo = { name: string; currency: string; default_locale: 'en' | 'ne'; about: string; contact: { email: string; phone: string; address: string } };
type PublicVariant = { id: string; size?: string; color?: string; price: number; in_stock: boolean };
type PublicProduct = { id: string; name: string; description: string; category: string; images: string[]; price_from: number; in_stock: boolean; variants: PublicVariant[] };
type ProductPage = { items: PublicProduct[]; total: number; page: number; limit: number };

// ---------- i18n ----------
const dict = {
  en: {
    home: 'Home', products: 'Products', about: 'About', contact: 'Contact', search: 'Search products', all: 'All',
    inStock: 'In stock', outOfStock: 'Out of stock', from: 'From', newArrivals: 'New arrivals', viewAll: 'View all',
    ownerLogin: 'Owner login', noProducts: 'No products found.', prev: 'Previous', next: 'Next', loading: 'Loading…',
    orderNote: 'To order, contact the store.', phone: 'Phone', email: 'Email', address: 'Address', back: 'Back to products',
    notFound: 'There is no store at this address.', unavailable: 'This store is temporarily unavailable. Please check back soon.',
    productMissing: 'This product is no longer available.', error: 'Something went wrong. Please refresh the page.',
  },
  ne: {
    home: 'गृहपृष्ठ', products: 'उत्पादनहरू', about: 'हाम्रो बारेमा', contact: 'सम्पर्क', search: 'उत्पादन खोज्नुहोस्', all: 'सबै',
    inStock: 'स्टकमा छ', outOfStock: 'स्टक सकियो', from: 'देखि', newArrivals: 'नयाँ आगमन', viewAll: 'सबै हेर्नुहोस्',
    ownerLogin: 'सञ्चालक लगइन', noProducts: 'कुनै उत्पादन भेटिएन।', prev: 'अघिल्लो', next: 'अर्को', loading: 'लोड हुँदैछ…',
    orderNote: 'अर्डर गर्न पसलमा सम्पर्क गर्नुहोस्।', phone: 'फोन', email: 'इमेल', address: 'ठेगाना', back: 'उत्पादनहरूमा फर्कनुहोस्',
    notFound: 'यो ठेगानामा कुनै पसल छैन।', unavailable: 'यो पसल अस्थायी रूपमा उपलब्ध छैन। कृपया पछि फेरि हेर्नुहोस्।',
    productMissing: 'यो उत्पादन अब उपलब्ध छैन।', error: 'केही गडबड भयो। कृपया पृष्ठ रिफ्रेस गर्नुहोस्।',
  },
};
type Locale = keyof typeof dict;
const Ctx = createContext<{ t: (typeof dict)['en']; locale: Locale; setLocale: (l: Locale) => void; store: StoreInfo }>(null!);
const useStore = () => useContext(Ctx);

// ---------- Shell ----------
export function Storefront() {
  const q = useQuery({ queryKey: ['storefront'], queryFn: () => api<{ store: StoreInfo; theme: ThemeInput }>('/storefront') });
  const [locale, setLocale] = useState<Locale | null>(() => localStorage.getItem('locale') as Locale | null);

  const theme = q.data?.theme;
  useEffect(() => {
    if (!theme) return;
    const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: googleFontsHref(theme) });
    document.head.appendChild(link);
    return () => link.remove();
  }, [theme?.fonts.heading, theme?.fonts.body]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.isPending) return <div className="p-10 text-center text-sm text-ink/60">Loading…</div>;
  if (q.isError) {
    const code = q.error instanceof ApiError ? q.error.code : '';
    const msg = code === 'STORE_NOT_FOUND' ? dict.en.notFound : code === 'STORE_UNAVAILABLE' ? dict.en.unavailable : dict.en.error;
    return <div className="grid min-h-screen place-items-center bg-paper p-6 text-center font-sans text-lg text-ink/80">{msg}</div>;
  }

  const { store } = q.data;
  const active = locale ?? store.default_locale;
  const choose = (l: Locale) => { localStorage.setItem('locale', l); setLocale(l); };
  return (
    <Ctx.Provider value={{ t: dict[active], locale: active, setLocale: choose, store }}>
      <Shell theme={q.data.theme}>
        <Routes>
          <Route index element={<Home theme={q.data.theme} />} />
          <Route path="products" element={<Products />} />
          <Route path="products/:id" element={<ProductDetail />} />
          <Route path="about" element={<About />} />
          <Route path="contact" element={<Contact />} />
        </Routes>
      </Shell>
    </Ctx.Provider>
  );
}

function Shell({ theme, children }: { theme: ThemeInput; children: ReactNode }) {
  const { t, locale, setLocale, store } = useStore();
  useEffect(() => { document.title = store.name; document.documentElement.lang = locale; }, [store.name, locale]);
  const nav = ({ isActive }: { isActive: boolean }) => `px-1 py-1 text-sm ${isActive ? 'font-semibold underline underline-offset-4' : 'opacity-85 hover:opacity-100'}`;
  return (
    <div style={themeToCssVars(theme)} className="flex min-h-screen flex-col bg-t-bg font-t-body text-t-text">
      <div className="pointer-events-none fixed inset-0 z-50"><ThemeEffect effect={theme.effect} density={30} /></div>
      {theme.text.banner && <div className="bg-t-accent px-4 py-2 text-center text-sm font-medium text-t-on-accent">{theme.text.banner}</div>}
      <header className="border-b border-t-border bg-t-header text-t-header-text">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-4">
          <Link to="/" className="font-t-heading text-xl font-bold">{store.name}</Link>
          <nav aria-label="Main" className="flex items-center gap-4">
            <NavLink to="/" end className={nav}>{t.home}</NavLink>
            <NavLink to="/products" className={nav}>{t.products}</NavLink>
            <NavLink to="/about" className={nav}>{t.about}</NavLink>
            <NavLink to="/contact" className={nav}>{t.contact}</NavLink>
            <button onClick={() => setLocale(locale === 'en' ? 'ne' : 'en')} className="rounded-t border border-current px-2 py-0.5 text-xs opacity-85 hover:opacity-100" aria-label="Change language">
              {locale === 'en' ? 'नेपाली' : 'English'}
            </button>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-5 py-8">{children}</main>
      <footer className="bg-t-footer text-t-footer-text">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-6 text-sm">
          <span>© {new Date().getFullYear()} {store.name}{store.contact.phone && ` · ${store.contact.phone}`}</span>
          <a href="/admin/login" className="text-xs opacity-70 hover:opacity-100">{t.ownerLogin}</a>
        </div>
      </footer>
    </div>
  );
}

// ---------- Pages ----------
function Home({ theme }: { theme: ThemeInput }) {
  const { t } = useStore();
  const q = useQuery({ queryKey: ['products', 'home'], queryFn: () => api<ProductPage>('/storefront/products?limit=8') });
  return (
    <>
      <section className="rounded-t bg-t-card px-6 py-14 text-center ring-1 ring-t-border sm:py-20">
        <h1 className="mx-auto max-w-3xl font-t-heading text-4xl font-bold leading-tight sm:text-5xl">{theme.text.headline}</h1>
        {theme.text.subtext && <p className="mx-auto mt-4 max-w-xl text-lg text-t-soft">{theme.text.subtext}</p>}
        <Link to="/products" className="mt-8 inline-flex rounded-t bg-t-accent px-6 py-3 font-semibold text-t-on-accent hover:opacity-90">{theme.text.button}</Link>
      </section>
      <section className="mt-12">
        <div className="mb-5 flex items-baseline justify-between">
          <h2 className="font-t-heading text-2xl font-bold">{t.newArrivals}</h2>
          <Link to="/products" className="text-sm underline underline-offset-4">{t.viewAll}</Link>
        </div>
        <Grid page={q.data} loading={q.isPending} />
      </section>
    </>
  );
}

function Products() {
  const { t } = useStore();
  const [params, setParams] = useSearchParams();
  const search = params.get('search') ?? '';
  const category = params.get('category') ?? '';
  const page = Number(params.get('page') ?? 1);
  const [draft, setDraft] = useState(search);
  const update = (patch: Record<string, string>) => setParams((p) => {
    for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
    return p;
  });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<{ items: string[] }>('/storefront/categories') });
  const qs = new URLSearchParams({ page: String(page), ...(search && { search }), ...(category && { category }) });
  const q = useQuery({ queryKey: ['products', qs.toString()], queryFn: () => api<ProductPage>(`/storefront/products?${qs}`) });
  const pages = q.data ? Math.ceil(q.data.total / q.data.limit) : 1;
  const chip = (active: boolean) => `rounded-full px-3 py-1 text-sm ring-1 ring-t-border ${active ? 'bg-t-accent text-t-on-accent' : 'bg-t-card hover:opacity-80'}`;
  return (
    <>
      <h1 className="font-t-heading text-3xl font-bold">{t.products}</h1>
      <form role="search" className="mt-5" onSubmit={(e) => { e.preventDefault(); update({ search: draft.trim(), page: '' }); }}>
        <label className="sr-only" htmlFor="search">{t.search}</label>
        <input id="search" type="search" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t.search}
          className="h-11 w-full max-w-md rounded-t border border-t-border bg-t-card px-4 text-t-text placeholder:text-t-soft" />
      </form>
      {!!cats.data?.items.length && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button className={chip(!category)} onClick={() => update({ category: '', page: '' })}>{t.all}</button>
          {cats.data.items.map((c) => <button key={c} className={chip(c === category)} onClick={() => update({ category: c, page: '' })}>{c}</button>)}
        </div>
      )}
      <div className="mt-6"><Grid page={q.data} loading={q.isPending} /></div>
      {pages > 1 && (
        <nav aria-label="Pagination" className="mt-8 flex items-center justify-center gap-4 text-sm">
          <button disabled={page <= 1} onClick={() => update({ page: String(page - 1) })} className="disabled:opacity-40">{t.prev}</button>
          <span>{page} / {pages}</span>
          <button disabled={page >= pages} onClick={() => update({ page: String(page + 1) })} className="disabled:opacity-40">{t.next}</button>
        </nav>
      )}
    </>
  );
}

function Grid({ page, loading }: { page?: ProductPage; loading: boolean }) {
  const { t, store } = useStore();
  if (loading) return <p className="text-t-soft">{t.loading}</p>;
  if (!page?.items.length) return <p className="text-t-soft">{t.noProducts}</p>;
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
      {page.items.map((p) => (
        <li key={p.id}>
          <Link to={`/products/${p.id}`} className="group block overflow-hidden rounded-t bg-t-card ring-1 ring-t-border">
            <div className="aspect-square bg-t-border/40">
              {p.images[0] && <img src={p.images[0]} alt="" loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-[1.03]" />}
            </div>
            <div className="p-3">
              <p className="line-clamp-2 font-medium">{p.name}</p>
              <p className="mt-1 text-sm">{p.variants.length > 1 && `${t.from} `}{formatMoney(p.price_from, store.currency)}</p>
              {!p.in_stock && <p className="mt-1 text-xs text-t-soft">{t.outOfStock}</p>}
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function ProductDetail() {
  const { id } = useParams();
  const { t, store } = useStore();
  const q = useQuery({ queryKey: ['product', id], queryFn: () => api<PublicProduct>(`/storefront/products/${id}`) });
  const [variantId, setVariantId] = useState<string>();
  if (q.isPending) return <p className="text-t-soft">{t.loading}</p>;
  if (q.isError) return <p>{t.productMissing} <Link to="/products" className="underline">{t.back}</Link></p>;
  const p = q.data;
  const v = p.variants.find((x) => x.id === variantId) ?? p.variants.find((x) => x.in_stock) ?? p.variants[0];
  const label = (x: PublicVariant) => [x.size, x.color].filter(Boolean).join(' / ') || '—';
  return (
    <>
      <Link to="/products" className="text-sm underline underline-offset-4">← {t.back}</Link>
      <div className="mt-6 grid gap-8 md:grid-cols-2">
        <div className="aspect-square overflow-hidden rounded-t bg-t-card ring-1 ring-t-border">
          {p.images[0] && <img src={p.images[0]} alt={p.name} className="h-full w-full object-cover" />}
        </div>
        <div>
          {p.category && <p className="text-sm text-t-soft">{p.category}</p>}
          <h1 className="mt-1 font-t-heading text-3xl font-bold">{p.name}</h1>
          <p className="mt-3 text-2xl">{v && formatMoney(v.price, store.currency)}</p>
          {p.variants.length > 1 && (
            <fieldset className="mt-6">
              <legend className="text-sm font-medium">Options</legend>
              <div className="mt-2 flex flex-wrap gap-2">
                {p.variants.map((x) => (
                  <button key={x.id} onClick={() => setVariantId(x.id)} aria-pressed={x.id === v?.id}
                    className={`rounded-t px-3 py-1.5 text-sm ring-1 ring-t-border ${x.id === v?.id ? 'bg-t-accent text-t-on-accent' : 'bg-t-card'} ${!x.in_stock ? 'opacity-50 line-through' : ''}`}>
                    {label(x)}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          <p className="mt-4 text-sm font-medium">{v?.in_stock ? t.inStock : t.outOfStock}</p>
          {p.description && <p className="mt-6 whitespace-pre-line leading-relaxed text-t-soft">{p.description}</p>}
          <p className="mt-8 rounded-t bg-t-card p-4 text-sm ring-1 ring-t-border">
            {t.orderNote}{store.contact.phone && <> {t.phone}: <a className="underline" href={`tel:${store.contact.phone}`}>{store.contact.phone}</a></>}
          </p>
        </div>
      </div>
    </>
  );
}

function About() {
  const { t, store } = useStore();
  return (
    <article className="max-w-2xl">
      <h1 className="font-t-heading text-3xl font-bold">{t.about}</h1>
      <p className="mt-5 whitespace-pre-line leading-relaxed">{store.about || store.name}</p>
    </article>
  );
}

function Contact() {
  const { t, store } = useStore();
  const rows = [[t.phone, store.contact.phone, `tel:${store.contact.phone}`], [t.email, store.contact.email, `mailto:${store.contact.email}`], [t.address, store.contact.address, '']] as const;
  return (
    <article className="max-w-2xl">
      <h1 className="font-t-heading text-3xl font-bold">{t.contact}</h1>
      <dl className="mt-6 space-y-4">
        {rows.filter(([, v]) => v).map(([k, v, href]) => (
          <div key={k}><dt className="text-sm text-t-soft">{k}</dt><dd className="mt-0.5 text-lg">{href ? <a className="underline" href={href}>{v}</a> : v}</dd></div>
        ))}
      </dl>
    </article>
  );
}
