import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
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
    cart: 'Cart', addToCart: 'Add to cart', added: 'Added to cart', emptyCart: 'Your cart is empty.', remove: 'Remove', quantity: 'Quantity',
    total: 'Total', checkout: 'Checkout', yourDetails: 'Your details', name: 'Full name', deliveryAddress: 'Delivery address',
    notes: 'Notes for the store (optional)', emailOptional: 'Email (optional)', placeOrder: 'Place order', placing: 'Placing order…',
    cod: 'Payment: cash on delivery.', thanks: 'Thank you! Your order is placed.', orderNumber: 'Order number', weWillCall: 'The store will call you to confirm delivery.',
    continueShopping: 'Continue shopping', checkFields: 'Please check the highlighted fields.',
    byCategory: 'Shop by category', viewCart: 'View cart', options: 'Options', less: 'One fewer', more: 'One more', visit: 'Visit or call',
  },
  ne: {
    home: 'गृहपृष्ठ', products: 'उत्पादनहरू', about: 'हाम्रो बारेमा', contact: 'सम्पर्क', search: 'उत्पादन खोज्नुहोस्', all: 'सबै',
    inStock: 'स्टकमा छ', outOfStock: 'स्टक सकियो', from: 'देखि', newArrivals: 'नयाँ आगमन', viewAll: 'सबै हेर्नुहोस्',
    ownerLogin: 'सञ्चालक लगइन', noProducts: 'कुनै उत्पादन भेटिएन।', prev: 'अघिल्लो', next: 'अर्को', loading: 'लोड हुँदैछ…',
    orderNote: 'अर्डर गर्न पसलमा सम्पर्क गर्नुहोस्।', phone: 'फोन', email: 'इमेल', address: 'ठेगाना', back: 'उत्पादनहरूमा फर्कनुहोस्',
    notFound: 'यो ठेगानामा कुनै पसल छैन।', unavailable: 'यो पसल अस्थायी रूपमा उपलब्ध छैन। कृपया पछि फेरि हेर्नुहोस्।',
    productMissing: 'यो उत्पादन अब उपलब्ध छैन।', error: 'केही गडबड भयो। कृपया पृष्ठ रिफ्रेस गर्नुहोस्।',
    cart: 'कार्ट', addToCart: 'कार्टमा राख्नुहोस्', added: 'कार्टमा राखियो', emptyCart: 'तपाईंको कार्ट खाली छ।', remove: 'हटाउनुहोस्', quantity: 'संख्या',
    total: 'जम्मा', checkout: 'चेकआउट', yourDetails: 'तपाईंको विवरण', name: 'पूरा नाम', deliveryAddress: 'डेलिभरी ठेगाना',
    notes: 'पसलका लागि टिप्पणी (ऐच्छिक)', emailOptional: 'इमेल (ऐच्छिक)', placeOrder: 'अर्डर गर्नुहोस्', placing: 'अर्डर हुँदैछ…',
    cod: 'भुक्तानी: डेलिभरीमा नगद।', thanks: 'धन्यवाद! तपाईंको अर्डर भयो।', orderNumber: 'अर्डर नम्बर', weWillCall: 'डेलिभरी पक्का गर्न पसलले तपाईंलाई फोन गर्नेछ।',
    continueShopping: 'किनमेल जारी राख्नुहोस्', checkFields: 'कृपया चिन्ह लगाइएका विवरण जाँच्नुहोस्।',
    byCategory: 'श्रेणी अनुसार किनमेल', viewCart: 'कार्ट हेर्नुहोस्', options: 'विकल्पहरू', less: 'एक घटाउनुहोस्', more: 'एक थप्नुहोस्', visit: 'आउनुहोस् वा फोन गर्नुहोस्',
  },
};
type Locale = keyof typeof dict;
type CartLine = { variant_id: string; product_id: string; name: string; option: string; price: number; image?: string; quantity: number };
type Cart = { lines: CartLine[]; add: (l: CartLine) => void; setQty: (variantId: string, n: number) => void; clear: () => void };
const Ctx = createContext<{ t: (typeof dict)['en']; locale: Locale; setLocale: (l: Locale) => void; store: StoreInfo; cart: Cart }>(null!);

function useCart(): Cart {
  const [lines, setLines] = useState<CartLine[]>(() => { try { return JSON.parse(localStorage.getItem('cart') ?? '[]'); } catch { return []; } });
  useEffect(() => localStorage.setItem('cart', JSON.stringify(lines)), [lines]);
  return {
    lines,
    add: (l) => setLines((ls) => ls.some((x) => x.variant_id === l.variant_id) ? ls.map((x) => (x.variant_id === l.variant_id ? { ...x, quantity: Math.min(20, x.quantity + l.quantity) } : x)) : [...ls, l]),
    setQty: (id, n) => setLines((ls) => (n <= 0 ? ls.filter((x) => x.variant_id !== id) : ls.map((x) => (x.variant_id === id ? { ...x, quantity: Math.min(20, n) } : x)))),
    clear: () => setLines([]),
  };
}
const useStore = () => useContext(Ctx);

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
          <Route index element={<Home theme={q.data.theme} />} />
          <Route path="products" element={<Products />} />
          <Route path="products/:id" element={<ProductDetail />} />
          <Route path="about" element={<About />} />
          <Route path="contact" element={<Contact />} />
          <Route path="cart" element={<CartPage />} />
        </Routes>
      </Shell>
    </Ctx.Provider>
  );
}

const wrap = 'mx-auto w-full max-w-6xl px-5 sm:px-8';
const button = 'inline-flex h-12 items-center justify-center rounded-t bg-t-accent px-7 font-semibold text-t-on-accent transition-opacity hover:opacity-90 disabled:opacity-60';

function Shell({ theme, children }: { theme: ThemeInput; children: ReactNode }) {
  const { t, locale, setLocale, store, cart } = useStore();
  useEffect(() => { document.title = store.name; document.documentElement.lang = locale; }, [store.name, locale]);
  const count = cart.lines.reduce((n, l) => n + l.quantity, 0);
  const nav = ({ isActive }: { isActive: boolean }) => `whitespace-nowrap border-b-2 py-1 text-[15px] ${isActive ? 'border-current' : 'border-transparent opacity-80 hover:opacity-100'}`;
  return (
    <div style={themeToCssVars(theme)} className="flex min-h-screen flex-col bg-t-bg font-t-body text-t-text antialiased">
      <div className="pointer-events-none fixed inset-0 z-50"><ThemeEffect effect={theme.effect} density={30} /></div>
      {theme.text.banner && <p className="bg-t-accent px-4 py-2 text-center text-sm font-medium text-t-on-accent">{theme.text.banner}</p>}
      <header className="sticky top-0 z-40 border-b border-t-border bg-t-header text-t-header-text">
        <div className={`${wrap} flex items-center gap-6 py-4`}>
          <Link to="/" className="mr-auto font-t-heading text-xl font-bold leading-tight sm:text-2xl">{store.name}</Link>
          <nav aria-label="Main" className="hidden items-center gap-6 md:flex">
            <NavLink to="/products" className={nav}>{t.products}</NavLink>
            <NavLink to="/about" className={nav}>{t.about}</NavLink>
            <NavLink to="/contact" className={nav}>{t.contact}</NavLink>
          </nav>
          <button onClick={() => setLocale(locale === 'en' ? 'ne' : 'en')} className="text-sm opacity-80 hover:opacity-100" lang={locale === 'en' ? 'ne' : 'en'}>
            {locale === 'en' ? 'नेपाली' : 'English'}
          </button>
          <NavLink to="/cart" className="inline-flex items-center gap-2 text-[15px] font-medium">
            {t.cart}
            <span className={`grid h-6 min-w-6 place-items-center rounded-full px-1.5 text-xs font-semibold tabular-nums ${count ? 'bg-t-accent text-t-on-accent' : 'border border-current opacity-60'}`}>{count}</span>
          </NavLink>
        </div>
        <nav aria-label="Main" className={`${wrap} -mt-1 flex gap-6 overflow-x-auto pb-3 md:hidden`}>
          <NavLink to="/products" className={nav}>{t.products}</NavLink>
          <NavLink to="/about" className={nav}>{t.about}</NavLink>
          <NavLink to="/contact" className={nav}>{t.contact}</NavLink>
        </nav>
      </header>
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
            <Link to="/products" className="opacity-80 hover:opacity-100">{t.products}</Link>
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
              <Link to="/about" className="text-[15px] font-medium underline decoration-t-border decoration-2 underline-offset-[6px] hover:decoration-current">{t.about}</Link>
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
          <Link to="/products" className="text-[15px] font-medium underline decoration-t-border decoration-2 underline-offset-[6px] hover:decoration-current">{t.viewAll}</Link>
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
      {!!cats.data?.items.length && (
        <div className="mt-6 flex gap-6 overflow-x-auto border-b border-t-border">
          <button className={tab(!category)} onClick={() => update({ category: '', page: '' })}>{t.all}</button>
          {cats.data.items.map((c) => <button key={c} className={tab(c === category)} onClick={() => update({ category: c, page: '' })}>{c}</button>)}
        </div>
      )}
      <div className="mt-8"><Grid page={q.data} loading={q.isPending} /></div>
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

/** A product picture, or the product's initial when it has none. */
function Picture({ src, name, eager, className = '' }: { src?: string; name: string; eager?: boolean; className?: string }) {
  return src
    ? <img src={src} alt="" loading={eager ? 'eager' : 'lazy'} className={`h-full w-full object-cover ${className}`} />
    : <span aria-hidden="true" className="grid h-full w-full place-items-center font-t-heading text-5xl font-bold text-t-soft opacity-50">{name.trim()[0]}</span>;
}

function Grid({ page, loading }: { page?: ProductPage; loading: boolean }) {
  const { t, store } = useStore();
  if (loading) return <p className="text-t-soft">{t.loading}</p>;
  if (!page?.items.length) return <p className="py-10 text-t-soft">{t.noProducts}</p>;
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-9 sm:gap-x-6 md:grid-cols-3 lg:grid-cols-4">
      {page.items.map((p, i) => (
        <li key={p.id}>
          <Link to={`/products/${p.id}`} className="group block">
            <div className="relative aspect-[4/5] overflow-hidden rounded-t bg-t-card ring-1 ring-t-border ring-inset">
              <Picture src={p.images[0]} name={p.name} eager={i < 4} className="transition-transform duration-500 group-hover:scale-[1.03]" />
              {!p.in_stock && <span className="absolute left-2 top-2 rounded-t bg-t-bg px-2 py-0.5 text-xs font-medium">{t.outOfStock}</span>}
            </div>
            <p className="mt-3 line-clamp-2 font-medium leading-snug group-hover:underline">{p.name}</p>
            <p className="mt-0.5 text-[15px] tabular-nums text-t-soft">{p.variants.length > 1 && `${t.from} `}{formatMoney(p.price_from, store.currency)}</p>
          </Link>
        </li>
      ))}
    </ul>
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
  const label = (x: PublicVariant) => [x.size, x.color].filter(Boolean).join(' / ') || '—';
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
          <p className="mt-6 border-l-2 border-t-accent pl-3 text-sm leading-relaxed text-t-soft">{t.cod} {t.weWillCall}</p>
          {p.description && <p className="mt-8 max-w-prose whitespace-pre-line leading-relaxed">{p.description}</p>}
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

function CartPage() {
  const { t, store, cart } = useStore();
  const [form, setForm] = useState({ name: '', phone: '', email: '', address: '', notes: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState<{ number: number; total: number } | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID()); // a double-click or retry places one order
  const total = cart.lines.reduce((n, l) => n + l.price * l.quantity, 0);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(''); setErrors({});
    try {
      const { notes, ...customer } = form;
      const order = await api<{ number: number; total: number }>('/storefront/orders', {
        method: 'POST', headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ items: cart.lines.map((l) => ({ variant_id: l.variant_id, quantity: l.quantity })), customer, notes }),
      });
      setPlaced(order); cart.clear(); setKey(crypto.randomUUID());
    } catch (err) {
      if (err instanceof ApiError && err.fields) {
        setErrors(Object.fromEntries(Object.entries(err.fields).map(([k, m]) => [k.replace('customer.', ''), m])));
        setError(t.checkFields);
      } else setError(err instanceof ApiError ? err.message : t.error);
    } finally { setBusy(false); }
  }

  if (placed) return (
    <div className={`${wrap} max-w-xl pt-16 text-center`}>
      <h1 className="font-t-heading text-3xl font-bold">{t.thanks}</h1>
      <dl className="mx-auto mt-6 grid max-w-xs grid-cols-2 border-y border-t-border py-4 text-left">
        <dt className="text-t-soft">{t.orderNumber}</dt><dd className="text-right font-semibold tabular-nums">#{placed.number}</dd>
        <dt className="text-t-soft">{t.total}</dt><dd className="text-right font-semibold tabular-nums">{formatMoney(placed.total, store.currency)}</dd>
      </dl>
      <p className="mt-4 text-t-soft">{t.weWillCall} {t.cod}</p>
      <Link to="/products" className={`${button} mt-8`}>{t.continueShopping}</Link>
    </div>
  );
  if (!cart.lines.length) return (
    <div className={`${wrap} pt-12`}>
      <h1 className="font-t-heading text-4xl font-bold">{t.cart}</h1>
      <p className="mt-4 text-lg text-t-soft">{t.emptyCart}</p>
      <Link to="/products" className={`${button} mt-6`}>{t.continueShopping}</Link>
    </div>
  );

  const field = (k: keyof typeof form, label: string, type = 'text', autoComplete?: string) => (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      {k === 'address' || k === 'notes'
        ? <textarea rows={2} value={form[k]} onChange={set(k)} aria-invalid={!!errors[k]} autoComplete={autoComplete} className="mt-1 w-full rounded-t border border-t-border bg-t-card px-3 py-2 text-t-text" />
        : <input type={type} value={form[k]} onChange={set(k)} aria-invalid={!!errors[k]} autoComplete={autoComplete} className="mt-1 h-11 w-full rounded-t border border-t-border bg-t-card px-3 text-t-text" />}
      {errors[k] && <span className="mt-1 block text-xs text-red-700">{errors[k]}</span>}
    </label>
  );
  return (
    <div className={`${wrap} pt-10`}>
      <h1 className="font-t-heading text-4xl font-bold">{t.cart}</h1>
      <div className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_400px]">
        <ul className="divide-y divide-t-border border-y border-t-border">
          {cart.lines.map((l) => (
            <li key={l.variant_id} className="flex items-center gap-4 py-4">
              <div className="h-20 w-16 shrink-0 overflow-hidden rounded-t bg-t-card">{l.image && <img src={l.image} alt="" className="size-full object-cover" />}</div>
              <div className="min-w-0 flex-1">
                <Link to={`/products/${l.product_id}`} className="font-medium hover:underline">{l.name}</Link>
                {l.option && <p className="text-sm text-t-soft">{l.option}</p>}
                <p className="text-sm">{formatMoney(l.price, store.currency)}</p>
              </div>
              <label className="text-xs"><span className="sr-only">{t.quantity}</span>
                <input type="number" min={1} max={20} value={l.quantity} onChange={(e) => cart.setQty(l.variant_id, Number(e.target.value) || 1)} className="h-10 w-16 rounded-t border border-t-border bg-t-bg px-2 text-t-text" />
              </label>
              <button className="text-sm underline" onClick={() => cart.setQty(l.variant_id, 0)}>{t.remove}</button>
            </li>
          ))}
          <li className="flex justify-between py-4 text-lg font-semibold"><span>{t.total}</span><span className="tabular-nums">{formatMoney(total, store.currency)}</span></li>
        </ul>
        <form onSubmit={submit} className="h-fit space-y-4 rounded-t bg-t-card p-6 ring-1 ring-t-border ring-inset" noValidate>
          <h2 className="font-t-heading text-xl font-bold">{t.yourDetails}</h2>
          {error && <p role="alert" className="rounded-t border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {field('name', t.name, 'text', 'name')}
          {field('phone', t.phone, 'tel', 'tel')}
          {field('email', t.emailOptional, 'email', 'email')}
          {field('address', t.deliveryAddress, 'text', 'street-address')}
          {field('notes', t.notes)}
          <p className="text-sm text-t-soft">{t.cod}</p>
          <button type="submit" disabled={busy} className={`${button} w-full`}>{busy ? t.placing : `${t.placeOrder}, ${formatMoney(total, store.currency)}`}</button>
        </form>
      </div>
    </div>
  );
}
