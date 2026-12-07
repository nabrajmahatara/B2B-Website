import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useParams, useSearchParams } from 'react-router';
import { formatMoney, googleFontsHref, themeToCssVars, type ThemeInput } from '@platform/shared';
import { ThemeEffect } from '@platform/ui';
import { api, ApiError } from './api';
import { AccountPage, BirthdayBanner, ForgotPage, LoginPage, ResetPage, SignupPage, useAccount, WishlistButton } from './account';
import { CartPage, PaymentReturn } from './checkout';
import { Menu, parseSpecs, ProductList, SpecTable } from './layouts';
import { button, Ctx, dict, link, optionLabel, Picture, useCart, useStore, wrap, type Locale, type ProductPage, type PublicProduct, type PublicVariant, type StoreInfo } from './shop';

// ---------- Shell ----------
export function Storefront() {
  const q = useQuery({ queryKey: ['storefront'], queryFn: () => api<{ store: StoreInfo; theme: ThemeInput }>('/storefront') });
  const [locale, setLocale] = useState<Locale | null>(() => localStorage.getItem('locale') as Locale | null);
  const cart = useCart();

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
    <Ctx.Provider value={{ t: dict[active], locale: active, setLocale: choose, store, cart }}>
      <Shell theme={q.data.theme}>
        <Routes>
          <Route index element={store.layout === 'menu' ? <Menu headline={q.data.theme.text.headline} subtext={q.data.theme.text.subtext} /> : <Home theme={q.data.theme} />} />
          <Route path="products" element={store.layout === 'menu' ? <Navigate to="/" replace /> : <Products />} />
          <Route path="products/:id" element={<ProductDetail />} />
          <Route path="about" element={<About />} />
          <Route path="contact" element={<Contact />} />
          <Route path="cart" element={<CartPage />} />
          <Route path="checkout/return/:id" element={<PaymentReturn />} />
          <Route path="account" element={<AccountPage />} />
          <Route path="account/login" element={<LoginPage />} />
          <Route path="account/signup" element={<SignupPage />} />
          <Route path="account/forgot" element={<ForgotPage />} />
          <Route path="account/reset" element={<ResetPage />} />
        </Routes>
      </Shell>
    </Ctx.Provider>
  );
}

function Shell({ theme, children }: { theme: ThemeInput; children: ReactNode }) {
  const { t, locale, setLocale, store, cart } = useStore();
  useEffect(() => { document.title = store.name; document.documentElement.lang = locale; }, [store.name, locale]);
  const count = cart.lines.reduce((n, l) => n + l.quantity, 0);
  const account = useAccount();
  const [shop, shopLabel] = store.layout === 'menu' ? ['/', t.menu] : ['/products', t.products];
  const nav = ({ isActive }: { isActive: boolean }) => `whitespace-nowrap border-b-2 py-1 text-[15px] ${isActive ? 'border-current' : 'border-transparent opacity-80 hover:opacity-100'}`;
  return (
    <div style={themeToCssVars(theme)} className="flex min-h-screen flex-col bg-t-bg font-t-body text-t-text antialiased">
      <div className="pointer-events-none fixed inset-0 z-50"><ThemeEffect effect={theme.effect} density={30} /></div>
      {theme.text.banner && <p className="bg-t-accent px-4 py-2 text-center text-sm font-medium text-t-on-accent">{theme.text.banner}</p>}
      <header className="sticky top-0 z-40 border-b border-t-border bg-t-header text-t-header-text">
        <div className={`${wrap} flex items-center gap-6 py-4`}>
          <Link to="/" className="mr-auto font-t-heading text-xl font-bold leading-tight sm:text-2xl">{store.name}</Link>
          <nav aria-label="Main" className="hidden items-center gap-6 md:flex">
            <NavLink to={shop} end className={nav}>{shopLabel}</NavLink>
            <NavLink to="/about" className={nav}>{t.about}</NavLink>
            <NavLink to="/contact" className={nav}>{t.contact}</NavLink>
          </nav>
          <button onClick={() => setLocale(locale === 'en' ? 'ne' : 'en')} className="text-sm opacity-80 hover:opacity-100" lang={locale === 'en' ? 'ne' : 'en'}>
            {locale === 'en' ? 'नेपाली' : 'English'}
          </button>
          <NavLink to={account.data ? '/account' : '/account/login'} className="whitespace-nowrap text-[15px] opacity-80 hover:opacity-100">{account.data ? t.account : t.logIn}</NavLink>
          <NavLink to="/cart" className="inline-flex items-center gap-2 text-[15px] font-medium">
            {t.cart}
            <span className={`grid h-6 min-w-6 place-items-center rounded-full px-1.5 text-xs font-semibold tabular-nums ${count ? 'bg-t-accent text-t-on-accent' : 'border border-current opacity-60'}`}>{count}</span>
          </NavLink>
        </div>
        <nav aria-label="Main" className={`${wrap} -mt-1 flex gap-6 overflow-x-auto pb-3 md:hidden`}>
          <NavLink to={shop} end className={nav}>{shopLabel}</NavLink>
          <NavLink to="/about" className={nav}>{t.about}</NavLink>
          <NavLink to="/contact" className={nav}>{t.contact}</NavLink>
        </nav>
      </header>
      <BirthdayBanner />
      <main className="flex-1">{children}</main>
      <footer className="mt-20 bg-t-footer text-t-footer-text">
        <div className={`${wrap} grid gap-10 py-12 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr]`}>
          <div>
            <p className="font-t-heading text-xl font-bold">{store.name}</p>
            {store.about && <p className="mt-3 line-clamp-4 max-w-sm text-sm leading-relaxed opacity-80">{store.about}</p>}
          </div>
          {(store.contact.phone || store.contact.email || store.contact.address) && (
            <div className="text-sm leading-relaxed">
              <p className="mb-2 font-semibold">{t.visit}</p>
              {store.contact.address && <p className="opacity-80">{store.contact.address}</p>}
              {store.contact.phone && <p><a className="opacity-80 hover:opacity-100" href={`tel:${store.contact.phone}`}>{store.contact.phone}</a></p>}
              {store.contact.email && <p><a className="opacity-80 hover:opacity-100" href={`mailto:${store.contact.email}`}>{store.contact.email}</a></p>}
            </div>
          )}
          <nav aria-label="Footer" className="flex flex-col items-start gap-1.5 text-sm">
            <Link to={shop} className="opacity-80 hover:opacity-100">{shopLabel}</Link>
            <Link to="/about" className="opacity-80 hover:opacity-100">{t.about}</Link>
            <Link to="/contact" className="opacity-80 hover:opacity-100">{t.contact}</Link>
          </nav>
        </div>
        <div className={wrap}>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-current/15 py-5 text-xs opacity-70">
            <span>© {new Date().getFullYear()} {store.name}</span>
            <a href="/admin/login" className="hover:opacity-100">{t.ownerLogin}</a>
          </div>
        </div>
      </footer>
    </div>
  );
}

// ---------- Pages ----------
function Home({ theme }: { theme: ThemeInput }) {
  const { t } = useStore();
  const q = useQuery({ queryKey: ['products', 'home'], queryFn: () => api<ProductPage>('/storefront/products?limit=8') });
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<{ items: string[] }>('/storefront/categories') });
  // The hero shows the store's own products, not stock photography.
  const pics = (q.data?.items ?? []).filter((p) => p.images[0]).slice(0, 3);
  return (
    <>
      <section className="border-b border-t-border">
        <div className={`${wrap} grid items-center gap-10 py-12 md:grid-cols-[1.05fr_1fr] md:py-16`}>
          <div className="max-w-xl">
            <h1 className="font-t-heading text-[40px] font-bold leading-[1.08] sm:text-[52px] lg:text-[60px]">{theme.text.headline}</h1>
            {theme.text.subtext && <p className="mt-5 max-w-md text-lg leading-relaxed text-t-soft">{theme.text.subtext}</p>}
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
              <Link to="/products" className={button}>{theme.text.button}</Link>
              <Link to="/about" className={link}>{t.about}</Link>
            </div>
          </div>
          {pics.length > 0 && (
            <div className={`grid gap-3 ${pics.length > 1 ? 'grid-cols-[1.25fr_1fr]' : ''}`}>
              <Link to={`/products/${pics[0].id}`} className={`overflow-hidden rounded-t bg-t-card ${pics.length > 2 ? 'row-span-2' : ''}`}>
                <img src={pics[0].images[0]} alt={pics[0].name} className="aspect-[4/5] h-full w-full object-cover" />
              </Link>
              {pics.slice(1).map((p) => (
                <Link key={p.id} to={`/products/${p.id}`} className="overflow-hidden rounded-t bg-t-card">
                  <img src={p.images[0]} alt={p.name} className={`w-full object-cover ${pics.length > 2 ? 'aspect-square' : 'aspect-[4/5] h-full'}`} />
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      {!!cats.data?.items.length && (
        <section className={`${wrap} pt-12`} aria-labelledby="cats">
          <h2 id="cats" className="text-sm font-semibold text-t-soft">{t.byCategory}</h2>
          <ul className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
            {cats.data.items.map((c) => (
              <li key={c}><Link to={`/products?category=${encodeURIComponent(c)}`} className="font-t-heading text-2xl font-bold hover:text-t-accent sm:text-3xl">{c}</Link></li>
            ))}
          </ul>
        </section>
      )}

      <section className={`${wrap} pt-14`} aria-labelledby="new">
        <div className="mb-6 flex items-baseline justify-between gap-4">
          <h2 id="new" className="font-t-heading text-2xl font-bold sm:text-3xl">{t.newArrivals}</h2>
          <Link to="/products" className={link}>{t.viewAll}</Link>
        </div>
        <ProductList page={q.data} loading={q.isPending} />
      </section>
    </>
  );
}

function Products() {
  const { t, store } = useStore();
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
  const tab = (active: boolean) => `whitespace-nowrap border-b-2 pb-2 text-[15px] ${active ? 'border-t-accent font-semibold' : 'border-transparent text-t-soft hover:text-t-text'}`;
  return (
    <div className={`${wrap} pt-10`}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="font-t-heading text-3xl font-bold sm:text-4xl">{category || t.products}</h1>
        <form role="search" className="w-full sm:w-72" onSubmit={(e) => { e.preventDefault(); update({ search: draft.trim(), page: '' }); }}>
          <label className="sr-only" htmlFor="search">{t.search}</label>
          <input id="search" type="search" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t.search}
            className="h-11 w-full rounded-t border border-t-border bg-t-card px-4 text-t-text placeholder:text-t-soft focus:border-t-accent focus:outline-none" />
        </form>
      </div>
      {store.layout === 'shelf' && !!cats.data?.items.length ? (
        // Shelf: the category list stays beside the products, like aisle signs.
        <div className="mt-6 grid gap-6 md:grid-cols-[180px_minmax(0,1fr)]">
          <nav aria-label={t.categories} className="flex gap-2 overflow-x-auto md:flex-col md:gap-0.5">
            {['', ...cats.data.items].map((c) => (
              <button key={c || 'all'} onClick={() => update({ category: c, page: '' })} aria-current={c === category ? 'true' : undefined}
                className={`whitespace-nowrap rounded-t px-3 py-1.5 text-left text-[15px] ${c === category ? 'bg-t-accent font-semibold text-t-on-accent' : 'hover:bg-t-card'}`}>{c || t.all}</button>
            ))}
          </nav>
          <ProductList page={q.data} loading={q.isPending} />
        </div>
      ) : (
        <>
          {!!cats.data?.items.length && (
            <div className="mt-6 flex gap-6 overflow-x-auto border-b border-t-border">
              <button className={tab(!category)} onClick={() => update({ category: '', page: '' })}>{t.all}</button>
              {cats.data.items.map((c) => <button key={c} className={tab(c === category)} onClick={() => update({ category: c, page: '' })}>{c}</button>)}
            </div>
          )}
          <div className="mt-8"><ProductList page={q.data} loading={q.isPending} /></div>
        </>
      )}
      {pages > 1 && (
        <nav aria-label="Pagination" className="mt-10 flex items-center justify-center gap-6 text-[15px]">
          <button disabled={page <= 1} onClick={() => update({ page: String(page - 1) })} className="font-medium disabled:opacity-35">{t.prev}</button>
          <span className="tabular-nums text-t-soft">{page} / {pages}</span>
          <button disabled={page >= pages} onClick={() => update({ page: String(page + 1) })} className="font-medium disabled:opacity-35">{t.next}</button>
        </nav>
      )}
    </div>
  );
}

function ProductDetail() {
  const { id } = useParams();
  const { t, store, cart } = useStore();
  const q = useQuery({ queryKey: ['product', id], queryFn: () => api<PublicProduct>(`/storefront/products/${id}`) });
  const [variantId, setVariantId] = useState<string>();
  const [qty, setQty] = useState(1);
  const [img, setImg] = useState(0);
  const [added, setAdded] = useState(false);
  if (q.isPending) return <p className={`${wrap} pt-10 text-t-soft`}>{t.loading}</p>;
  if (q.isError) return <p className={`${wrap} pt-10`}>{t.productMissing} <Link to="/products" className="underline">{t.back}</Link></p>;
  const p = q.data;
  const v = p.variants.find((x) => x.id === variantId) ?? p.variants.find((x) => x.in_stock) ?? p.variants[0];
  const label = (x: PublicVariant) => optionLabel(x) || '—';
  const { specs, text } = store.layout === 'catalogue' ? parseSpecs(p.description) : { specs: [], text: p.description };
  const pays = store.checkout.methods.map((m) => (m === 'cod' ? t.pay_cod : t[`pay_${m}`])).join(', ');
  const step = 'grid size-11 place-items-center text-lg disabled:opacity-35';
  return (
    <div className={`${wrap} pt-8`}>
      <nav aria-label="Breadcrumb" className="text-sm text-t-soft">
        <Link to="/products" className="hover:text-t-text hover:underline">{t.products}</Link>
        {p.category && <> <span aria-hidden="true">/</span> <Link to={`/products?category=${encodeURIComponent(p.category)}`} className="hover:text-t-text hover:underline">{p.category}</Link></>}
      </nav>
      <div className="mt-6 grid gap-10 md:grid-cols-[1.1fr_1fr] lg:gap-16">
        <div>
          <div className="aspect-square md:aspect-[4/5] overflow-hidden rounded-t bg-t-card ring-1 ring-t-border ring-inset">
            <Picture src={p.images[img]} name={p.name} eager />
          </div>
          {p.images.length > 1 && (
            <div className="mt-3 flex gap-3">
              {p.images.map((src, i) => (
                <button key={src} onClick={() => setImg(i)} aria-label={`${p.name} ${i + 1}`} aria-pressed={i === img}
                  className={`size-16 overflow-hidden rounded-t ring-2 ${i === img ? 'ring-t-accent' : 'ring-transparent'}`}><img src={src} alt="" className="size-full object-cover" /></button>
              ))}
            </div>
          )}
        </div>
        <div className="md:pt-4">
          <h1 className="font-t-heading text-3xl font-bold leading-tight sm:text-4xl">{p.name}</h1>
          <p className="mt-3 text-2xl tabular-nums">{v && formatMoney(v.price, store.currency)}</p>
          <p className="mt-2 flex items-center gap-2 text-sm">
            <span aria-hidden="true" className={`size-2 rounded-full ${v?.in_stock ? 'bg-t-accent' : 'bg-t-soft'}`} />{v?.in_stock ? t.inStock : t.outOfStock}
          </p>
          {p.variants.length > 1 && (
            <fieldset className="mt-8">
              <legend className="text-sm font-semibold">{t.options}</legend>
              <div className="mt-3 flex flex-wrap gap-2">
                {p.variants.map((x) => (
                  <button key={x.id} onClick={() => { setVariantId(x.id); setAdded(false); }} aria-pressed={x.id === v?.id}
                    className={`min-w-12 rounded-t border px-4 py-2 text-[15px] ${x.id === v?.id ? 'border-t-text bg-t-text text-t-bg' : 'border-t-border bg-t-card hover:border-t-text'} ${!x.in_stock ? 'text-t-soft line-through' : ''}`}>
                    {label(x)}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
          {v?.in_stock && (
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <div className="inline-flex items-center rounded-t border border-t-border bg-t-card" role="group" aria-label={t.quantity}>
                <button className={step} onClick={() => setQty(Math.max(1, qty - 1))} disabled={qty <= 1} aria-label={t.less}>−</button>
                <span className="w-8 text-center tabular-nums" aria-live="polite">{qty}</span>
                <button className={step} onClick={() => setQty(Math.min(20, qty + 1))} disabled={qty >= 20} aria-label={t.more}>+</button>
              </div>
              <button className={`${button} flex-1 sm:flex-none`} onClick={() => {
                cart.add({ variant_id: v.id, product_id: p.id, name: p.name, option: label(v) === '—' ? '' : label(v), price: v.price, image: p.images[0], quantity: qty });
                setAdded(true);
              }}>{t.addToCart}</button>
            </div>
          )}
          {added && <p role="status" className="mt-3 text-sm">{t.added}. <Link to="/cart" className="font-medium underline">{t.viewCart}</Link></p>}
          <WishlistButton productId={p.id} />
          <p className="mt-6 border-l-2 border-t-accent pl-3 text-sm leading-relaxed text-t-soft">{t.howPay.replace('?', ':')} {pays}.</p>
          {text && <p className="mt-8 max-w-prose whitespace-pre-line leading-relaxed">{text}</p>}
          <SpecTable specs={specs} />
        </div>
      </div>
    </div>
  );
}

function About() {
  const { t, store } = useStore();
  return (
    <article className={`${wrap} max-w-3xl pt-12`}>
      <h1 className="font-t-heading text-4xl font-bold">{t.about}</h1>
      <p className="mt-6 whitespace-pre-line text-lg leading-relaxed">{store.about || store.name}</p>
    </article>
  );
}

function Contact() {
  const { t, store } = useStore();
  const rows = [[t.phone, store.contact.phone, `tel:${store.contact.phone}`], [t.email, store.contact.email, `mailto:${store.contact.email}`], [t.address, store.contact.address, '']] as const;
  return (
    <article className={`${wrap} max-w-3xl pt-12`}>
      <h1 className="font-t-heading text-4xl font-bold">{t.contact}</h1>
      <dl className="mt-8 divide-y divide-t-border border-y border-t-border">
        {rows.filter(([, v]) => v).map(([k, v, href]) => (
          <div key={k} className="grid gap-1 py-4 sm:grid-cols-[160px_1fr]"><dt className="text-t-soft">{k}</dt><dd className="text-lg">{href ? <a className="underline decoration-t-border underline-offset-4 hover:decoration-current" href={href}>{v}</a> : v}</dd></div>
        ))}
      </dl>
    </article>
  );
}
