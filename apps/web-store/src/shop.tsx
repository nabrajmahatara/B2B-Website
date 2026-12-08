// Shared storefront state: store info, translations and the cart. Pages and layouts read it through useStore().
import { createContext, useContext, useEffect, useState } from 'react';
import type { CheckoutMethod, OrderType, StorefrontLayout } from '@platform/shared';

export type StoreInfo = {
  name: string; currency: string; default_locale: 'en' | 'ne'; about: string; contact: { email: string; phone: string; address: string };
  layout: StorefrontLayout; order_types: OrderType[];
  checkout: { methods: CheckoutMethod[]; bank: BankDetails | null; qr: Partial<Record<CheckoutMethod, string>> };
};
export type BankDetails = { bank_name: string; account_name: string; account_number: string; note: string };
export type PublicVariant = { id: string; size?: string; color?: string; price: number; in_stock: boolean };
export type PublicProduct = { id: string; name: string; description: string; category: string; images: string[]; price_from: number; in_stock: boolean; variants: PublicVariant[] };
export type ProductPage = { items: PublicProduct[]; total: number; page: number; limit: number };
export type Redirect = { method: 'GET'; url: string } | { method: 'POST'; url: string; fields: Record<string, string> };

// ---------- i18n ----------
export const dict = {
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
    // Layouts
    add: 'Add', details: 'Details', specs: 'Specifications', menu: 'Menu', addNote: 'Add a note', notePlaceholder: 'e.g. less sugar, no onion',
    note: 'Note', categories: 'Categories', optionsCount: 'options',
    // Checkout
    howGet: 'How do you want your order?', delivery: 'Delivery', takeaway: 'Takeaway', dine_in: 'Dine-in', table: 'Table number',
    howPay: 'How do you want to pay?', pay_cod: 'Cash on delivery', pay_cod_takeaway: 'Pay at the counter', pay_esewa: 'eSewa', pay_khalti: 'Khalti', pay_bank_transfer: 'Bank transfer',
    payWithOnline: 'Pay', bankRef: 'Transfer reference (optional)', bankRefHint: 'If you have already paid, enter the reference from your bank.',
    bankDetails: 'Pay to this account', bankName: 'Bank', accountName: 'Account name', accountNumber: 'Account number',
    scanToPay: 'Scan to pay, or use the details below.', scanOrButton: 'Scan with your app to pay now, or use the button below to pay on their page.', paidByQr: 'I have paid by scanning the QR',
    qrRef: 'Transaction ID (optional)', qrRefHint: 'From your payment app, so the store can find your payment.', copy: 'Copy', copied: 'Copied',
    awaitingQr: 'Order placed. The store will confirm your payment.', qrWait: 'Your items are kept for you for 2 days. The store confirms your order when it sees your payment.', qrCode: 'QR code',
    bankWait: 'Your items are kept for you for 2 days. The store confirms your order when the money arrives.',
    useOrderNumber: 'Write your order number as the remark.', toGateway: 'Taking you to', payNow: 'Pay now',
    checking: 'Checking your payment…', paidThanks: 'Thank you! Your payment is confirmed.', paymentPending: 'Your payment is not confirmed yet.',
    paymentPendingHint: 'If you completed the payment, it can take a minute. Your items are kept for you meanwhile.', checkAgain: 'Check again',
    paymentFailed: 'The payment did not go through.', paymentFailedHint: 'No money was taken for this order. You can try again.', tryAgain: 'Try paying again',
    orderCancelled: 'This order was cancelled because it was not paid.', readyTakeaway: 'The store will tell you when it is ready to pick up.',
    readyDineIn: 'Your order goes to the kitchen.', awaitingBank: 'Order placed. Waiting for your bank transfer.',
    // Accounts
    account: 'Account', logIn: 'Log in', logOut: 'Log out', password: 'Password', newPassword: 'Password (at least 10 characters)',
    createAccount: 'Create an account', haveAccount: 'Already have an account?', forgotPassword: 'Forgot your password?',
    birthdayOptional: 'Date of birth (optional)', birthdayWhy: 'We say happy birthday on the day. It cannot be changed later.',
    checkEmail: 'Check your email', knownEmail: 'You have shopped with us before, so your account is ready. We sent you a link to choose a password.',
    resetSent: 'If that email has an account here, we sent a link to choose a new password.', sendLink: 'Send link',
    choosePassword: 'Choose a new password', savePassword: 'Save password and log in', myAccount: 'My account',
    yourOrders: 'Your orders', noOrders: 'No orders yet.', inStore: 'in store',
    wishlist: 'Wishlist', saveWish: 'Save to wishlist', savedWish: 'Saved to wishlist', logInToSave: 'Log in to save this', emptyWishlist: 'Nothing saved yet. Tap the heart on a product to keep it here.',
    statuses: { pending_payment: 'Awaiting payment', new: 'Received', paid: 'Paid', packed: 'Packed', delivered: 'Delivered', cancelled: 'Cancelled', refunded: 'Refunded' },
    happyBirthday: 'Happy birthday, {name}!', birthdayOffer: 'Enjoy {percent}% off today with code',
    birthdayCode: 'Birthday code', applyCode: 'Use it on this order', discount: 'Birthday discount', subtotal: 'Subtotal',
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
    add: 'थप्नुहोस्', details: 'विवरण', specs: 'विशेषताहरू', menu: 'मेनु', addNote: 'टिप्पणी थप्नुहोस्', notePlaceholder: 'जस्तै: चिनी कम, प्याज नहाल्ने',
    note: 'टिप्पणी', categories: 'श्रेणीहरू', optionsCount: 'विकल्प',
    howGet: 'अर्डर कसरी लिनुहुन्छ?', delivery: 'डेलिभरी', takeaway: 'टेकअवे', dine_in: 'यहीँ बसेर', table: 'टेबल नम्बर',
    howPay: 'कसरी भुक्तानी गर्नुहुन्छ?', pay_cod: 'डेलिभरीमा नगद', pay_cod_takeaway: 'काउन्टरमा तिर्ने', pay_esewa: 'इसेवा', pay_khalti: 'खल्ती', pay_bank_transfer: 'बैंक ट्रान्सफर',
    payWithOnline: 'तिर्नुहोस्', bankRef: 'ट्रान्सफर रेफरेन्स (ऐच्छिक)', bankRefHint: 'तिरिसक्नुभएको छ भने बैंकको रेफरेन्स लेख्नुहोस्।',
    bankDetails: 'यो खातामा तिर्नुहोस्', bankName: 'बैंक', accountName: 'खाताको नाम', accountNumber: 'खाता नम्बर',
    scanToPay: 'स्क्यान गरेर तिर्नुहोस्, वा तलको विवरण प्रयोग गर्नुहोस्।', scanOrButton: 'आफ्नो एपले स्क्यान गरेर अहिल्यै तिर्नुहोस्, वा तलको बटन थिचेर उनीहरूको पेजमा तिर्नुहोस्।', paidByQr: 'मैले QR स्क्यान गरेर तिरेँ',
    qrRef: 'ट्रान्ज्याक्सन आईडी (ऐच्छिक)', qrRefHint: 'तपाईंको भुक्तानी एपबाट, ताकि पसलले भुक्तानी भेटाओस्।', copy: 'कपी', copied: 'कपी भयो',
    awaitingQr: 'अर्डर भयो। पसलले तपाईंको भुक्तानी पक्का गर्नेछ।', qrWait: 'तपाईंका सामान २ दिनसम्म राखिन्छन्। भुक्तानी देखेपछि पसलले अर्डर पक्का गर्छ।', qrCode: 'QR कोड',
    bankWait: 'तपाईंका सामान २ दिनसम्म राखिन्छ। पैसा आएपछि पसलले अर्डर पक्का गर्छ।',
    useOrderNumber: 'कैफियतमा आफ्नो अर्डर नम्बर लेख्नुहोस्।', toGateway: 'भुक्तानीका लागि जाँदै', payNow: 'अहिले तिर्नुहोस्',
    checking: 'भुक्तानी जाँच्दै…', paidThanks: 'धन्यवाद! तपाईंको भुक्तानी पक्का भयो।', paymentPending: 'भुक्तानी अझै पक्का भएको छैन।',
    paymentPendingHint: 'भुक्तानी गरिसक्नुभएको छ भने एक मिनेट लाग्न सक्छ। त्यतिन्जेल सामान राखिन्छ।', checkAgain: 'फेरि जाँच्नुहोस्',
    paymentFailed: 'भुक्तानी हुन सकेन।', paymentFailedHint: 'यो अर्डरका लागि पैसा काटिएको छैन। फेरि प्रयास गर्न सक्नुहुन्छ।', tryAgain: 'फेरि तिर्नुहोस्',
    orderCancelled: 'भुक्तानी नभएकाले यो अर्डर रद्द भयो।', readyTakeaway: 'तयार भएपछि पसलले लिन आउन भन्नेछ।',
    readyDineIn: 'तपाईंको अर्डर भान्सामा गयो।', awaitingBank: 'अर्डर भयो। बैंक ट्रान्सफर पर्खँदै।',
    account: 'खाता', logIn: 'लगइन', logOut: 'लगआउट', password: 'पासवर्ड', newPassword: 'पासवर्ड (कम्तीमा १० अक्षर)',
    createAccount: 'खाता बनाउनुहोस्', haveAccount: 'पहिले नै खाता छ?', forgotPassword: 'पासवर्ड बिर्सनुभयो?',
    birthdayOptional: 'जन्म मिति (ऐच्छिक)', birthdayWhy: 'जन्मदिनमा हामी शुभकामना दिन्छौं। पछि बदल्न मिल्दैन।',
    checkEmail: 'इमेल हेर्नुहोस्', knownEmail: 'तपाईंले पहिले पनि किनमेल गर्नुभएको छ, त्यसैले खाता तयार छ। पासवर्ड राख्न इमेलमा लिंक पठाएका छौं।',
    resetSent: 'यो इमेलको खाता यहाँ छ भने नयाँ पासवर्ड राख्ने लिंक पठाएका छौं।', sendLink: 'लिंक पठाउनुहोस्',
    choosePassword: 'नयाँ पासवर्ड राख्नुहोस्', savePassword: 'पासवर्ड राखेर लगइन गर्नुहोस्', myAccount: 'मेरो खाता',
    yourOrders: 'तपाईंका अर्डरहरू', noOrders: 'अहिलेसम्म कुनै अर्डर छैन।', inStore: 'पसलमा',
    wishlist: 'मनपर्ने सूची', saveWish: 'मनपर्ने सूचीमा राख्नुहोस्', savedWish: 'मनपर्ने सूचीमा राखियो', logInToSave: 'राख्न लग इन गर्नुहोस्', emptyWishlist: 'अहिलेसम्म केही राखिएको छैन। उत्पादनमा मुटु थिचेर यहाँ राख्नुहोस्।',
    statuses: { pending_payment: 'भुक्तानी पर्खँदै', new: 'प्राप्त भयो', paid: 'तिरियो', packed: 'प्याक भयो', delivered: 'पुर्‍याइयो', cancelled: 'रद्द भयो', refunded: 'फिर्ता भयो' },
    happyBirthday: 'जन्मदिनको शुभकामना, {name}!', birthdayOffer: 'आज यो कोडले {percent}% छुट पाउनुहोस्:',
    birthdayCode: 'जन्मदिन कोड', applyCode: 'यो अर्डरमा प्रयोग गर्नुहोस्', discount: 'जन्मदिन छुट', subtotal: 'उप-जम्मा',
  },
};
export type Locale = keyof typeof dict;
export type T = (typeof dict)['en'];

// ---------- Cart ----------
// A line is one variant with one note: the same coffee "less sugar" and "no sugar" are two lines.
export type CartLine = { variant_id: string; product_id: string; name: string; option: string; price: number; image?: string; quantity: number; note?: string };
export const lineKey = (l: Pick<CartLine, 'variant_id' | 'note'>) => `${l.variant_id}|${l.note ?? ''}`;
export type Cart = { lines: CartLine[]; add: (l: CartLine) => void; setQty: (key: string, n: number) => void; qtyOf: (variantId: string) => number; clear: () => void };

export function useCart(): Cart {
  const [lines, setLines] = useState<CartLine[]>(() => { try { return JSON.parse(localStorage.getItem('cart') ?? '[]'); } catch { return []; } });
  useEffect(() => localStorage.setItem('cart', JSON.stringify(lines)), [lines]);
  return {
    lines,
    add: (l) => setLines((ls) => ls.some((x) => lineKey(x) === lineKey(l))
      ? ls.map((x) => (lineKey(x) === lineKey(l) ? { ...x, quantity: Math.min(20, x.quantity + l.quantity) } : x))
      : [...ls, l]),
    setQty: (key, n) => setLines((ls) => (n <= 0 ? ls.filter((x) => lineKey(x) !== key) : ls.map((x) => (lineKey(x) === key ? { ...x, quantity: Math.min(20, n) } : x)))),
    qtyOf: (variantId) => lines.filter((l) => l.variant_id === variantId).reduce((n, l) => n + l.quantity, 0),
    clear: () => setLines([]),
  };
}

export const Ctx = createContext<{ t: T; locale: Locale; setLocale: (l: Locale) => void; store: StoreInfo; cart: Cart }>(null!);
export const useStore = () => useContext(Ctx);

// ---------- Shared bits ----------
export const wrap = 'mx-auto w-full max-w-6xl px-5 sm:px-8';
export const button = 'inline-flex h-12 items-center justify-center rounded-t bg-t-accent px-7 font-semibold text-t-on-accent transition-opacity hover:opacity-90 disabled:opacity-60';
export const link = 'text-[15px] font-medium underline decoration-t-border decoration-2 underline-offset-[6px] hover:decoration-current';
export const optionLabel = (v: PublicVariant) => [v.size, v.color].filter(Boolean).join(' / ');

/** A product picture, or the product's initial when it has none. */
export function Picture({ src, name, eager, fit = 'cover', className = '' }: { src?: string; name: string; eager?: boolean; fit?: 'cover' | 'contain'; className?: string }) {
  return src
    ? <img src={src} alt="" loading={eager ? 'eager' : 'lazy'} className={`h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain p-2'} ${className}`} />
    : <span aria-hidden="true" className="grid h-full w-full place-items-center font-t-heading text-5xl font-bold text-t-soft opacity-50">{name.trim()[0]}</span>;
}

/** − n + control. */
export function Stepper({ value, onChange, label, size = 'md' }: { value: number; onChange: (n: number) => void; label: string; size?: 'sm' | 'md' }) {
  const { t } = useStore();
  const step = `grid place-items-center text-lg disabled:opacity-35 ${size === 'sm' ? 'size-9' : 'size-11'}`;
  return (
    <div className="inline-flex items-center rounded-t border border-t-border bg-t-card" role="group" aria-label={label}>
      <button type="button" className={step} onClick={() => onChange(value - 1)} disabled={value <= 0} aria-label={t.less}>−</button>
      <span className="w-7 text-center tabular-nums" aria-live="polite">{value}</span>
      <button type="button" className={step} onClick={() => onChange(value + 1)} disabled={value >= 20} aria-label={t.more}>+</button>
    </div>
  );
}

/** Sends the browser to the payment gateway (eSewa wants a signed form POST, Khalti a link). */
export function goToGateway(r: Redirect) {
  if (r.method === 'GET') { location.assign(r.url); return; }
  const form = Object.assign(document.createElement('form'), { method: 'POST', action: r.url });
  for (const [name, value] of Object.entries(r.fields)) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name, value }));
  document.body.append(form);
  form.submit();
}
