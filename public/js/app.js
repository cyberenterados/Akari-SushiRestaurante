const $ = id => document.getElementById(id);
const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const site = { categories: [], products: [], promotions: [], settings: {} };
const staticCatalogSource = document.querySelector('meta[name="akari-catalog-source"]')?.content;
const isStaticSite = staticCatalogSource === 'data/catalog.seed.json';
const cart = new Map();
const state = {
  category: 'Todos',
  query: ''
};

let toastTimer = null;

try {
  const saved = JSON.parse(localStorage.getItem('akari-order') || '{}');
  for (const [id, qty] of Object.entries(saved)) {
    if (Number.isInteger(qty) && qty > 0 && qty <= 99) cart.set(id, qty);
  }
} catch {
  /* El carrito sigue disponible en memoria cuando el almacenamiento está bloqueado. */
}

function saveCart() {
  try {
    localStorage.setItem('akari-order', JSON.stringify(Object.fromEntries(cart)));
  } catch {
    /* Ignorar errores de cuota o modo privado. */
  }
}

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function action(text, handler, className = 'outline') {
  const button = element('button', text, className);
  button.type = 'button';
  button.addEventListener('click', handler);
  return button;
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2400);
}

function whatsapp(message) {
  return site.settings.whatsapp
    ? `https://wa.me/${site.settings.whatsapp}?text=${encodeURIComponent(message)}`
    : '';
}

function external(id, href) {
  const link = $(id);
  link.hidden = !href;
  if (href) {
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  } else {
    link.removeAttribute('href');
  }
}

function staticImage(path) {
  if (!isStaticSite || !/^\/(?:roll|nigiri|combo)\.webp$/.test(path)) return path;
  return new URL(`public/img/${path.slice(1)}`, document.baseURI).href;
}

async function loadCatalog() {
  const response = await fetch(staticCatalogSource || '/api/catalog');
  if (!response.ok) throw new Error('Error al cargar el catálogo');
  const catalog = await response.json();
  if (!isStaticSite) return catalog;

  return {
    categories: ['Rolls', 'Nigiris', 'Combinados', 'Entradas', 'Bebidas'],
    products: catalog.products
      .filter(item => item.visible)
      .map(item => ({ ...item, image: staticImage(item.image) })),
    promotions: catalog.promotions.filter(item => item.active),
    settings: catalog.settings,
    media: { carta: null }
  };
}

function buildOrderMessage(lines, total) {
  const customerName = $('order-name').value.trim();
  const mode = $('order-mode').value;
  const address = $('order-address').value.trim();
  const notes = $('order-notes').value.trim();

  const message = ['¡Hola, AKARI Sushi! Quisiera hacer este pedido:'];
  if (customerName) message.push(`Cliente: ${customerName}`);
  message.push(`Modalidad: ${mode}`);
  if (mode === 'Delivery' && address) message.push(`Dirección: ${address}`);
  message.push('');

  for (const { item, qty } of lines) {
    message.push(`• ${qty} × ${item.name} — ${money.format(item.price * qty)}`);
  }

  message.push('');
  message.push(`Total estimado: ${money.format(total)}`);
  if (notes) message.push(`Aclaraciones: ${notes}`);
  return message.join('\n');
}

function updateCheckoutLink() {
  const availableItems = site.products.filter(item => item.available && cart.has(item.id));
  const lines = availableItems.map(item => ({ item, qty: cart.get(item.id) }));
  const count = lines.reduce((sum, entry) => sum + entry.qty, 0);
  const total = lines.reduce((sum, entry) => sum + entry.item.price * entry.qty, 0);

  external('checkout', count ? whatsapp(buildOrderMessage(lines, total)) : '');
  $('checkout-status').textContent =
    count && !site.settings.whatsapp
      ? 'El envío de pedidos estará disponible cuando se habilite WhatsApp.'
      : '';
}

function change(id, delta, { notify = false } = {}) {
  const qty = Math.min(99, (cart.get(id) || 0) + delta);
  if (qty > 0) cart.set(id, qty);
  else cart.delete(id);
  saveCart();

  const controls = [...$('cart-items').querySelectorAll('button')];
  const focused = controls.indexOf(document.activeElement);
  renderCart();

  if (focused >= 0) {
    const updated = [...$('cart-items').querySelectorAll('button')];
    (updated[Math.min(focused, updated.length - 1)] || $('cart').querySelector('[data-close]')).focus();
  }

  if (notify && delta > 0) {
    const item = site.products.find(product => product.id === id);
    if (item) showToast(`Agregado al pedido: ${item.name}`);
  }
}

function removeFromCart(id) {
  cart.delete(id);
  saveCart();
  renderCart();
}

function clearCart() {
  cart.clear();
  saveCart();
  renderCart();
  showToast('Pedido vaciado.');
}

function renderCart() {
  const lines = site.products.filter(item => item.available && cart.has(item.id));
  let count = 0;
  let total = 0;
  const list = [];

  for (const item of lines) {
    const qty = cart.get(item.id);
    count += qty;
    total += item.price * qty;

    const row = element('div', '', 'cart-line');
    const info = element('div', '', 'cart-line-info');
    info.append(
      element('strong', item.name),
      element('span', `${qty} × ${money.format(item.price)} · ${money.format(item.price * qty)}`, 'cart-line-price')
    );

    const controls = element('div', '', 'qty');
    const minus = action('−', () => change(item.id, -1));
    minus.setAttribute('aria-label', `Quitar una unidad de ${item.name}`);
    const plus = action('+', () => change(item.id, 1));
    plus.setAttribute('aria-label', `Agregar una unidad de ${item.name}`);
    plus.disabled = qty === 99;
    const remove = action('×', () => removeFromCart(item.id), 'outline cart-remove');
    remove.setAttribute('aria-label', `Eliminar ${item.name} del pedido`);

    controls.append(minus, element('span', String(qty)), plus, remove);
    row.append(info, controls);
    list.push(row);
  }

  $('cart-count').textContent = count;
  $('cart-items').replaceChildren(
    ...(list.length ? list : [element('p', 'Todavía no hay productos en tu pedido.', 'cart-empty')])
  );
  $('cart-details').hidden = count === 0;
  $('cart-total').textContent = count ? `Total estimado: ${money.format(total)}` : '';
  updateCheckoutLink();
}

function card(item) {
  const article = element('article', '', `card${item.available ? '' : ' is-unavailable'}`);

  const media = element('div', '', 'card-media');
  if (item.image) {
    const image = document.createElement('img');
    image.src = item.image;
    image.loading = 'lazy';
    image.width = 640;
    image.height = 360;
    image.alt = item.name;
    media.append(image);
  } else {
    const placeholder = element('div', '', 'card-placeholder');
    placeholder.setAttribute('aria-hidden', 'true');
    placeholder.append(element('span', 'あかり', 'placeholder-kanji'));
    media.append(placeholder);
  }

  const badges = element('div', '', 'card-badges');
  badges.append(element('span', item.category, 'badge'));
  if (!item.available) badges.append(element('span', 'Agotado', 'badge badge-muted'));
  media.append(badges);
  article.append(media);

  const content = element('div', '', 'card-content');
  const bottom = element('div', '', 'card-bottom');
  const add = action(item.available ? 'Agregar +' : 'Agotado', event => {
    change(item.id, 1, { notify: true });
    const button = event.currentTarget;
    button.textContent = 'Agregado ✓';
    setTimeout(() => {
      if (item.available) button.textContent = 'Agregar +';
    }, 900);
  }, item.available ? 'outline add-btn' : 'outline');

  add.disabled = !item.available;
  add.setAttribute('aria-label', item.available ? `Agregar ${item.name}` : `${item.name} agotado`);
  bottom.append(element('span', money.format(item.price), 'price'), add);

  content.append(element('h3', item.name), element('p', item.description || 'Preparado en el día.'), bottom);
  article.append(content);
  return article;
}

function renderCategories() {
  const activeCategories = ['Todos', ...site.categories.filter(cat => site.products.some(item => item.category === cat))];
  if (!activeCategories.includes(state.category)) state.category = 'Todos';

  const container = $('category-filters');
  container.replaceChildren(
    ...activeCategories.map(category => {
      const btn = action(category, () => {
        state.category = category;
        renderCategories();
        renderMenu();
      });
      btn.setAttribute('aria-pressed', String(state.category === category));
      return btn;
    })
  );
  $('menu-tools').hidden = site.products.length === 0;
}

function renderMenu() {
  const needle = normalizeText(state.query.trim());
  const filtered = site.products.filter(item => {
    if (state.category !== 'Todos' && item.category !== state.category) return false;
    if (!needle) return true;
    return normalizeText(`${item.name} ${item.description} ${item.category}`).includes(needle);
  });

  $('menu').replaceChildren(...filtered.map(card));
  $('catalog-status').textContent = site.products.length
    ? ''
    : 'Por el momento no hay platos del día publicados.';
  $('menu-empty').hidden = site.products.length === 0 || filtered.length > 0;
}

function setup(catalog) {
  Object.assign(site, catalog);

  if (catalog.media.carta) {
    for (const id of ['hero-carta', 'carta-download', 'chat-menu']) {
      const link = $(id);
      link.href = catalog.media.carta;
      link.download = 'AKARI_Sushi_Carta.pdf';
      link.hidden = false;
      link.textContent = 'Descargar carta PDF ↓';
    }
    $('carta-status').textContent = '';
  } else {
    $('carta-status').textContent = 'La carta en PDF estará disponible próximamente.';
  }

  const hasPromos = catalog.promotions.length > 0;
  $('promotions-section').hidden = !hasPromos;
  $('nav-promos').hidden = !hasPromos;
  $('promotions').replaceChildren(
    ...catalog.promotions.map(item => {
      const section = element('article', '', 'promotion');
      section.append(element('h3', item.title), element('p', item.description));
      if (item.image) {
        const image = document.createElement('img');
        image.src = item.image;
        image.alt = `Imagen de la promoción: ${item.title}`;
        image.loading = 'lazy';
        const download = element('a', 'Descargar promoción JPG ↓', 'outline button');
        download.href = `${item.image}?descargar=1`;
        download.download = 'AKARI_Sushi_Promo.jpg';
        section.append(image, download);
      }
      return section;
    })
  );

  $('location-info').textContent =
    [site.settings.address, site.settings.hours].filter(Boolean).join(' · ') ||
    'Restaurante conceptual. Ubicación y horarios por confirmar.';
  external('map-link', site.settings.map);
  external('chat-whatsapp', whatsapp('¡Hola, AKARI Sushi! Quisiera hacer una consulta.'));
  $('chat-status').textContent = site.settings.whatsapp
    ? ''
    : 'WhatsApp estará disponible cuando se configure el número.';

  renderCategories();
  renderCart();
  renderMenu();
}

$('cart-open').addEventListener('click', () => $('cart').showModal());
$('chat-open').addEventListener('click', () => $('chat').showModal());
$('chat-order').addEventListener('click', () => {
  $('chat').close();
  $('cart').showModal();
});
$('cart-clear').addEventListener('click', clearCart);

$('menu-search').addEventListener('input', event => {
  state.query = event.target.value;
  renderMenu();
});

$('menu-reset').addEventListener('click', () => {
  state.category = 'Todos';
  state.query = '';
  $('menu-search').value = '';
  renderCategories();
  renderMenu();
});

$('order-mode').addEventListener('change', event => {
  $('order-address-wrap').hidden = event.target.value !== 'Delivery';
  updateCheckoutLink();
});

for (const fieldId of ['order-name', 'order-address', 'order-notes']) {
  $(fieldId).addEventListener('input', updateCheckoutLink);
}

for (const id of ['chat-menu', 'chat-location']) {
  $(id).addEventListener('click', () => $('chat').close());
}

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
}

renderCart();

loadCatalog()
  .then(setup)
  .catch(() => {
    $('catalog-status').textContent =
      'No pudimos cargar los platos del día. Actualizá la página para volver a intentar.';
  });
